<?php
declare(strict_types=1);

namespace PapiHost;

use PapiHost\Cache\CacheConfig;
use PapiHost\Cache\CacheEntry;
use PapiHost\Cache\CacheException;
use PapiHost\Cache\CacheGarbageCollector;
use PapiHost\Cache\CacheNotFoundException;
use PapiHost\Cache\CacheSecurityException;
use PapiHost\Cache\CacheStore;
use PapiHost\Cache\DomainRegistry;
use PapiHost\Cache\HttpFileResponder;
use PapiHost\Cache\MemberWorkspaceAccess;
use PapiHost\Cache\PublicPageCache;
use PapiHost\Cache\SafePath;
use PapiHost\Cache\WorkspaceAccessInterface;
use PapiHost\Cache\ZipCacheExtractor;
use PapiHost\Domains\ReverseProxyHandler;
use PapiHost\Domains\SingleHtmlHandler;
use PapiHost\Domains\ZipSiteHandler;
use PapiHost\Forms\FormBuilderPage;
use PapiHost\Forms\FormRuntimeHandler;

/**
 * Single front controller for all public HTTP requests routed through public/index.php.
 * Keeps public/ strictly limited to index.php and a minimal .htaccess file while
 * eliminating Apache MultiViews basename collisions (/mcp, /api/*) on shared hosts like IONOS.
 *
 * Stage-1 routing order:
 * 1. Prioritized PapiHost system routes: /mcp, /api, /api/<action>, /robots.txt, /sitemap.xml.
 * 2. Private workspace ZIP delivery: /workspace/{member_id}/files/{entry_path}
 *    (MemberWorkspaceAccess -> ZipCacheExtractor -> HttpFileResponder with isPrivate: true).
 * 3. Multi-domain public front-site delivery via DomainRegistry + PublicPageCache
 *    (serves static files from configured public_root with ETag/304 and populates public cache on miss).
 * 4. Default fallback: LandingPage for '/' or '/index.php', otherwise 404 Not Found.
 */
final class FrontController
{
    private const STREAM_CHUNK_BYTES = 65536; // 64 KB
    private const WORKSPACE_FILE_ROUTE_REGEX = '#^/workspace/([^/]+)/files/(.+)$#';

    /** @var array<string, mixed>|null */
    private readonly ?array $configOverride;

    /** @var array<string, mixed>|null */
    private readonly ?array $serverOverride;

    /** @var array<string, mixed>|null */
    private readonly ?array $queryOverride;

    private readonly ?WorkspaceAccessInterface $workspaceAccessOverride;

    /**
     * @param array<string, mixed>|null $config Optional config override (defaults to PapiHost\loadConfig()).
     * @param array<string, mixed>|null $server Optional $_SERVER override for deterministic CLI tests.
     * @param array<string, mixed>|null $query Optional $_GET override for deterministic CLI tests.
     */
    public function __construct(
        ?array $config = null,
        ?array $server = null,
        ?array $query = null,
        ?WorkspaceAccessInterface $workspaceAccess = null
    ) {
        $this->configOverride = $config;
        $this->serverOverride = $server;
        $this->queryOverride = $query;
        $this->workspaceAccessOverride = $workspaceAccess;
    }

    public function handle(): never
    {
        $srv = $this->serverOverride ?? $_SERVER;
        $query = $this->queryOverride ?? $_GET;

        $path = self::resolveRequestPath($srv);
        $rawUriPath = self::resolveRawUriPath($srv);
        $route = self::matchRoute($path, $query);
        $config = $this->loadRuntimeConfig();
        $isManagement = self::isManagementHost($config ?? [], $srv);

        // 1. Prioritized PapiHost system routes (restricted to management_hosts when configured)
        if ($isManagement && $route['type'] === 'mcp') {
            (new McpServer())->handleHttpRequest();
        }

        if ($isManagement && $route['type'] === 'api') {
            $action = $route['action'] ?? null;
            if (is_string($action) && $action !== '') {
                (new Application())->handleHttpRequest($action);
            }
            (new Application())->handleHttpRequest();
        }

        if ($route['type'] === 'robots') {
            [$reqHost, $domainCfg] = $this->resolveActiveDomainContext($config, $srv);
            (new SeoControl($config))->sendRobotsTxt($domainCfg, $reqHost);
        }

        if ($route['type'] === 'sitemap') {
            [$reqHost, $domainCfg] = $this->resolveActiveDomainContext($config, $srv);
            (new SeoControl($config))->sendSitemapXml($domainCfg, $reqHost);
        }

        // 2. Stage-1 private workspace delivery: /workspace/{member_id}/files/{entry_path}
        if ($isManagement && $route['type'] === 'workspace_file') {
            $this->handleWorkspaceFile((string) $route['member_id'], (string) $route['entry_path'], $srv);
        }

        // 2b. Standalone zero-dependency PHP Form Builder Webapp on management_hosts (/forms-builder)
        if ($isManagement && $route['type'] === 'forms_builder') {
            $formsCfg = is_array($config['forms'] ?? null) ? $config['forms'] : [];
            if (($formsCfg['builder_enabled'] ?? true) !== false) {
                (new FormBuilderPage($config ?? []))->render();
            }
        }

        // 3. Stage-1 multi-domain front-site handler (canonical 301, /_forms/*, single_html, proxy, zip_site, or static public_root)
        $this->tryHandleFrontSite($rawUriPath, $srv);

        // 4. Default LandingPage (management hosts) / 404 fallback
        if ($isManagement && ($path === '/' || $path === '/index.php')) {
            (new LandingPage())->render();
        }

        $this->sendPlainTextError(404, '404 Not Found');
    }

    /**
     * Checks whether the incoming request host is authorized to access management routes
     * (/mcp, /api/*, /workspace/*). When `management_hosts` is unset or empty, preserves
     * backward-compatible access on all hosts.
     *
     * @param array<string, mixed> $config
     * @param array<string, mixed> $server
     */
    public static function isManagementHost(array $config, array $server): bool
    {
        $rawAllowed = $config['management_hosts'] ?? [];
        if (!is_array($rawAllowed) || $rawAllowed === []) {
            return true;
        }

        $allowed = [];
        foreach ($rawAllowed as $entry) {
            if (!is_string($entry) || trim($entry) === '') {
                continue;
            }
            try {
                $allowed[] = SafePath::sanitizeHost($entry);
            } catch (CacheSecurityException) {
                // Ignore invalid entries
            }
        }

        if ($allowed === []) {
            return true;
        }

        $rawHost = trim((string) ($server['HTTP_HOST'] ?? ''));
        if ($rawHost === '') {
            return false;
        }

        try {
            $host = SafePath::sanitizeHost($rawHost);
        } catch (CacheSecurityException) {
            return false;
        }

        return in_array($host, $allowed, true);
    }

    /**
     * Resolves the normalized route path (stripping optional subdirectory SCRIPT_NAME
     * prefix and trimming trailing slashes for non-root paths).
     *
     * @param array<string, mixed>|null $server
     */
    public static function resolveRequestPath(?array $server = null): string
    {
        $uriPath = self::resolveRawUriPath($server);
        $trimmed = trim($uriPath, '/');
        return $trimmed === '' ? '/' : '/' . $trimmed;
    }

    /**
     * Resolves the request URI path while preserving any trailing slash (needed for
     * directory index mapping in multi-domain public front-site cache resolution).
     *
     * @param array<string, mixed>|null $server
     */
    public static function resolveRawUriPath(?array $server = null): string
    {
        $srv = $server ?? $_SERVER;
        $requestUri = (string) ($srv['REQUEST_URI'] ?? '/');
        $uriPath = (string) (parse_url($requestUri, PHP_URL_PATH) ?: '/');
        if ($uriPath === '' || !str_starts_with($uriPath, '/')) {
            $uriPath = '/' . ltrim($uriPath, '/');
        }

        $scriptDir = str_replace('\\', '/', dirname((string) ($srv['SCRIPT_NAME'] ?? '/index.php')));
        if ($scriptDir !== '/' && $scriptDir !== '.' && str_starts_with($uriPath, $scriptDir . '/')) {
            $uriPath = substr($uriPath, strlen($scriptDir)) ?: '/';
        } elseif ($scriptDir !== '/' && $scriptDir !== '.' && $uriPath === $scriptDir) {
            $uriPath = '/';
        }

        return $uriPath;
    }

    /**
     * Matches `/workspace/{member_id}/files/{entry_path}` and returns decoded components,
     * or `null` if the path does not match.
     *
     * @return array{member_id: string, entry_path: string}|null
     */
    public static function matchWorkspaceFileRoute(string $path): ?array
    {
        if (preg_match(self::WORKSPACE_FILE_ROUTE_REGEX, $path, $matches) !== 1) {
            return null;
        }

        return [
            'member_id' => rawurldecode($matches[1]),
            'entry_path' => rawurldecode($matches[2]),
        ];
    }

    /**
     * Pure deterministic route matcher preserving exact PapiHost route precedence.
     *
     * @param array<string, mixed> $query
     * @return array<string, mixed>
     */
    public static function matchRoute(string $path, array $query = []): array
    {
        $explicitRoute = strtolower(trim((string) ($query['__route'] ?? '')));
        $explicitSeo = strtolower(trim((string) ($query['__seo'] ?? '')));

        if ($explicitRoute === 'mcp' || $path === '/mcp') {
            return ['type' => 'mcp'];
        }

        if ($explicitRoute === 'api' || $path === '/api') {
            return ['type' => 'api', 'action' => null];
        }

        if (preg_match('#^/api/([a-zA-Z0-9._-]{1,64})$#', $path, $matches) === 1) {
            return ['type' => 'api', 'action' => $matches[1]];
        }

        if ($explicitSeo === 'robots' || $path === '/robots.txt') {
            return ['type' => 'robots'];
        }

        if ($explicitSeo === 'sitemap' || $path === '/sitemap.xml') {
            return ['type' => 'sitemap'];
        }

        $workspaceMatch = self::matchWorkspaceFileRoute($path);
        if ($workspaceMatch !== null) {
            return [
                'type' => 'workspace_file',
                'member_id' => $workspaceMatch['member_id'],
                'entry_path' => $workspaceMatch['entry_path'],
            ];
        }

        if ($explicitRoute === 'forms-builder' || $path === '/forms-builder') {
            return ['type' => 'forms_builder'];
        }

        return [
            'type' => 'front_site',
            'path' => $path,
        ];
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
    public function resolveFrontSiteFile(array $domainConfig, string $rawUriPath): ?array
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
     * Evaluates a Stage-1 `/workspace/{member_id}/files/{entry_path}` request without
     * emitting headers or exiting (used by `handleWorkspaceFile()` and CLI tests).
     *
     * @param array<string, mixed>|null $server
     * @return array{
     *     status: int,
     *     headers: array<string, string>,
     *     message: ?string,
     *     entry: ?CacheEntry,
     *     store: ?CacheStore,
     *     config: ?CacheConfig
     * }
     */
    public function prepareWorkspaceFileResponse(
        string $memberId,
        string $entryPath,
        ?array $server = null
    ): array {
        $srv = $server ?? $this->serverOverride ?? $_SERVER;
        $method = strtoupper(trim((string) ($srv['REQUEST_METHOD'] ?? 'GET')));

        if ($method !== 'GET' && $method !== 'HEAD') {
            return [
                'status' => 405,
                'headers' => [
                    'Allow' => 'GET, HEAD',
                    'Content-Type' => 'text/plain; charset=utf-8',
                    'X-Content-Type-Options' => 'nosniff',
                    'Cache-Control' => 'no-store, max-age=0',
                ],
                'message' => '405 Method Not Allowed',
                'entry' => null,
                'store' => null,
                'config' => null,
            ];
        }

        $config = $this->loadRuntimeConfig();
        if ($config === null) {
            return [
                'status' => 503,
                'headers' => [
                    'Content-Type' => 'text/plain; charset=utf-8',
                    'X-Content-Type-Options' => 'nosniff',
                    'Cache-Control' => 'no-store, max-age=0',
                ],
                'message' => '503 Service Unavailable',
                'entry' => null,
                'store' => null,
                'config' => null,
            ];
        }

        $access = $this->workspaceAccessOverride ?? new MemberWorkspaceAccess($config, $srv);
        if (!$access->authorize($memberId, $entryPath)) {
            return [
                'status' => 403,
                'headers' => HttpFileResponder::buildForbiddenHeaders(),
                'message' => '403 Forbidden',
                'entry' => null,
                'store' => null,
                'config' => null,
            ];
        }

        $cacheConfig = CacheConfig::fromArray($config);
        $store = new CacheStore($cacheConfig);
        $extractor = new ZipCacheExtractor($store, $cacheConfig);

        $domain = null;
        $rawHost = (string) ($srv['HTTP_HOST'] ?? '');
        if ($rawHost !== '') {
            try {
                $domain = SafePath::sanitizeHost($rawHost);
            } catch (CacheSecurityException) {
                $domain = null;
            }
        }

        try {
            $entry = $extractor->fetchWorkspaceEntry($memberId, $entryPath, $domain);
        } catch (CacheNotFoundException) {
            return [
                'status' => 404,
                'headers' => [
                    'Content-Type' => 'text/plain; charset=utf-8',
                    'X-Content-Type-Options' => 'nosniff',
                    'Cache-Control' => 'no-store, max-age=0',
                    'Vary' => 'Cookie, Authorization',
                ],
                'message' => '404 Not Found',
                'entry' => null,
                'store' => $store,
                'config' => $cacheConfig,
            ];
        } catch (CacheSecurityException) {
            return [
                'status' => 400,
                'headers' => [
                    'Content-Type' => 'text/plain; charset=utf-8',
                    'X-Content-Type-Options' => 'nosniff',
                    'Cache-Control' => 'no-store, max-age=0',
                    'Vary' => 'Cookie, Authorization',
                ],
                'message' => '400 Bad Request',
                'entry' => null,
                'store' => $store,
                'config' => $cacheConfig,
            ];
        } catch (CacheException) {
            return [
                'status' => 500,
                'headers' => [
                    'Content-Type' => 'text/plain; charset=utf-8',
                    'X-Content-Type-Options' => 'nosniff',
                    'Cache-Control' => 'no-store, max-age=0',
                ],
                'message' => '500 Internal Server Error',
                'entry' => null,
                'store' => $store,
                'config' => $cacheConfig,
            ];
        }

        return [
            'status' => 200,
            'headers' => [],
            'message' => null,
            'entry' => $entry,
            'store' => $store,
            'config' => $cacheConfig,
        ];
    }

    /**
     * Evaluates a Stage-1 multi-domain front-site request via `DomainRegistry`,
     * populates `PublicPageCache` on cache miss when enabled, and prepares an
     * ETag/304-aware response plan (or returns `null` to fall back to LandingPage/404).
     *
     * @param array<string, mixed>|null $server
     * @return array{
     *     status: int,
     *     headers: array<string, string>,
     *     sendBody: bool,
     *     file_path: string,
     *     cache_uri: string,
     *     cached_path: ?string
     * }|null
     */
    public function prepareFrontSiteResponse(
        string $rawUriPath,
        ?array $server = null,
        ?callable $proxyTransport = null,
        ?callable $proxyDnsResolver = null
    ): ?array {
        $srv = $server ?? $this->serverOverride ?? $_SERVER;
        $method = strtoupper(trim((string) ($srv['REQUEST_METHOD'] ?? 'GET')));

        $rawHost = trim((string) ($srv['HTTP_HOST'] ?? ''));
        if ($rawHost === '') {
            return null;
        }

        $config = $this->loadRuntimeConfig();
        if ($config === null) {
            return null;
        }

        try {
            $requestHost = SafePath::sanitizeHost($rawHost);
        } catch (CacheSecurityException) {
            return null;
        }

        $cacheConfig = CacheConfig::fromArray($config);
        $registry = new DomainRegistry($cacheConfig);
        $domainConfig = $registry->resolveHost($requestHost);
        if ($domainConfig === null) {
            return null;
        }

        if (($domainConfig['enabled'] ?? true) !== true) {
            return null;
        }

        // Canonical 301 redirect from alias hostname to primary hostname when enabled
        $primaryHost = is_string($domainConfig['primary_host'] ?? null) ? trim((string) $domainConfig['primary_host']) : $requestHost;
        if (
            ($domainConfig['is_alias'] ?? false) === true
            && ($domainConfig['canonical_redirect'] ?? false) === true
            && $primaryHost !== ''
            && $primaryHost !== $requestHost
        ) {
            $https = strtolower((string) ($srv['HTTPS'] ?? ''));
            $forwardedProto = strtolower((string) ($srv['HTTP_X_FORWARDED_PROTO'] ?? ''));
            $scheme = ($https === 'on' || $https === '1' || $forwardedProto === 'https') ? 'https' : 'http';
            $qs = trim((string) ($srv['QUERY_STRING'] ?? ''));
            $location = $scheme . '://' . $primaryHost . $rawUriPath . ($qs !== '' ? '?' . $qs : '');

            return [
                'status' => 301,
                'headers' => [
                    'Location' => $location,
                    'Cache-Control' => 'public, max-age=3600',
                    'X-Content-Type-Options' => 'nosniff',
                    'X-PapiHost-Redirect' => 'canonical-alias',
                ],
                'sendBody' => false,
                'file_path' => '',
                'body' => null,
                'cache_uri' => $rawUriPath,
                'cached_path' => null,
            ];
        }

        // Domain Forms public runtime routes (/_forms/runtime.js, /_forms/token, /_forms/<id>.json, POST /_forms/<id>/submit)
        if (str_starts_with($rawUriPath, '/_forms/')) {
            $formsHandler = new FormRuntimeHandler($config);
            $formPlan = $formsHandler->prepareResponse(
                $domainConfig,
                $requestHost,
                $rawUriPath,
                $srv,
                $this->queryOverride ?? $_GET
            );
            return [
                'status' => $formPlan['status'],
                'headers' => $formPlan['headers'],
                'sendBody' => $formPlan['sendBody'],
                'file_path' => '',
                'body' => $formPlan['body'],
                'cache_uri' => $rawUriPath,
                'cached_path' => null,
            ];
        }

        $mode = strtolower(trim((string) ($domainConfig['mode'] ?? 'static')));

        if ($mode === 'single_html') {
            $handler = new SingleHtmlHandler($config, $cacheConfig);
            $plan = $handler->prepareResponse($domainConfig, $requestHost, $rawUriPath, $srv);
            return [
                'status' => $plan['status'],
                'headers' => $plan['headers'],
                'sendBody' => $plan['sendBody'],
                'file_path' => $plan['file_path'] ?? '',
                'body' => $plan['body'],
                'cache_uri' => '/index.html',
                'cached_path' => $plan['cached_path'],
            ];
        }

        if ($mode === 'proxy') {
            $managedHosts = array_keys($registry->all());
            $handler = new ReverseProxyHandler($config, $cacheConfig, $proxyTransport, $proxyDnsResolver);
            $plan = $handler->prepareResponse($domainConfig, $requestHost, $rawUriPath, $srv, $managedHosts);
            return [
                'status' => $plan['status'],
                'headers' => $plan['headers'],
                'sendBody' => $plan['sendBody'],
                'file_path' => '',
                'body' => $plan['body'],
                'cache_uri' => $rawUriPath,
                'cached_path' => $plan['cached_path'],
            ];
        }

        if ($mode === 'zip_site') {
            $handler = new ZipSiteHandler($config, $cacheConfig);
            $plan = $handler->prepareResponse($domainConfig, $requestHost, $rawUriPath, $srv);
            return [
                'status' => $plan['status'],
                'headers' => $plan['headers'],
                'sendBody' => $plan['sendBody'],
                'file_path' => $plan['file_path'] ?? '',
                'body' => $plan['body'],
                'cache_uri' => $plan['cache_uri'],
                'cached_path' => $plan['cached_path'],
                'zip_stream' => $plan['zip_stream'],
            ];
        }

        if ($method !== 'GET' && $method !== 'HEAD') {
            return null;
        }

        $file = $this->resolveFrontSiteFile($domainConfig, $rawUriPath);
        if ($file === null) {
            return null;
        }

        $cachedPath = null;
        $queryString = trim((string) ($srv['QUERY_STRING'] ?? ''));
        $shouldPopulatePublicCache = $cacheConfig->enabled
            && $cacheConfig->publicBypassEnabled
            && (($domainConfig['cache_public'] ?? true) === true)
            && $queryString === '';

        if ($shouldPopulatePublicCache) {
            $publicCache = new PublicPageCache($cacheConfig);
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
        $ttl = $cacheConfig->publicDefaultTtlSec;

        $baseHeaders = [
            'ETag' => $etag,
            'Last-Modified' => $lastModified,
            'Cache-Control' => 'public, max-age=' . $ttl,
            'X-Content-Type-Options' => 'nosniff',
            'X-PapiHost-Cache' => 'MISS',
        ];

        $ifNoneMatch = self::readServerHeader($srv, 'HTTP_IF_NONE_MATCH');
        $ifModifiedSince = self::readServerHeader($srv, 'HTTP_IF_MODIFIED_SINCE');

        $isNotModified = false;
        if ($ifNoneMatch !== null) {
            $isNotModified = HttpFileResponder::matchesIfNoneMatch($ifNoneMatch, $etag);
        } elseif ($ifModifiedSince !== null) {
            $isNotModified = HttpFileResponder::matchesIfModifiedSince($ifModifiedSince, $lastModifiedTs);
        }

        if ($isNotModified) {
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

    /**
     * Executes Stage-1 private workspace delivery and terminates execution.
     *
     * @param array<string, mixed> $server
     */
    private function handleWorkspaceFile(string $memberId, string $entryPath, array $server): never
    {
        $result = $this->prepareWorkspaceFileResponse($memberId, $entryPath, $server);

        if ($result['status'] === 403) {
            HttpFileResponder::respondForbidden();
        }

        if ($result['entry'] instanceof CacheEntry && $result['store'] instanceof CacheStore && $result['config'] instanceof CacheConfig) {
            if ($result['config']->enabled && $result['config']->probabilisticGcPercent > 0) {
                try {
                    (new CacheGarbageCollector($result['store'], $result['config']))->maybeRun();
                } catch (\Throwable) {
                    // Best-effort probabilistic fallback GC must never fail file delivery
                }
            }
            $responder = new HttpFileResponder($result['store'], $result['config']);
            $responder->respond($result['entry'], true);
        }

        $this->sendPlainTextError(
            $result['status'],
            $result['message'] ?? '500 Internal Server Error',
            $result['headers']
        );
    }

    /**
     * Attempts Stage-1 multi-domain static/front-site delivery. Exits if served,
     * otherwise returns cleanly to allow LandingPage / 404 fallback.
     *
     * @param array<string, mixed> $server
     */
    private function tryHandleFrontSite(string $rawUriPath, array $server): void
    {
        $plan = $this->prepareFrontSiteResponse($rawUriPath, $server);
        if ($plan === null) {
            return;
        }

        while (ob_get_level() > 0) {
            if (!@ob_end_clean()) {
                break;
            }
        }

        if ($plan['sendBody'] && ini_get('zlib.output_compression')) {
            @ini_set('zlib.output_compression', '0');
        }

        http_response_code($plan['status']);

        if ($plan['status'] === 304) {
            @header_remove('Content-Type');
            @header_remove('Content-Length');
        }

        foreach ($plan['headers'] as $name => $value) {
            header($name . ': ' . $value, true);
        }

        if ($plan['sendBody']) {
            if (isset($plan['body']) && is_string($plan['body'])) {
                echo $plan['body'];
                flush();
            } elseif (is_string($plan['file_path']) && $plan['file_path'] !== '') {
                $fp = @fopen($plan['file_path'], 'rb');
                if ($fp !== false) {
                    try {
                        while (!feof($fp)) {
                            if (connection_aborted() !== 0) {
                                break;
                            }
                            $chunk = fread($fp, self::STREAM_CHUNK_BYTES);
                            if ($chunk === false || $chunk === '') {
                                break;
                            }
                            echo $chunk;
                            flush();
                        }
                    } finally {
                        @fclose($fp);
                    }
                }
            } elseif (isset($plan['zip_stream']) && is_array($plan['zip_stream']) && class_exists(\ZipArchive::class)) {
                $this->streamZipEntry($plan['zip_stream']);
            }
        }

        exit;
    }

    /**
     * Streams a large uncached `zip_site` entry directly from `ZipArchive::RDONLY` in 64 KB chunks
     * bound to its validated central-directory index and enforcing its decompressed byte ceiling.
     *
     * @param array<string, mixed> $descriptor
     */
    private function streamZipEntry(array $descriptor): void
    {
        $zipPath = is_string($descriptor['zip_path'] ?? null) ? $descriptor['zip_path'] : '';
        $entryIndex = isset($descriptor['entry_index']) ? (int) $descriptor['entry_index'] : -1;
        $entryName = is_string($descriptor['entry_name'] ?? null) ? $descriptor['entry_name'] : '';
        $maxBytes = isset($descriptor['max_bytes']) ? max(1, (int) $descriptor['max_bytes']) : (20 * 1024 * 1024);

        if ($zipPath === '' || $entryIndex < 0 || $entryName === '' || is_link($zipPath) || !is_file($zipPath)) {
            return;
        }

        $realZipPath = realpath($zipPath);
        if ($realZipPath === false || !is_file($realZipPath)) {
            return;
        }

        $zip = new \ZipArchive();
        if ($zip->open($realZipPath, \ZipArchive::RDONLY) !== true) {
            return;
        }

        try {
            $stat = $zip->statIndex($entryIndex);
            if (!is_array($stat)) {
                return;
            }
            try {
                if (SafePath::normalizeZipEntry((string) ($stat['name'] ?? '')) !== $entryName) {
                    return;
                }
            } catch (CacheSecurityException) {
                return;
            }

            $opsys = 0;
            $attr = 0;
            if ($zip->getExternalAttributesIndex($entryIndex, $opsys, $attr)) {
                $posixMode = ($attr >> 16) & 0170000;
                if ($posixMode !== 0 && $posixMode !== 0100000) {
                    return;
                }
            }

            $stream = method_exists($zip, 'getStreamIndex')
                ? $zip->getStreamIndex($entryIndex)
                : $zip->getStream($entryName);
            if (!is_resource($stream)) {
                return;
            }

            $sentBytes = 0;
            try {
                while (!feof($stream)) {
                    if (connection_aborted() !== 0) {
                        break;
                    }
                    $remaining = $maxBytes - $sentBytes;
                    if ($remaining <= 0) {
                        break;
                    }
                    $readLen = min(self::STREAM_CHUNK_BYTES, $remaining);
                    $chunk = fread($stream, $readLen);
                    if ($chunk === false || $chunk === '') {
                        break;
                    }
                    $sentBytes += strlen($chunk);
                    echo $chunk;
                    flush();
                }
            } finally {
                @fclose($stream);
            }
        } finally {
            $zip->close();
        }
    }

    /**
     * Resolves the active sanitized host and compiled DomainRegistry entry (if any).
     *
     * @param array<string, mixed>|null $config
     * @param array<string, mixed> $server
     * @return array{0: ?string, 1: ?array<string, mixed>}
     */
    private function resolveActiveDomainContext(?array $config, array $server): array
    {
        $rawHost = trim((string) ($server['HTTP_HOST'] ?? ''));
        if ($rawHost === '') {
            return [null, null];
        }

        try {
            $host = SafePath::sanitizeHost($rawHost);
        } catch (CacheSecurityException) {
            return [null, null];
        }

        if ($config === null) {
            return [$host, null];
        }

        try {
            $registry = new DomainRegistry(CacheConfig::fromArray($config));
            return [$host, $registry->resolveHost($host)];
        } catch (\Throwable) {
            return [$host, null];
        }
    }

    /**
     * @return array<string, mixed>|null
     */
    private function loadRuntimeConfig(): ?array
    {
        if ($this->configOverride !== null) {
            return $this->configOverride;
        }

        if (!function_exists('PapiHost\\isConfigured') || !isConfigured()) {
            return null;
        }

        try {
            return loadConfig();
        } catch (\Throwable) {
            return null;
        }
    }

    /**
     * @param array<string, string> $headers
     */
    private function sendPlainTextError(int $status, string $message, array $headers = []): never
    {
        while (ob_get_level() > 0) {
            if (!@ob_end_clean()) {
                break;
            }
        }

        http_response_code($status);

        $defaults = [
            'Content-Type' => 'text/plain; charset=utf-8',
            'X-Content-Type-Options' => 'nosniff',
            'Cache-Control' => 'no-store, max-age=0',
        ];

        foreach (array_merge($defaults, $headers) as $name => $value) {
            header($name . ': ' . $value, true);
        }

        $method = strtoupper(trim((string) (($this->serverOverride ?? $_SERVER)['REQUEST_METHOD'] ?? 'GET')));
        if ($method !== 'HEAD') {
            echo $message . "\n";
        }

        exit;
    }

    /**
     * @param array<string, mixed> $server
     */
    private static function readServerHeader(array $server, string $key): ?string
    {
        if (!isset($server[$key]) || !is_string($server[$key])) {
            return null;
        }

        $trimmed = trim($server[$key]);
        if ($trimmed === '' || preg_match('/[\x00-\x1F\x7F]/', $trimmed) === 1) {
            return null;
        }

        return $trimmed;
    }
}

