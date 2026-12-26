<?php
declare(strict_types=1);

namespace PapiHost\Domains;

use PapiHost\Cache\CacheConfig;
use PapiHost\Cache\CacheException;
use PapiHost\Cache\CacheSecurityException;
use PapiHost\Cache\PublicPageCache;
use PapiHost\Cache\SafePath;
use PapiHost\Cache\ZipCacheExtractor;
use PapiHost\Core\AgentConfig;
use PapiHost\Core\AtomicFileStore;
use PapiHost\Core\HttpHeaders;
use ZipArchive;

/**
 * Lazy serve-from-ZIP HTTP responder for Root Admin `zip_site` domains.
 *
 * Serves static assets directly from `storage/domains/<primaryHost>/site.zip` strictly confined
 * inside the configured `zip_docroot` folder without extracting the full archive on disk (1 inode):
 *  - Enforces GET/HEAD, strict URI normalization (`SafePath::normalizePublicUri`), and zero docroot escape.
 *  - Supports exact file matches, clean directory URLs (`/about` -> `<docroot>/about/index.html`),
 *    and opt-in SPA fallback (`zip_spa_fallback` -> `<docroot>/index.html` on extensionless 404s).
 *  - Validates POSIX regular-file attributes, rejects symlinks/executables/dotfiles, and binds
 *    extraction to the validated central-directory index via `ZipArchive::getStreamIndex()`.
 *  - Computes deterministic ETags from `zip_sha256` + entry CRC32 + size so `If-None-Match`
 *    returns `304 Not Modified` without decompressing bytes.
 *  - Materializes exact static and directory-index hits into Tier-1 `PublicPageCache` via
 *    64 KB chunked `putFromStream()` so Apache 2.4 `.htaccess` serves subsequent hits at 0 ms PHP,
 *    while deliberately skipping cache materialization on SPA fallback routes to prevent
 *    file-vs-directory collisions in `public/cache/public/`.
 */
final class ZipSiteHandler implements FrontSiteHandlerInterface
{
    private const CONTROL_CHAR_REGEX = '/[\x00-\x1F\x7F]/';
    private const POSIX_TYPE_MASK = 0170000;
    private const POSIX_TYPE_REGULAR = 0100000;
    private const POSIX_TYPE_SYMLINK = 0120000;
    private const STREAM_CHUNK_BYTES = 65536;          // 64 KB
    private const INLINE_BODY_THRESHOLD_BYTES = 524288; // 512 KB for uncached/SPA inline responses

    /** @var string[] */
    private const FORBIDDEN_FILENAMES = [
        '.htaccess',
        '.htpasswd',
        'php.ini',
        '.user.ini',
        'web.config',
        '.env',
    ];

    /** @var string[] */
    private const FORBIDDEN_EXTRA_EXTENSIONS = [
        'jspx',
        'cfm',
        'rb',
        'bash',
        'zsh',
        'bat',
        'cmd',
        'exe',
        'dll',
        'so',
        'msi',
    ];

    private readonly CacheConfig $cacheConfig;
    private readonly string $domainsStorageDir;
    private readonly string $pluginsInstalledDir;
    private readonly int $maxSingleFileBytes;

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(array $config, ?CacheConfig $cacheConfig = null)
    {
        $this->cacheConfig = $cacheConfig ?? CacheConfig::fromArray($config);
        $this->domainsStorageDir = AgentConfig::domainsStorageDir($config);
        $pluginCfg = is_array($config['plugins'] ?? null) ? $config['plugins'] : [];
        $pluginBase = rtrim((string) ($pluginCfg['storage_dir'] ?? (dirname(__DIR__, 2) . '/storage/plugins')), '/\\');
        $this->pluginsInstalledDir = $pluginBase . '/installed';
        $dmCfg = is_array($config['domains_manager'] ?? null) ? $config['domains_manager'] : [];
        $this->maxSingleFileBytes = max(
            16 * 1024,
            min(
                100 * 1024 * 1024,
                (int) ($dmCfg['max_zip_single_file_bytes'] ?? DomainZipService::DEFAULT_MAX_SINGLE_FILE_BYTES)
            )
        );
    }

    /**
     * Evaluates a `zip_site` domain request and returns a structured HTTP response plan.
     *
     * @param array<string, mixed> $domainConfig
     * @param array<string, mixed> $server
     * @return array{
     *     status: int,
     *     headers: array<string, string>,
     *     sendBody: bool,
     *     file_path: ?string,
     *     body: ?string,
     *     cache_uri: string,
     *     cached_path: ?string,
     *     zip_stream: ?array{zip_path: string, entry_index: int, entry_name: string, max_bytes: int}
     * }
     */
    public function prepareResponse(
        array $domainConfig,
        string $requestHost,
        string $rawUriPath,
        array $server
    ): array {
        $method = strtoupper(trim((string) ($server['REQUEST_METHOD'] ?? 'GET')));
        if ($method !== 'GET' && $method !== 'HEAD') {
            return $this->plainResponse(
                405,
                "405 Method Not Allowed\n",
                $method,
                ['Allow' => 'GET, HEAD']
            );
        }

        if (!class_exists(ZipArchive::class)) {
            return $this->plainResponse(503, "503 Service Unavailable\n", $method);
        }

        // Reject traversal, dotfiles, executables, double extensions, and query smuggling immediately
        try {
            $normalizedUri = SafePath::normalizePublicUri($rawUriPath);
        } catch (CacheSecurityException) {
            return $this->plainResponse(404, "404 Not Found\n", $method);
        }

        $primaryHost = is_string($domainConfig['primary_host'] ?? null) && trim($domainConfig['primary_host']) !== ''
            ? SafePath::sanitizeHost((string) $domainConfig['primary_host'])
            : SafePath::sanitizeHost($requestHost);

        $zipFile = $this->resolveConfinedZipFile($domainConfig, $primaryHost);
        if ($zipFile === null) {
            return $this->plainResponse(404, "404 Not Found\n", $method);
        }

        $zipDocroot = $this->normalizeDocroot((string) ($domainConfig['zip_docroot'] ?? ''));
        if ($zipDocroot === null) {
            return $this->plainResponse(404, "404 Not Found\n", $method);
        }

        $zipMtime = @filemtime($zipFile);
        $zipFileSize = @filesize($zipFile);
        if ($zipMtime === false || $zipFileSize === false) {
            return $this->plainResponse(500, "500 Internal Server Error\n", $method);
        }

        $zip = new ZipArchive();
        if ($zip->open($zipFile, ZipArchive::RDONLY) !== true) {
            return $this->plainResponse(500, "500 Internal Server Error\n", $method);
        }

        try {
            $spaFallback = ($domainConfig['zip_spa_fallback'] ?? false) === true;
            $resolved = $this->resolveEntryInsideDocroot(
                $zip,
                $zipDocroot,
                $rawUriPath,
                $normalizedUri,
                $spaFallback
            );

            if ($resolved === null) {
                $notFoundEntry = $zipDocroot === '' ? '404.html' : $zipDocroot . '/404.html';
                $notFoundIdx = $zip->locateName($notFoundEntry);
                if ($notFoundIdx !== false) {
                    $notFoundBody = $zip->getFromIndex($notFoundIdx);
                    if (is_string($notFoundBody) && strlen($notFoundBody) <= 524288) {
                        return [
                            'status' => 404,
                            'headers' => [
                                'Content-Type' => 'text/html; charset=utf-8',
                                'Cache-Control' => 'no-store, max-age=0',
                                'X-Content-Type-Options' => 'nosniff',
                                'X-PapiHost-Custom-404' => 'zip',
                            ],
                            'sendBody' => $method !== 'HEAD',
                            'file_path' => '',
                            'body' => $notFoundBody,
                            'cache_uri' => $normalizedUri,
                            'cached_path' => null,
                            'zip_stream' => null,
                        ];
                    }
                }
                return $this->plainResponse(404, "404 Not Found\n", $method);
            }

            $entryIndex = $resolved['index'];
            $entryName = $resolved['entry_name'];
            $cacheUri = $resolved['cache_uri'];
            $isSpaFallback = $resolved['is_spa_fallback'];
            $reportedSize = $resolved['size'];
            $crc32 = $resolved['crc'];

            $zipSha256 = is_string($domainConfig['zip_sha256'] ?? null) && trim($domainConfig['zip_sha256']) !== ''
                ? strtolower(trim((string) $domainConfig['zip_sha256']))
                : hash('sha256', $zipFile . '|' . $zipMtime . '|' . $zipFileSize);

            $shaPrefix = substr($zipSha256, 0, 16);
            $crcHex = sprintf('%08x', $crc32 & 0xffffffff);
            $etag = '"' . $shaPrefix . '-' . $crcHex . '-' . $reportedSize . '"';

            $lastModifiedTs = (int) $zipMtime;
            $lastModified = gmdate('D, d M Y H:i:s', $lastModifiedTs) . ' GMT';

            $cachePublic = ($domainConfig['cache_public'] ?? true) === true;
            $ttl = isset($domainConfig['cache_ttl_sec']) && is_int($domainConfig['cache_ttl_sec'])
                ? max(0, $domainConfig['cache_ttl_sec'])
                : $this->cacheConfig->publicDefaultTtlSec;

            $mode = strtolower(trim((string) ($domainConfig['mode'] ?? 'zip_site')));
            $isPluginSite = $mode === 'plugin_site';
            $entryLower = strtolower($entryName);
            $isHtmlEntry = str_ends_with($entryLower, '.html') || str_ends_with($entryLower, '.htm');
            $allowCacheEntry = $cachePublic && (!$isPluginSite || !$isHtmlEntry || (($domainConfig['plugin_cache_html'] ?? false) === true));

            $headers = [
                'ETag' => $etag,
                'Last-Modified' => $lastModified,
                'Cache-Control' => $allowCacheEntry && $ttl > 0
                    ? 'public, max-age=' . $ttl
                    : 'no-cache, must-revalidate',
                'X-Content-Type-Options' => 'nosniff',
                'Referrer-Policy' => 'strict-origin-when-cross-origin',
                'X-PapiHost-Mode' => $isPluginSite ? 'plugin_site' : 'zip_site',
                'X-PapiHost-Cache' => 'MISS',
            ];

            if ($isSpaFallback) {
                $headers['X-PapiHost-SPA-Fallback'] = '1';
            }

            if (($domainConfig['seo_allow_bots'] ?? false) !== true) {
                $headers['X-Robots-Tag'] = 'noindex, nofollow, noarchive';
            }

            // Fast conditional 304 Not Modified without decompressing a single byte
            if (HttpHeaders::isNotModified($server, $etag, $lastModifiedTs)) {
                return [
                    'status' => 304,
                    'headers' => $headers,
                    'sendBody' => false,
                    'file_path' => null,
                    'body' => null,
                    'cache_uri' => $cacheUri,
                    'cached_path' => null,
                    'zip_stream' => null,
                ];
            }

            // Materialize exact file and directory-index matches into Tier-1 PublicPageCache
            // Skip materialization on SPA fallback routes or uncached plugin_site HTML to prevent
            // bypassing dynamic HTML filters or causing file-vs-directory cache collisions.
            $cachedPath = null;
            $queryString = trim((string) ($server['QUERY_STRING'] ?? ''));
            $shouldWarmCache = $this->cacheConfig->enabled
                && $this->cacheConfig->publicBypassEnabled
                && $allowCacheEntry
                && $queryString === ''
                && !$isSpaFallback
                && $reportedSize <= $this->cacheConfig->maxSingleEntryBytes;

            if ($shouldWarmCache) {
                $publicCache = new PublicPageCache($this->cacheConfig);
                try {
                    $existing = $publicCache->getFilePath($requestHost, $cacheUri);
                    $isStale = $existing === null
                        || ((int) (@filemtime($existing) ?: 0) < $lastModifiedTs)
                        || ((int) (@filesize($existing) ?: -1) !== $reportedSize);

                    if ($isStale) {
                        $stream = $this->openEntryStream($zip, $entryIndex, $entryName);
                        if (!is_resource($stream)) {
                            return $this->plainResponse(500, "500 Internal Server Error\n", $method);
                        }
                        try {
                            $cachedPath = $publicCache->putFromStream(
                                $requestHost,
                                $cacheUri,
                                $stream,
                                $this->maxSingleFileBytes
                            );
                        } finally {
                            @fclose($stream);
                        }
                    } else {
                        $cachedPath = $existing;
                    }
                } catch (CacheSecurityException) {
                    // Fail closed if actual decompressed stream tripped security/Zip Bomb ceilings
                    return $this->plainResponse(413, "413 Payload Too Large\n", $method);
                } catch (CacheException) {
                    // Non-fatal I/O or directory-collision issue: fall back to direct streaming
                    $cachedPath = null;
                }
            }

            if ($cachedPath !== null) {
                $actualSize = (int) (@filesize($cachedPath) ?: $reportedSize);
                $mime = self::formatContentType(
                    ZipCacheExtractor::detectMimeType($entryName, null, $cachedPath)
                );
                $headers['Content-Type'] = $mime;
                $headers['Content-Length'] = (string) $actualSize;

                return [
                    'status' => 200,
                    'headers' => $headers,
                    'sendBody' => $method !== 'HEAD' && $actualSize > 0,
                    'file_path' => $cachedPath,
                    'body' => null,
                    'cache_uri' => $cacheUri,
                    'cached_path' => $cachedPath,
                    'zip_stream' => null,
                ];
            }

            // HEAD without cache materialization: zero decompression
            if ($method === 'HEAD') {
                $headers['Content-Type'] = self::formatContentType(
                    ZipCacheExtractor::detectMimeType($entryName)
                );
                $headers['Content-Length'] = (string) $reportedSize;

                return [
                    'status' => 200,
                    'headers' => $headers,
                    'sendBody' => false,
                    'file_path' => null,
                    'body' => null,
                    'cache_uri' => $cacheUri,
                    'cached_path' => null,
                    'zip_stream' => null,
                ];
            }

            // Small uncached or SPA fallback payload (<= 512 KB): read with strict streaming byte cap
            if ($reportedSize <= self::INLINE_BODY_THRESHOLD_BYTES) {
                $stream = $this->openEntryStream($zip, $entryIndex, $entryName);
                if (!is_resource($stream)) {
                    return $this->plainResponse(500, "500 Internal Server Error\n", $method);
                }

                $maxInline = min($this->maxSingleFileBytes, self::INLINE_BODY_THRESHOLD_BYTES);
                $buffer = '';
                $totalRead = 0;

                try {
                    while (!feof($stream)) {
                        $chunk = fread($stream, self::STREAM_CHUNK_BYTES);
                        if ($chunk === false) {
                            return $this->plainResponse(500, "500 Internal Server Error\n", $method);
                        }
                        if ($chunk === '') {
                            break;
                        }
                        $totalRead += strlen($chunk);
                        if ($totalRead > $maxInline) {
                            return $this->plainResponse(413, "413 Payload Too Large\n", $method);
                        }
                        $buffer .= $chunk;
                    }
                } finally {
                    @fclose($stream);
                }

                $mime = self::formatContentType(
                    ZipCacheExtractor::detectMimeType($entryName, $buffer, null)
                );
                $headers['Content-Type'] = $mime;
                $headers['Content-Length'] = (string) $totalRead;

                return [
                    'status' => 200,
                    'headers' => $headers,
                    'sendBody' => $totalRead > 0,
                    'file_path' => null,
                    'body' => $buffer,
                    'cache_uri' => $cacheUri,
                    'cached_path' => null,
                    'zip_stream' => null,
                ];
            }

            // Large uncached asset (> 512 KB): defer to FrontController 64 KB chunked streaming
            $headers['Content-Type'] = self::formatContentType(
                ZipCacheExtractor::detectMimeType($entryName)
            );
            $headers['Content-Length'] = (string) $reportedSize;

            return [
                'status' => 200,
                'headers' => $headers,
                'sendBody' => $reportedSize > 0,
                'file_path' => null,
                'body' => null,
                'cache_uri' => $cacheUri,
                'cached_path' => null,
                'zip_stream' => [
                    'zip_path' => $zipFile,
                    'entry_index' => $entryIndex,
                    'entry_name' => $entryName,
                    'max_bytes' => $this->maxSingleFileBytes,
                ],
            ];
        } finally {
            $zip->close();
        }
    }

    /**
     * Resolves a request path strictly inside `$zipDocroot`:
     *  1. Exact file match (`<docroot>/<relPath>`), plus `index.htm` fallback on directory-index URIs.
     *  2. Clean directory URL (`<docroot>/<relPath>/index.html` or `index.htm`) when extensionless.
     *  3. Optional SPA fallback (`<docroot>/index.html` or `index.htm`) when `zip_spa_fallback` is true
     *     and the requested path has no file extension.
     *
     * @return array{index: int, entry_name: string, cache_uri: string, is_spa_fallback: bool, size: int, crc: int}|null
     */
    private function resolveEntryInsideDocroot(
        ZipArchive $zip,
        string $zipDocroot,
        string $rawUriPath,
        string $normalizedUri,
        bool $spaFallback
    ): ?array {
        $prefix = $zipDocroot !== '' ? ($zipDocroot . '/') : '';
        $relPath = ltrim($normalizedUri, '/');

        // 1. Exact file match
        $exact = $this->validateZipEntry($zip, $prefix . $relPath, $zipDocroot);
        if ($exact !== null) {
            return [
                'index' => $exact['index'],
                'entry_name' => $exact['entry_name'],
                'cache_uri' => $normalizedUri,
                'is_spa_fallback' => false,
                'size' => $exact['size'],
                'crc' => $exact['crc'],
            ];
        }

        // Trailing-slash directory request: if index.html is missing, try index.htm
        if (str_ends_with($rawUriPath, '/') && str_ends_with($relPath, 'index.html')) {
            $altRel = substr($relPath, 0, -10) . 'index.htm';
            $altHtm = $this->validateZipEntry($zip, $prefix . $altRel, $zipDocroot);
            if ($altHtm !== null) {
                return [
                    'index' => $altHtm['index'],
                    'entry_name' => $altHtm['entry_name'],
                    'cache_uri' => $normalizedUri,
                    'is_spa_fallback' => false,
                    'size' => $altHtm['size'],
                    'crc' => $altHtm['crc'],
                ];
            }
        }

        // Extensionless path checks: clean directory URL, then optional SPA fallback
        $trimmedRaw = trim($rawUriPath, '/');
        $hasExtension = pathinfo($relPath, PATHINFO_EXTENSION) !== '';
        if (!str_ends_with($rawUriPath, '/') && !$hasExtension) {
            // 2. Clean directory URL (/about -> <docroot>/about/index.html or index.htm)
            $dirIndexCacheUri = '/' . $relPath . '/index.html';
            foreach (['index.html', 'index.htm'] as $indexFile) {
                $dirEntry = $this->validateZipEntry($zip, $prefix . $relPath . '/' . $indexFile, $zipDocroot);
                if ($dirEntry !== null) {
                    return [
                        'index' => $dirEntry['index'],
                        'entry_name' => $dirEntry['entry_name'],
                        'cache_uri' => $dirIndexCacheUri,
                        'is_spa_fallback' => false,
                        'size' => $dirEntry['size'],
                        'crc' => $dirEntry['crc'],
                    ];
                }
            }
        }

        // 3. Optional SPA fallback (<docroot>/index.html or index.htm) for extensionless non-root routes
        $isExtensionlessRoute = $trimmedRaw !== ''
            && pathinfo($trimmedRaw, PATHINFO_EXTENSION) === '';
        if ($spaFallback && $isExtensionlessRoute) {
            foreach (['index.html', 'index.htm'] as $indexFile) {
                $spaEntry = $this->validateZipEntry($zip, $prefix . $indexFile, $zipDocroot);
                if ($spaEntry !== null) {
                    return [
                        'index' => $spaEntry['index'],
                        'entry_name' => $spaEntry['entry_name'],
                        'cache_uri' => '/index.html',
                        'is_spa_fallback' => true,
                        'size' => $spaEntry['size'],
                        'crc' => $spaEntry['crc'],
                    ];
                }
            }
        }

        return null;
    }

    /**
     * Locates and security-validates a single ZIP central-directory entry strictly confined
     * inside `$zipDocroot`. Rejects directories, Zip Slip, docroot escape, POSIX symlinks,
     * non-regular entries, forbidden extensions/dotfiles, and oversize declarations.
     *
     * @return array{index: int, entry_name: string, size: int, crc: int}|null
     */
    private function validateZipEntry(ZipArchive $zip, string $candidateEntry, string $zipDocroot): ?array
    {
        try {
            $normalizedEntry = SafePath::normalizeZipEntry($candidateEntry);
        } catch (CacheSecurityException) {
            return null;
        }

        // Strict docroot confinement check (prevents sibling-folder escape)
        if ($zipDocroot !== '') {
            $requiredPrefix = $zipDocroot . '/';
            if (!str_starts_with($normalizedEntry, $requiredPrefix)) {
                return null;
            }
            $relativeInsideDocroot = substr($normalizedEntry, strlen($requiredPrefix));
        } else {
            $relativeInsideDocroot = $normalizedEntry;
        }

        if ($relativeInsideDocroot === '') {
            return null;
        }

        // Defense-in-depth: relative path inside docroot must pass public URI safety rules
        // (blocks dotfiles, __MACOSX, .php/.phtml/.phar/.htaccess/.env, double extensions)
        $segments = explode('/', $relativeInsideDocroot);
        if (isset($segments[0]) && $segments[0] === '__MACOSX') {
            return null;
        }
        $leafLower = strtolower($segments[count($segments) - 1]);
        if (in_array($leafLower, self::FORBIDDEN_FILENAMES, true)) {
            return null;
        }
        $leafExt = strtolower((string) pathinfo($leafLower, PATHINFO_EXTENSION));
        if ($leafExt !== '' && in_array($leafExt, self::FORBIDDEN_EXTRA_EXTENSIONS, true)) {
            return null;
        }
        try {
            SafePath::normalizePublicUri('/' . $relativeInsideDocroot);
        } catch (CacheSecurityException) {
            return null;
        }

        $index = $zip->locateName($normalizedEntry);
        if ($index === false) {
            return null;
        }

        $stat = $zip->statIndex($index);
        if (!is_array($stat)) {
            return null;
        }

        $rawName = (string) ($stat['name'] ?? '');
        if (str_ends_with(str_replace('\\', '/', $rawName), '/')) {
            return null;
        }

        try {
            if (SafePath::normalizeZipEntry($rawName) !== $normalizedEntry) {
                return null;
            }
        } catch (CacheSecurityException) {
            return null;
        }

        // Reject POSIX symlinks and non-regular file types
        $opsys = 0;
        $attr = 0;
        if ($zip->getExternalAttributesIndex($index, $opsys, $attr)) {
            $posixMode = ($attr >> 16) & self::POSIX_TYPE_MASK;
            if ($posixMode === self::POSIX_TYPE_SYMLINK) {
                return null;
            }
            if ($posixMode !== 0 && $posixMode !== self::POSIX_TYPE_REGULAR) {
                return null;
            }
        }

        $reportedSize = (int) ($stat['size'] ?? -1);
        if ($reportedSize < 0 || $reportedSize > $this->maxSingleFileBytes) {
            return null;
        }

        return [
            'index' => $index,
            'entry_name' => $normalizedEntry,
            'size' => $reportedSize,
            'crc' => (int) ($stat['crc'] ?? 0),
        ];
    }

    /**
     * Resolves and strictly confines the domain's `site.zip`:
     *  - For `zip_site`: strictly inside `storage/domains/<primaryHost>/site.zip`.
     *  - For `plugin_site`: strictly inside `storage/plugins/installed/<slug>/<version>/site.zip`.
     *
     * @param array<string, mixed> $domainConfig
     */
    private function resolveConfinedZipFile(array $domainConfig, string $primaryHost): ?string
    {
        $mode = strtolower(trim((string) ($domainConfig['mode'] ?? 'zip_site')));
        if ($mode === 'plugin_site') {
            $slug = strtolower(trim((string) ($domainConfig['plugin_slug'] ?? '')));
            $version = trim((string) ($domainConfig['plugin_version'] ?? ''));
            if (
                preg_match('/^[a-z0-9][a-z0-9-]{1,47}$/', $slug) !== 1
                || preg_match('/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/', $version) !== 1
            ) {
                return null;
            }
            $realInstalled = realpath($this->pluginsInstalledDir);
            if ($realInstalled === false || !is_dir($realInstalled)) {
                return null;
            }
            $candidate = $realInstalled
                . DIRECTORY_SEPARATOR . $slug
                . DIRECTORY_SEPARATOR . $version
                . DIRECTORY_SEPARATOR . 'site.zip';
            if (is_link($candidate) || !is_file($candidate) || !is_readable($candidate)) {
                return null;
            }
            $realCandidate = realpath($candidate);
            if ($realCandidate === false || !str_starts_with($realCandidate, $realInstalled . DIRECTORY_SEPARATOR)) {
                return null;
            }
            return $realCandidate;
        }

        $explicit = is_string($domainConfig['zip_file'] ?? null) ? $domainConfig['zip_file'] : null;
        return AtomicFileStore::resolveConfinedFile($this->domainsStorageDir, $primaryHost, $explicit, 'site.zip');
    }

    /**
     * Strictly normalizes `zip_docroot` or returns `null` if invalid/unsafe.
     */
    private function normalizeDocroot(string $rawDocroot): ?string
    {
        $trimmed = trim($rawDocroot);
        if ($trimmed === '' || $trimmed === '/' || $trimmed === '.') {
            return '';
        }

        if (
            strlen($trimmed) > 512
            || str_contains($trimmed, "\0")
            || preg_match(self::CONTROL_CHAR_REGEX, $trimmed) === 1
            || str_contains($trimmed, '\\')
            || preg_match('/^[a-zA-Z]:/', $trimmed) === 1
        ) {
            return null;
        }

        $stripped = trim($trimmed, '/');
        if ($stripped === '' || $stripped === '.') {
            return '';
        }

        $clean = [];
        foreach (explode('/', $stripped) as $segment) {
            if ($segment === '' || $segment === '.' || $segment === '..' || str_starts_with($segment, '.') || $segment === '__MACOSX') {
                return null;
            }
            $clean[] = $segment;
        }

        return implode('/', $clean);
    }

    /**
     * Opens an entry stream bound to the validated central-directory index (`getStreamIndex` on PHP 8.2+,
     * defeating duplicate-name smuggling) with PHP 8.1 `getStream()` fallback.
     *
     * @return resource|false
     */
    private function openEntryStream(ZipArchive $zip, int $index, string $entryName)
    {
        return method_exists($zip, 'getStreamIndex')
            ? $zip->getStreamIndex($index)
            : $zip->getStream($entryName);
    }

    /**
     * @param array<string, string> $extraHeaders
     * @return array{
     *     status: int,
     *     headers: array<string, string>,
     *     sendBody: bool,
     *     file_path: ?string,
     *     body: ?string,
     *     cache_uri: string,
     *     cached_path: ?string,
     *     zip_stream: null
     * }
     */
    private function plainResponse(int $status, string $body, string $method, array $extraHeaders = []): array
    {
        $headers = HttpHeaders::plainTextErrorHeaders(array_merge([
            'X-PapiHost-Mode' => 'zip_site',
        ], $extraHeaders));

        return [
            'status' => $status,
            'headers' => $headers,
            'sendBody' => $method !== 'HEAD',
            'file_path' => null,
            'body' => $body,
            'cache_uri' => '',
            'cached_path' => null,
            'zip_stream' => null,
        ];
    }

    private static function formatContentType(string $mimeType): string
    {
        if (str_contains($mimeType, ';')) {
            return $mimeType;
        }

        if (
            str_starts_with($mimeType, 'text/')
            || $mimeType === 'application/javascript'
            || $mimeType === 'application/json'
            || $mimeType === 'application/xml'
            || $mimeType === 'application/manifest+json'
            || $mimeType === 'image/svg+xml'
        ) {
            return $mimeType . '; charset=utf-8';
        }

        return $mimeType;
    }
}
