<?php
declare(strict_types=1);

namespace PapiHost\Domains;

use PapiHost\Cache\CacheConfig;
use PapiHost\Cache\CacheException;
use PapiHost\Cache\PublicPageCache;
use PapiHost\Cache\SafePath;
use PapiHost\Core\AgentConfig;
use PapiHost\Core\AtomicFileStore;
use PapiHost\Core\HttpHeaders;

/**
 * Deterministic HTTP responder for Root Admin single_html domains.
 *
 * Reads the domain's private HTML file outside public/, computes ETag/304 headers,
 * applies per-domain SEO directives, and optionally warms PublicPageCache so
 * Apache .htaccess serves subsequent unauthenticated requests at 0 ms PHP overhead.
 */
final class SingleHtmlHandler implements FrontSiteHandlerInterface
{
    private readonly CacheConfig $cacheConfig;
    private readonly string $domainsStorageDir;

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(array $config, ?CacheConfig $cacheConfig = null)
    {
        $this->cacheConfig = $cacheConfig ?? CacheConfig::fromArray($config);
        $this->domainsStorageDir = AgentConfig::domainsStorageDir($config);
    }

    /**
     * Evaluates a single_html domain request and returns a structured HTTP response plan.
     *
     * @param array<string, mixed> $domainConfig
     * @param array<string, mixed> $server
     * @return array{
     *     status: int,
     *     headers: array<string, string>,
     *     sendBody: bool,
     *     file_path: ?string,
     *     body: ?string,
     *     cached_path: ?string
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
            return [
                'status' => 405,
                'headers' => HttpHeaders::plainTextErrorHeaders(['Allow' => 'GET, HEAD']),
                'sendBody' => $method !== 'HEAD',
                'file_path' => null,
                'body' => "405 Method Not Allowed\n",
                'cached_path' => null,
            ];
        }

        // Single-HTML domains serve '/' and '/index.html' only
        if ($rawUriPath !== '/' && $rawUriPath !== '/index.html') {
            return [
                'status' => 404,
                'headers' => HttpHeaders::plainTextErrorHeaders(),
                'sendBody' => $method !== 'HEAD',
                'file_path' => null,
                'body' => "404 Not Found\n",
                'cached_path' => null,
            ];
        }

        $primaryHost = is_string($domainConfig['primary_host'] ?? null) && trim($domainConfig['primary_host']) !== ''
            ? SafePath::sanitizeHost((string) $domainConfig['primary_host'])
            : SafePath::sanitizeHost($requestHost);

        $htmlFile = $this->resolveConfinedHtmlFile($domainConfig, $primaryHost);
        if ($htmlFile === null) {
            return [
                'status' => 404,
                'headers' => HttpHeaders::plainTextErrorHeaders(),
                'sendBody' => $method !== 'HEAD',
                'file_path' => null,
                'body' => "404 Not Found\n",
                'cached_path' => null,
            ];
        }

        $sizeBytes = @filesize($htmlFile);
        $mtime = @filemtime($htmlFile);
        if ($sizeBytes === false || $mtime === false) {
            return [
                'status' => 500,
                'headers' => HttpHeaders::plainTextErrorHeaders(),
                'sendBody' => $method !== 'HEAD',
                'file_path' => null,
                'body' => "500 Internal Server Error\n",
                'cached_path' => null,
            ];
        }

        $cachedPath = null;
        $queryString = trim((string) ($server['QUERY_STRING'] ?? ''));
        $cachePublic = ($domainConfig['cache_public'] ?? true) === true;
        $shouldWarmCache = $this->cacheConfig->enabled
            && $this->cacheConfig->publicBypassEnabled
            && $cachePublic
            && $queryString === '';

        if ($shouldWarmCache) {
            $publicCache = new PublicPageCache($this->cacheConfig);
            try {
                $existing = $publicCache->getFilePath($requestHost, '/index.html');
                $isStale = $existing === null
                    || ((int) (@filemtime($existing) ?: 0) < (int) $mtime)
                    || ((int) (@filesize($existing) ?: -1) !== (int) $sizeBytes);

                $cachedPath = $isStale
                    ? $publicCache->putFromFile($requestHost, '/index.html', $htmlFile)
                    : $existing;
            } catch (CacheException) {
                $cachedPath = null;
            }
        }

        $sha256 = is_string($domainConfig['html_sha256'] ?? null) && $domainConfig['html_sha256'] !== ''
            ? (string) $domainConfig['html_sha256']
            : (@hash_file('sha256', $htmlFile) ?: hash('sha256', $htmlFile . '|' . $mtime . '|' . $sizeBytes));

        $etag = '"' . $sha256 . '"';
        $lastModifiedTs = (int) $mtime;
        $lastModified = gmdate('D, d M Y H:i:s', $lastModifiedTs) . ' GMT';
        $ttl = isset($domainConfig['cache_ttl_sec']) && is_int($domainConfig['cache_ttl_sec'])
            ? max(0, $domainConfig['cache_ttl_sec'])
            : $this->cacheConfig->publicDefaultTtlSec;

        $headers = [
            'ETag' => $etag,
            'Last-Modified' => $lastModified,
            'Cache-Control' => $cachePublic && $ttl > 0
                ? 'public, max-age=' . $ttl
                : 'no-cache, must-revalidate',
            'X-Content-Type-Options' => 'nosniff',
            'Referrer-Policy' => 'strict-origin-when-cross-origin',
            'X-PapiHost-Mode' => 'single_html',
            'X-PapiHost-Cache' => 'MISS',
        ];

        if (($domainConfig['seo_allow_bots'] ?? false) !== true) {
            $headers['X-Robots-Tag'] = 'noindex, nofollow, noarchive';
        }

        if (HttpHeaders::isNotModified($server, $etag, $lastModifiedTs)) {
            return [
                'status' => 304,
                'headers' => $headers,
                'sendBody' => false,
                'file_path' => $htmlFile,
                'body' => null,
                'cached_path' => $cachedPath,
            ];
        }

        $headers['Content-Type'] = 'text/html; charset=utf-8';
        $headers['Content-Length'] = (string) ((int) $sizeBytes);

        return [
            'status' => 200,
            'headers' => $headers,
            'sendBody' => $method !== 'HEAD' && ((int) $sizeBytes) > 0,
            'file_path' => $htmlFile,
            'body' => null,
            'cached_path' => $cachedPath,
        ];
    }

    /**
     * Resolves and strictly confines the Single-HTML file inside storage/domains/.
     *
     * @param array<string, mixed> $domainConfig
     */
    private function resolveConfinedHtmlFile(array $domainConfig, string $primaryHost): ?string
    {
        $explicit = is_string($domainConfig['html_file'] ?? null) ? $domainConfig['html_file'] : null;
        return AtomicFileStore::resolveConfinedFile($this->domainsStorageDir, $primaryHost, $explicit, 'index.html');
    }
}
