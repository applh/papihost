<?php
declare(strict_types=1);

namespace PapiHost\Domains;

use PapiHost\Cache\CacheConfig;
use PapiHost\Cache\CacheException;
use PapiHost\Cache\CacheSecurityException;
use PapiHost\Cache\PublicPageCache;
use PapiHost\Cache\SafePath;
use PapiHost\Cache\ZipCacheExtractor;
use PapiHost\Core\HttpHeaders;

/**
 * Strategy handler for static `public_root` multi-domain front sites.
 *
 * Resolves confined static files inside `public_root`, warms Tier-1 `PublicPageCache`
 * on cache miss when enabled, and evaluates ETag / If-Modified-Since 304 responses.
 */
final class StaticSiteHandler implements FrontSiteHandlerInterface
{
    private readonly CacheConfig $cacheConfig;

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(array $config, ?CacheConfig $cacheConfig = null)
    {
        $this->cacheConfig = $cacheConfig ?? CacheConfig::fromArray($config);
    }

    /**
     * Resolves a request URI safely inside a configured domain's `public_root`.
     *
     * Rejects traversal, dotfiles, symlinks, root escapes, and forbidden script
     * extensions (`.php`, `.phtml`, `.phar`, etc.). Returns `null` on miss or rejection.
     *
     * @param array<string, mixed> $domainConfig
     * @return array{
     *     file_path: string,
     *     cache_uri: string,
     *     mime_type: string,
     *     size_bytes: int,
     *     mtime: int
     * }|null
     */
    public static function resolveFile(array $domainConfig, string $rawUriPath): ?array
    {
        $publicRoot = $domainConfig['public_root'] ?? null;
        if (!is_string($publicRoot) || trim($publicRoot) === '') {
            return null;
        }

        $realRoot = realpath(trim($publicRoot));
        if ($realRoot === false || !is_dir($realRoot) || is_link(trim($publicRoot))) {
            return null;
        }
        $realRoot = rtrim($realRoot, DIRECTORY_SEPARATOR);

        try {
            $cacheUri = SafePath::normalizePublicUri($rawUriPath);
        } catch (CacheSecurityException) {
            return null;
        }

        $candidate = $realRoot . str_replace('/', DIRECTORY_SEPARATOR, $cacheUri);
        clearstatcache(true, $candidate);

        if (is_link($candidate)) {
            return null;
        }

        // Support clean directory URLs (e.g. /about -> {public_root}/about/index.html)
        if (is_dir($candidate)) {
            $dirIndexUri = rtrim($cacheUri, '/') . '/index.html';
            try {
                $cacheUri = SafePath::normalizePublicUri($dirIndexUri);
            } catch (CacheSecurityException) {
                return null;
            }
            $candidate = $realRoot . str_replace('/', DIRECTORY_SEPARATOR, $cacheUri);
            clearstatcache(true, $candidate);
            if (is_link($candidate)) {
                return null;
            }
        }

        if (!is_file($candidate) || !is_readable($candidate)) {
            return null;
        }

        $realFile = realpath($candidate);
        if ($realFile === false || !str_starts_with($realFile, $realRoot . DIRECTORY_SEPARATOR)) {
            return null;
        }

        // Defense-in-depth: re-verify the resolved relative path inside public_root
        $relativeResolved = str_replace(DIRECTORY_SEPARATOR, '/', substr($realFile, strlen($realRoot)));
        try {
            $cacheUri = SafePath::normalizePublicUri($relativeResolved);
        } catch (CacheSecurityException) {
            return null;
        }

        $sizeBytes = @filesize($realFile);
        $mtime = @filemtime($realFile);
        if ($sizeBytes === false || $mtime === false) {
            return null;
        }

        return [
            'file_path' => $realFile,
            'cache_uri' => $cacheUri,
            'mime_type' => ZipCacheExtractor::detectMimeType($cacheUri, null, $realFile),
            'size_bytes' => (int) $sizeBytes,
            'mtime' => (int) $mtime,
        ];
    }

    /**
     * @param array<string, mixed> $domainConfig
     * @param array<string, mixed> $server
     * @return array{
     *     status: int,
     *     headers: array<string, string>,
     *     sendBody: bool,
     *     file_path: string,
     *     cache_uri: string,
     *     cached_path: ?string
     * }|null
     */
    public function prepareResponse(
        array $domainConfig,
        string $requestHost,
        string $rawUriPath,
        array $server
    ): ?array {
        $method = strtoupper(trim((string) ($server['REQUEST_METHOD'] ?? 'GET')));
        if ($method !== 'GET' && $method !== 'HEAD') {
            return null;
        }

        $file = self::resolveFile($domainConfig, $rawUriPath);
        if ($file === null) {
            return null;
        }

        $cachedPath = null;
        $queryString = trim((string) ($server['QUERY_STRING'] ?? ''));
        $shouldPopulatePublicCache = $this->cacheConfig->enabled
            && $this->cacheConfig->publicBypassEnabled
            && (($domainConfig['cache_public'] ?? true) === true)
            && $queryString === '';

        if ($shouldPopulatePublicCache) {
            $publicCache = new PublicPageCache($this->cacheConfig);
            try {
                $existing = $publicCache->getFilePath($requestHost, $file['cache_uri']);
                $isStale = $existing === null
                    || ((int) (@filemtime($existing) ?: 0) < $file['mtime'])
                    || ((int) (@filesize($existing) ?: -1) !== $file['size_bytes']);

                if ($isStale) {
                    $cachedPath = $publicCache->putFromFile($requestHost, $file['cache_uri'], $file['file_path']);
                } else {
                    $cachedPath = $existing;
                }
            } catch (CacheException) {
                // Non-fatal: still serve the static front-site file even if cache dir is unwritable
                $cachedPath = null;
            }
        }

        $hash = @hash_file('sha256', $file['file_path']);
        $etag = is_string($hash) && $hash !== ''
            ? '"' . $hash . '"'
            : '"' . hash('sha256', $file['file_path'] . '|' . $file['mtime'] . '|' . $file['size_bytes']) . '"';

        $lastModifiedTs = $file['mtime'];
        $lastModified = gmdate('D, d M Y H:i:s', $lastModifiedTs) . ' GMT';
        $ttl = $this->cacheConfig->publicDefaultTtlSec;

        $baseHeaders = [
            'ETag' => $etag,
            'Last-Modified' => $lastModified,
            'Cache-Control' => 'public, max-age=' . $ttl,
            'X-Content-Type-Options' => 'nosniff',
            'X-PapiHost-Cache' => 'MISS',
        ];

        if (HttpHeaders::isNotModified($server, $etag, $lastModifiedTs)) {
            return [
                'status' => 304,
                'headers' => $baseHeaders,
                'sendBody' => false,
                'file_path' => $file['file_path'],
                'cache_uri' => $file['cache_uri'],
                'cached_path' => $cachedPath,
            ];
        }

        $headers = $baseHeaders;
        $headers['Content-Type'] = $file['mime_type'];
        $headers['Content-Length'] = (string) $file['size_bytes'];

        return [
            'status' => 200,
            'headers' => $headers,
            'sendBody' => ($method !== 'HEAD' && $file['size_bytes'] > 0),
            'file_path' => $file['file_path'],
            'cache_uri' => $file['cache_uri'],
            'cached_path' => $cachedPath,
        ];
    }
}
