<?php
declare(strict_types=1);

namespace PapiHost\Domains;

use PapiHost\Cache\CacheConfig;
use PapiHost\Cache\CacheException;
use PapiHost\Cache\PublicPageCache;
use PapiHost\Cache\SafePath;
use PapiHost\Core\HardenedHttpClient;
use PapiHost\Core\HttpHeaders;

/**
 * Hardened PHP cURL reverse proxy handler for IONOS shared hosting.
 *
 * Features:
 *  - Read-only GET / HEAD enforcement (405 on mutations).
 *  - Pre-connection DNS validation and CURLOPT_RESOLVE IP pinning via ProxySecurityGuard.
 *  - Bounded connect/total timeouts and incremental CURLOPT_WRITEFUNCTION body cap.
 *  - Hop-by-hop header stripping, Set-Cookie suppression, and optional Location redirect rewriting.
 *  - Optional PublicPageCache population for cacheable 200 OK GET responses.
 */
final class ReverseProxyHandler implements FrontSiteHandlerInterface
{
    private const CONNECT_TIMEOUT_SEC = 5;
    private const DEFAULT_TIMEOUT_SEC = 12;
    private const DEFAULT_MAX_BYTES = 5 * 1024 * 1024; // 5 MB

    /** @var string[] */
    private const HOP_BY_HOP_HEADERS = [
        'connection',
        'keep-alive',
        'proxy-authenticate',
        'proxy-authorization',
        'te',
        'trailer',
        'trailers',
        'transfer-encoding',
        'upgrade',
        'set-cookie',
        'content-length',
        'content-encoding',
        'alt-svc',
        'server',
        'x-powered-by',
    ];

    /** @var string[] */
    private const FORWARDABLE_RESPONSE_HEADERS = [
        'content-type',
        'cache-control',
        'etag',
        'last-modified',
        'expires',
        'location',
        'vary',
        'content-disposition',
        'content-language',
    ];

    private readonly CacheConfig $cacheConfig;
    /** @var (callable(array<string, mixed>): array{status: int, headers: array<string, string>, body: string, latency_ms?: int})|null */
    private readonly mixed $transportOverride;
    /** @var (callable(string): string[])|null */
    private readonly mixed $dnsResolverOverride;

    /**
     * @param array<string, mixed> $config
     * @param (callable(array<string, mixed>): array{status: int, headers: array<string, string>, body: string, latency_ms?: int})|null $transportOverride
     * @param (callable(string): string[])|null $dnsResolverOverride
     */
    public function __construct(
        array $config,
        ?CacheConfig $cacheConfig = null,
        ?callable $transportOverride = null,
        ?callable $dnsResolverOverride = null
    ) {
        $this->cacheConfig = $cacheConfig ?? CacheConfig::fromArray($config);
        $this->transportOverride = $transportOverride;
        $this->dnsResolverOverride = $dnsResolverOverride;
    }

    /**
     * Executes a read-only reverse proxy request and returns a structured HTTP response plan.
     *
     * @param array<string, mixed> $domainConfig
     * @param array<string, mixed> $server
     * @param string[] $managedHosts
     * @return array{
     *     status: int,
     *     headers: array<string, string>,
     *     sendBody: bool,
     *     body: string,
     *     cached_path: ?string
     * }
     */
    public function prepareResponse(
        array $domainConfig,
        string $requestHost,
        string $rawUriPath,
        array $server,
        array $managedHosts = []
    ): array {
        $method = strtoupper(trim((string) ($server['REQUEST_METHOD'] ?? 'GET')));
        if ($method !== 'GET' && $method !== 'HEAD') {
            return $this->plainError(405, '405 Method Not Allowed', ['Allow' => 'GET, HEAD']);
        }

        if (ProxySecurityGuard::detectProxyLoop($server)) {
            return $this->plainError(508, '508 Loop Detected');
        }

        $targetBaseUrl = is_string($domainConfig['proxy_target_url'] ?? null)
            ? trim((string) $domainConfig['proxy_target_url'])
            : '';
        if ($targetBaseUrl === '') {
            return $this->plainError(502, '502 Bad Gateway: missing proxy target URL.');
        }

        $pathMode = strtolower(trim((string) ($domainConfig['proxy_path_mode'] ?? DomainRecord::PATH_MODE_PASSTHROUGH)));
        if ($pathMode === DomainRecord::PATH_MODE_ROOT_ONLY && $rawUriPath !== '/' && $rawUriPath !== '/index.html') {
            return $this->plainError(404, '404 Not Found');
        }

        $queryString = trim((string) ($server['QUERY_STRING'] ?? ''));
        $upstreamUrl = self::buildUpstreamUrl($targetBaseUrl, $rawUriPath, $queryString, $pathMode);

        $blockedHosts = array_values(array_unique(array_merge([$requestHost], $managedHosts)));
        try {
            $resolved = ProxySecurityGuard::resolveAndValidateTarget(
                $upstreamUrl,
                $blockedHosts,
                $this->dnsResolverOverride
            );
        } catch (\Throwable $e) {
            return $this->plainError(502, '502 Bad Gateway: ' . $e->getMessage());
        }

        $timeoutSec = max(1, min(25, (int) ($domainConfig['proxy_timeout_sec'] ?? self::DEFAULT_TIMEOUT_SEC)));
        $maxBytes = max(1024, min(10 * 1024 * 1024, (int) ($domainConfig['proxy_max_bytes'] ?? self::DEFAULT_MAX_BYTES)));
        $rewriteRedirects = ($domainConfig['proxy_rewrite_redirects'] ?? true) === true;

        $reqHeaders = $this->buildUpstreamRequestHeaders($requestHost, $server);

        try {
            $upstream = $this->dispatchUpstream([
                'method' => $method,
                'url' => $upstreamUrl,
                'host' => $resolved['host'],
                'port' => $resolved['port'],
                'pinned_ip' => $resolved['pinned_ip'],
                'timeout_sec' => $timeoutSec,
                'max_bytes' => $maxBytes,
                'headers' => $reqHeaders,
            ]);
        } catch (\RuntimeException $e) {
            $code = $e->getCode() === 504 ? 504 : 502;
            $label = $code === 504 ? '504 Gateway Timeout' : '502 Bad Gateway';
            return $this->plainError($code, $label . ': ' . $e->getMessage());
        }

        $status = (int) $upstream['status'];
        if ($status < 100 || $status > 599) {
            return $this->plainError(502, '502 Bad Gateway: invalid upstream status.');
        }

        $sanitizedHeaders = $this->sanitizeResponseHeaders(
            $upstream['headers'],
            $requestHost,
            $resolved['host'],
            $resolved['scheme'],
            HttpHeaders::isHttps($server) ? 'https' : 'http',
            $rewriteRedirects
        );

        $sanitizedHeaders['X-Content-Type-Options'] = 'nosniff';
        $sanitizedHeaders['X-PapiHost-Mode'] = 'proxy';
        $sanitizedHeaders['X-PapiHost-Cache'] = 'MISS';
        if (($domainConfig['seo_allow_bots'] ?? false) !== true) {
            $sanitizedHeaders['X-Robots-Tag'] = 'noindex, nofollow, noarchive';
        }

        $body = $method === 'HEAD' || $status === 204 || $status === 304 ? '' : (string) $upstream['body'];
        $sanitizedHeaders['Content-Length'] = (string) strlen($body);

        $cachedPath = null;
        $cachePublic = ($domainConfig['cache_public'] ?? false) === true;
        $cacheTtl = isset($domainConfig['cache_ttl_sec']) && is_int($domainConfig['cache_ttl_sec'])
            ? max(0, $domainConfig['cache_ttl_sec'])
            : 0;

        if (
            $method === 'GET'
            && $status === 200
            && $body !== ''
            && $cachePublic
            && $cacheTtl > 0
            && $this->cacheConfig->enabled
            && $this->cacheConfig->publicBypassEnabled
            && $queryString === ''
            && $this->isResponseCacheable($sanitizedHeaders)
        ) {
            $sanitizedHeaders['Cache-Control'] = 'public, max-age=' . $cacheTtl;
            try {
                $cacheUri = SafePath::normalizePublicUri($rawUriPath);
                $publicCache = new PublicPageCache($this->cacheConfig);
                $cachedPath = $publicCache->put($requestHost, $cacheUri, $body);
            } catch (CacheException) {
                $cachedPath = null;
            }
        } elseif (!isset($sanitizedHeaders['Cache-Control'])) {
            $sanitizedHeaders['Cache-Control'] = 'no-cache, must-revalidate';
        }

        return [
            'status' => $status,
            'headers' => $sanitizedHeaders,
            'sendBody' => $method !== 'HEAD' && $body !== '',
            'body' => $body,
            'cached_path' => $cachedPath,
        ];
    }

    /**
     * Root Admin diagnostic probe testing upstream URL validation, DNS safety,
     * reachability, HTTP status, content type, and latency.
     *
     * @param string[] $blockedHosts
     * @return array<string, mixed>
     */
    public function probeUpstream(string $rawUrl, array $blockedHosts = [], int $timeoutSec = 8): array
    {
        $started = microtime(true);
        $resolved = ProxySecurityGuard::resolveAndValidateTarget(
            $rawUrl,
            $blockedHosts,
            $this->dnsResolverOverride
        );

        $boundedTimeout = max(1, min(15, $timeoutSec));
        $response = $this->dispatchUpstream([
            'method' => 'GET',
            'url' => $resolved['normalized_url'],
            'host' => $resolved['host'],
            'port' => $resolved['port'],
            'pinned_ip' => $resolved['pinned_ip'],
            'timeout_sec' => $boundedTimeout,
            'max_bytes' => 262144, // 256 KB diagnostic preview cap
            'headers' => [
                'Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'User-Agent: PapiHost-Proxy-Probe/1.0',
                'Via: 1.1 ' . ProxySecurityGuard::PROXY_VIA_MARKER,
                'X-PapiHost-Proxy-Hop: 1',
            ],
        ]);

        $latencyMs = (int) round((microtime(true) - $started) * 1000);
        $headersLower = [];
        foreach ($response['headers'] as $k => $v) {
            $headersLower[strtolower($k)] = $v;
        }

        return [
            'reachable' => $response['status'] >= 100 && $response['status'] < 500,
            'status' => (int) $response['status'],
            'normalized_url' => $resolved['normalized_url'],
            'resolved_host' => $resolved['host'],
            'pinned_ip' => $resolved['pinned_ip'],
            'content_type' => $headersLower['content-type'] ?? null,
            'location' => $headersLower['location'] ?? null,
            'sample_bytes' => strlen((string) $response['body']),
            'latency_ms' => $response['latency_ms'] ?? $latencyMs,
        ];
    }

    /**
     * Builds the upstream request URL from the configured base URL and incoming URI.
     */
    public static function buildUpstreamUrl(
        string $targetBaseUrl,
        string $rawUriPath,
        string $queryString,
        string $pathMode
    ): string {
        $parts = parse_url($targetBaseUrl);
        if (!is_array($parts)) {
            return $targetBaseUrl;
        }

        $scheme = strtolower((string) ($parts['scheme'] ?? 'https'));
        $host = strtolower((string) ($parts['host'] ?? ''));
        $port = isset($parts['port']) ? ':' . (int) $parts['port'] : '';
        $basePath = isset($parts['path']) && is_string($parts['path']) ? rtrim($parts['path'], '/') : '';

        if ($pathMode === DomainRecord::PATH_MODE_ROOT_ONLY) {
            $finalPath = $basePath === '' ? '/' : $basePath;
            $baseQuery = isset($parts['query']) && is_string($parts['query']) ? $parts['query'] : '';
            $finalQuery = $baseQuery !== '' ? $baseQuery : $queryString;
        } else {
            $incomingPath = str_starts_with($rawUriPath, '/') ? $rawUriPath : '/' . $rawUriPath;
            $finalPath = $basePath . $incomingPath;
            $finalQuery = $queryString;
        }

        return $scheme . '://' . $host . $port . $finalPath . ($finalQuery !== '' ? '?' . $finalQuery : '');
    }

    /**
     * @param array<string, mixed> $request
     * @return array{status: int, headers: array<string, string>, body: string, latency_ms?: int}
     */
    private function dispatchUpstream(array $request): array
    {
        if ($this->transportOverride !== null) {
            return ($this->transportOverride)($request);
        }

        return HardenedHttpClient::send([
            'method' => (string) ($request['method'] ?? 'GET'),
            'url' => (string) $request['url'],
            'host' => (string) $request['host'],
            'port' => (int) $request['port'],
            'pinned_ip' => (string) $request['pinned_ip'],
            'headers' => is_array($request['headers'] ?? null) ? $request['headers'] : [],
            'connect_timeout_sec' => self::CONNECT_TIMEOUT_SEC,
            'timeout_sec' => (int) $request['timeout_sec'],
            'max_bytes' => (int) $request['max_bytes'],
            'auto_decompress' => true,
        ]);
    }

    /**
     * @param array<string, mixed> $server
     * @return string[]
     */
    private function buildUpstreamRequestHeaders(string $requestHost, array $server): array
    {
        $headers = [
            'X-Forwarded-Host: ' . $requestHost,
            'X-Forwarded-Proto: ' . (HttpHeaders::isHttps($server) ? 'https' : 'http'),
            'Via: 1.1 ' . ProxySecurityGuard::PROXY_VIA_MARKER,
            'X-PapiHost-Proxy-Hop: 1',
        ];

        $passthrough = [
            'HTTP_ACCEPT' => 'Accept',
            'HTTP_ACCEPT_LANGUAGE' => 'Accept-Language',
            'HTTP_IF_NONE_MATCH' => 'If-None-Match',
            'HTTP_IF_MODIFIED_SINCE' => 'If-Modified-Since',
        ];

        foreach ($passthrough as $srvKey => $headerName) {
            if (isset($server[$srvKey]) && is_string($server[$srvKey])) {
                $val = trim($server[$srvKey]);
                if ($val !== '' && preg_match('/[\x00-\x1F\x7F]/', $val) !== 1) {
                    $headers[] = $headerName . ': ' . $val;
                }
            }
        }

        $headers[] = 'User-Agent: PapiHost-Proxy/1.0';
        return $headers;
    }

    /**
     * @param array<string, string> $rawHeaders
     * @return array<string, string>
     */
    private function sanitizeResponseHeaders(
        array $rawHeaders,
        string $requestHost,
        string $upstreamHost,
        string $upstreamScheme,
        string $requestScheme,
        bool $rewriteRedirects
    ): array {
        $clean = [];

        foreach ($rawHeaders as $name => $value) {
            $lower = strtolower(trim($name));
            if ($lower === '' || in_array($lower, self::HOP_BY_HOP_HEADERS, true)) {
                continue;
            }
            if (!in_array($lower, self::FORWARDABLE_RESPONSE_HEADERS, true)) {
                continue;
            }
            if (preg_match('/[\x00-\x1F\x7F]/', $value) === 1) {
                continue;
            }

            if ($lower === 'location' && $rewriteRedirects) {
                $value = self::rewriteLocationHeader($value, $upstreamScheme, $upstreamHost, $requestScheme, $requestHost);
            }

            $canonicalName = HttpHeaders::canonicalName($lower);
            $clean[$canonicalName] = $value;
        }

        if (!isset($clean['Content-Type'])) {
            $clean['Content-Type'] = 'application/octet-stream';
        }

        return $clean;
    }

    /**
     * Rewrites upstream Location redirects pointing to the origin host back to the hosted domain.
     */
    public static function rewriteLocationHeader(
        string $location,
        string $upstreamScheme,
        string $upstreamHost,
        string $requestScheme,
        string $requestHost
    ): string {
        $trimmed = trim($location);
        if ($trimmed === '' || str_starts_with($trimmed, '/')) {
            return $trimmed;
        }

        $parsed = parse_url($trimmed);
        if (!is_array($parsed) || !isset($parsed['host'])) {
            return $trimmed;
        }

        if (strtolower((string) $parsed['host']) !== strtolower($upstreamHost)) {
            return $trimmed;
        }

        $path = isset($parsed['path']) && is_string($parsed['path']) ? $parsed['path'] : '/';
        $query = isset($parsed['query']) && is_string($parsed['query']) && $parsed['query'] !== ''
            ? '?' . $parsed['query']
            : '';
        $fragment = isset($parsed['fragment']) && is_string($parsed['fragment']) && $parsed['fragment'] !== ''
            ? '#' . $parsed['fragment']
            : '';

        return $requestScheme . '://' . $requestHost . $path . $query . $fragment;
    }

    /**
     * @param array<string, string> $headers
     */
    private function isResponseCacheable(array $headers): bool
    {
        $cc = strtolower((string) ($headers['Cache-Control'] ?? ''));
        if ($cc !== '' && (str_contains($cc, 'no-store') || str_contains($cc, 'private') || str_contains($cc, 'no-cache'))) {
            return false;
        }

        $ct = strtolower((string) ($headers['Content-Type'] ?? ''));
        return str_contains($ct, 'text/html')
            || str_contains($ct, 'text/css')
            || str_contains($ct, 'javascript')
            || str_contains($ct, 'image/')
            || str_contains($ct, 'font/')
            || str_contains($ct, 'application/json')
            || str_contains($ct, 'text/plain');
    }

    /**
     * @param array<string, string> $extraHeaders
     * @return array{status: int, headers: array<string, string>, sendBody: bool, body: string, cached_path: null}
     */
    private function plainError(int $status, string $message, array $extraHeaders = []): array
    {
        return [
            'status' => $status,
            'headers' => HttpHeaders::plainTextErrorHeaders($extraHeaders),
            'sendBody' => true,
            'body' => $message . "\n",
            'cached_path' => null,
        ];
    }
}
