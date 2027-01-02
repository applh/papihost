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
use PapiHost\Cache\SafePath;
use PapiHost\Cache\WorkspaceAccessInterface;
use PapiHost\Cache\ZipCacheExtractor;
use PapiHost\Core\AgentConfig;
use PapiHost\Core\HttpHeaders;
use PapiHost\Domains\ReverseProxyHandler;
use PapiHost\Domains\SingleHtmlHandler;
use PapiHost\Domains\StaticSiteHandler;
use PapiHost\Domains\ZipSiteHandler;
use PapiHost\Forms\FormBuilderPage;
use PapiHost\Forms\FormRuntimeHandler;
use PapiHost\Plugins\PluginManager;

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
    private const WORKSPACE_UPLOAD_ROUTE_REGEX = '#^/workspace/([^/]+)/upload$#';
    private const PLUGIN_ROUTE_REGEX = '#^/_plugins/([a-z0-9][a-z0-9_-]{1,63})(/.*)?$#';

    /** @var array<string, mixed>|null */
    private readonly ?array $configOverride;

    /** @var array<string, mixed>|null */
    private readonly ?array $serverOverride;

    /** @var array<string, mixed>|null */
    private readonly ?array $queryOverride;

    private readonly ?WorkspaceAccessInterface $workspaceAccessOverride;

    private ?Plugins\PluginRuntime $pluginRuntimeCache = null;
    private bool $pluginRuntimeResolved = false;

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
        if ($route['type'] === 'well_known_mcp') {
            $this->sendWellKnownMcpManifest($srv);
        }

        if ($isManagement && $route['type'] === 'heartbeat') {
            $this->handleHeartbeat($config, $srv);
        }

        if ($isManagement && $route['type'] === 'mcp') {
            (new McpServer())->handleHttpRequest();
        }

        if ($isManagement && $route['type'] === 'ci_ingest') {
            $this->handleCiIngest($srv);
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
            $seoRuntime = $this->resolvePluginRuntime($config);
            (new SeoControl($config))->sendRobotsTxt($domainCfg, $reqHost, $seoRuntime);
        }

        if ($route['type'] === 'sitemap') {
            [$reqHost, $domainCfg] = $this->resolveActiveDomainContext($config, $srv);
            $seoRuntime = $this->resolvePluginRuntime($config);
            (new SeoControl($config))->sendSitemapXml($domainCfg, $reqHost, $seoRuntime);
        }

        // 2. Stage-1 private workspace delivery & streaming binary upload:
        //    /workspace/{member_id}/files/{entry_path}, /workspace/{member_id}/upload, /vfs/upload
        if ($isManagement && $route['type'] === 'workspace_file') {
            $this->handleWorkspaceFile((string) $route['member_id'], (string) $route['entry_path'], $srv);
        }

        if ($isManagement && $route['type'] === 'vfs_upload') {
            $this->handleVfsUpload(
                isset($route['member_id']) && is_string($route['member_id']) ? $route['member_id'] : null,
                $srv
            );
        }

        // 2b. Standalone zero-dependency PHP Form Builder Webapp on management_hosts (/forms-builder)
        if ($isManagement && $route['type'] === 'forms_builder') {
            $formsCfg = is_array($config['forms'] ?? null) ? $config['forms'] : [];
            if (($formsCfg['builder_enabled'] ?? true) !== false) {
                (new FormBuilderPage($config ?? []))->render();
            }
        }

        // 2c. Plugin HTTP routes: /_plugins/<slug>/<subpath>
        if ($route['type'] === 'plugin_route' && $config !== null) {
            $this->tryHandlePluginRoute(
                (string) $route['slug'],
                (string) $route['subpath'],
                $config,
                $srv,
                $query
            );
        }

        // 3. Stage-1 multi-domain front-site handler (canonical 301, /_forms/*, single_html, proxy, zip_site, or static public_root)
        $this->tryHandleFrontSite($rawUriPath, $srv);

        // 4. Default LandingPage (management hosts) / 404 fallback
        if ($isManagement && ($path === '/' || $path === '/index.php')) {
            (new LandingPage())->render();
        }

        $this->recordNotFoundHit($config, $srv, $rawUriPath);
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
        return AgentConfig::isManagementHost($config, $server);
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

        if ($explicitRoute === 'well-known-mcp' || $path === '/.well-known/mcp.json') {
            return ['type' => 'well_known_mcp'];
        }

        if ($explicitRoute === 'heartbeat' || $path === '/_heartbeat') {
            return ['type' => 'heartbeat'];
        }

        if ($explicitRoute === 'mcp' || $path === '/mcp') {
            return ['type' => 'mcp'];
        }

        if ($explicitRoute === 'ci-ingest' || $path === '/ci/ingest' || $path === '/api/ci/ingest') {
            return ['type' => 'ci_ingest'];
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

        if ($explicitRoute === 'vfs-upload' || $path === '/vfs/upload') {
            return [
                'type' => 'vfs_upload',
                'member_id' => null,
            ];
        }

        if (preg_match(self::WORKSPACE_UPLOAD_ROUTE_REGEX, $path, $uploadMatches) === 1) {
            return [
                'type' => 'vfs_upload',
                'member_id' => rawurldecode($uploadMatches[1]),
            ];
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

        if (preg_match(self::PLUGIN_ROUTE_REGEX, $path, $pluginMatches) === 1) {
            return [
                'type' => 'plugin_route',
                'slug' => $pluginMatches[1],
                'subpath' => isset($pluginMatches[2]) && $pluginMatches[2] !== '' ? $pluginMatches[2] : '/',
            ];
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
        return StaticSiteHandler::resolveFile($domainConfig, $rawUriPath);
    }

    /**
     * Evaluates a dedicated non-MCP POST /ci/ingest request without exiting (testable in CLI).
     * Enforces fail-closed 503 auth, dual Content-Length + post-read 16 KB cap (413),
     * and redacted CI status ingestion.
     *
     * @param array<string, mixed>|null $server
     * @return array{status: int, headers: array<string, string>, payload: array<string, mixed>}
     */
    public function prepareCiIngestResponse(
        ?array $server = null,
        ?string $rawBodyOverride = null,
        ?string $bearerOverride = null
    ): array {
        $srv = $server ?? $this->serverOverride ?? $_SERVER;
        $method = strtoupper(trim((string) ($srv['REQUEST_METHOD'] ?? 'GET')));
        $jsonHeaders = [
            'Content-Type' => 'application/json; charset=utf-8',
            'Cache-Control' => 'no-store',
            'X-Content-Type-Options' => 'nosniff',
        ];

        if ($method !== 'POST') {
            return [
                'status' => 405,
                'headers' => array_merge($jsonHeaders, ['Allow' => 'POST']),
                'payload' => ['ok' => false, 'error' => 'Method Not Allowed. Use POST /ci/ingest.'],
            ];
        }

        $config = $this->loadRuntimeConfig();
        if ($config === null) {
            return [
                'status' => 503,
                'headers' => $jsonHeaders,
                'payload' => ['ok' => false, 'error' => 'PapiHost configuration is not initialized.'],
            ];
        }

        // Pre-read Content-Length cap (413)
        $rawContentLength = $srv['CONTENT_LENGTH'] ?? $srv['HTTP_CONTENT_LENGTH'] ?? null;
        if ($rawContentLength !== null && is_numeric($rawContentLength)) {
            $declaredBytes = (int) $rawContentLength;
            if ($declaredBytes > CiStatusManager::MAX_INGEST_BODY_BYTES) {
                return [
                    'status' => 413,
                    'headers' => $jsonHeaders,
                    'payload' => [
                        'ok' => false,
                        'error' => sprintf('Payload Too Large: max body size is %d bytes.', CiStatusManager::MAX_INGEST_BODY_BYTES),
                    ],
                ];
            }
        }

        $security = new Security($config);
        $auth = $security->authenticateCiIngestRequest($bearerOverride);
        if (!$auth['ok']) {
            return [
                'status' => (int) ($auth['status'] ?? 401),
                'headers' => $jsonHeaders,
                'payload' => ['ok' => false, 'error' => (string) ($auth['error'] ?? 'Unauthorized.')],
            ];
        }

        $maxCap = CiStatusManager::MAX_INGEST_BODY_BYTES;
        if ($rawBodyOverride !== null) {
            $rawBody = $rawBodyOverride;
        } else {
            $stream = file_get_contents('php://input', false, null, 0, $maxCap + 1);
            $rawBody = is_string($stream) ? $stream : '';
        }

        // Post-read byte cap (defends against chunked/omitted Content-Length)
        if (strlen($rawBody) > $maxCap) {
            return [
                'status' => 413,
                'headers' => $jsonHeaders,
                'payload' => [
                    'ok' => false,
                    'error' => sprintf('Payload Too Large: max body size is %d bytes.', $maxCap),
                ],
            ];
        }

        $decoded = json_decode($rawBody, true);
        if (!is_array($decoded)) {
            return [
                'status' => 400,
                'headers' => $jsonHeaders,
                'payload' => ['ok' => false, 'error' => 'Invalid JSON request body.'],
            ];
        }

        try {
            $hub = new AgentHubManager($security, $config, new MariaDbManager($security, $config));
            $ci = new CiStatusManager($hub, $config);
            $result = $ci->ingest($decoded, $auth);
            return [
                'status' => 201,
                'headers' => $jsonHeaders,
                'payload' => $result,
            ];
        } catch (\InvalidArgumentException $e) {
            return [
                'status' => 400,
                'headers' => $jsonHeaders,
                'payload' => ['ok' => false, 'error' => $e->getMessage()],
            ];
        } catch (\Throwable $e) {
            return [
                'status' => 500,
                'headers' => $jsonHeaders,
                'payload' => ['ok' => false, 'error' => 'Failed to ingest CI status: ' . $e->getMessage()],
            ];
        }
    }

    /**
     * @param array<string, mixed>|null $server
     */
    private function handleCiIngest(?array $server = null): never
    {
        $res = $this->prepareCiIngestResponse($server);
        http_response_code($res['status']);
        foreach ($res['headers'] as $name => $value) {
            header($name . ': ' . $value);
        }
        echo json_encode($res['payload'], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        exit;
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
                'headers' => HttpHeaders::plainTextErrorHeaders(['Allow' => 'GET, HEAD']),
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
                'headers' => HttpHeaders::plainTextErrorHeaders(),
                'message' => '503 Service Unavailable',
                'entry' => null,
                'store' => null,
                'config' => null,
            ];
        }

        $query = $this->queryOverride ?? $_GET;
        $resolvedDisposition = null;
        $authorized = false;

        if (isset($query['share_id']) && trim((string) $query['share_id']) !== '') {
            $shareMgr = new WorkspaceShareManager(new Security($config), $config);
            $shareCheck = $shareMgr->verifyAndConsumeLinkShare($memberId, $entryPath, $query, $method === 'GET');
            if ($shareCheck['ok'] === true) {
                $authorized = true;
                $resolvedDisposition = (string) ($shareCheck['disposition'] ?? 'attachment');
            } else {
                return [
                    'status' => 403,
                    'headers' => HttpFileResponder::buildForbiddenHeaders(),
                    'message' => '403 Forbidden',
                    'entry' => null,
                    'store' => null,
                    'config' => null,
                    'disposition' => null,
                ];
            }
        } else {
            $presignedCheck = $this->verifyPresignedWorkspaceDownload($config, $memberId, $entryPath, $query);
            if ($presignedCheck['ok'] === true) {
                $authorized = true;
                $resolvedDisposition = $presignedCheck['disposition'];
            }
        }

        if (!$authorized) {
            $access = $this->workspaceAccessOverride ?? new MemberWorkspaceAccess($config, $srv);
            if (!$access->authorize($memberId, $entryPath)) {
                return [
                    'status' => 403,
                    'headers' => HttpFileResponder::buildForbiddenHeaders(),
                    'message' => '403 Forbidden',
                    'entry' => null,
                    'store' => null,
                    'config' => null,
                    'disposition' => null,
                ];
            }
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
                'headers' => HttpHeaders::plainTextErrorHeaders(['Vary' => 'Cookie, Authorization']),
                'message' => '404 Not Found',
                'entry' => null,
                'store' => $store,
                'config' => $cacheConfig,
                'disposition' => $resolvedDisposition,
            ];
        } catch (CacheSecurityException) {
            return [
                'status' => 400,
                'headers' => HttpHeaders::plainTextErrorHeaders(['Vary' => 'Cookie, Authorization']),
                'message' => '400 Bad Request',
                'entry' => null,
                'store' => $store,
                'config' => $cacheConfig,
                'disposition' => $resolvedDisposition,
            ];
        } catch (CacheException) {
            return [
                'status' => 500,
                'headers' => HttpHeaders::plainTextErrorHeaders(),
                'message' => '500 Internal Server Error',
                'entry' => null,
                'store' => $store,
                'config' => $cacheConfig,
                'disposition' => $resolvedDisposition,
            ];
        }

        return [
            'status' => 200,
            'headers' => [],
            'message' => null,
            'entry' => $entry,
            'store' => $store,
            'config' => $cacheConfig,
            'disposition' => $resolvedDisposition,
        ];
    }

    /**
     * Emits the unauthenticated /.well-known/mcp.json discovery manifest (MCP v1.4).
     *
     * @param array<string, mixed> $srv
     */
    private function sendWellKnownMcpManifest(array $srv): never
    {
        $scheme = (!empty($srv['HTTPS']) && strtolower((string) $srv['HTTPS']) !== 'off') ? 'https' : 'http';
        if (!empty($srv['HTTP_X_FORWARDED_PROTO'])) {
            $proto = strtolower(trim(explode(',', (string) $srv['HTTP_X_FORWARDED_PROTO'])[0]));
            if ($proto === 'https' || $proto === 'http') {
                $scheme = $proto;
            }
        }
        $host = trim((string) ($srv['HTTP_HOST'] ?? 'localhost'));
        $baseUrl = $scheme . '://' . $host;
        $manifest = McpProtocol::buildWellKnownManifest($baseUrl);

        http_response_code(200);
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: public, max-age=300');
        echo json_encode($manifest, JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
        exit;
    }

    /**
     * Hardened public GET/HEAD /_heartbeat wake-up endpoint for shared PHP hosting.
     *
     * Always emits a constant `200 OK {"ok":true}` with `Cache-Control: no-store`
     * (leaking zero internal state or task errors), flushes the response before
     * executing work when FastCGI/LiteSpeed allows it, and relies on HeartbeatManager's
     * file-mtime cooldown + non-blocking flock() to neutralize floods and double-runs.
     *
     * @param array<string, mixed>|null $config
     * @param array<string, mixed> $srv
     */
    private function handleHeartbeat(?array $config, array $srv): never
    {
        header('X-Content-Type-Options: nosniff');
        header('X-Frame-Options: DENY');
        header('Referrer-Policy: no-referrer');
        header('X-Robots-Tag: noindex, nofollow');
        header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');

        $method = strtoupper(trim((string) ($srv['REQUEST_METHOD'] ?? 'GET')));
        if ($method !== 'GET' && $method !== 'HEAD') {
            header('Allow: GET, HEAD');
            http_response_code(405);
            header('Content-Type: application/json; charset=utf-8');
            echo '{"ok":false}';
            exit;
        }

        if ($config === null) {
            http_response_code(503);
            header('Content-Type: application/json; charset=utf-8');
            if ($method !== 'HEAD') {
                echo '{"ok":false}';
            }
            exit;
        }

        $heartbeatCfg = is_array($config['heartbeat'] ?? null) ? $config['heartbeat'] : [];
        if (($heartbeatCfg['enabled'] ?? true) === false) {
            $this->sendPlainTextError(404, '404 Not Found');
        }

        $isHead = ($method === 'HEAD');
        $body = '{"ok":true}';
        $flushed = false;

        $flushResponse = static function () use ($isHead, $body, &$flushed): void {
            if ($flushed) {
                return;
            }
            $flushed = true;

            http_response_code(200);
            header('Content-Type: application/json; charset=utf-8');
            header('Content-Length: ' . strlen($body));
            header('Connection: close');

            if (!$isHead) {
                echo $body;
            }

            while (ob_get_level() > 0) {
                @ob_end_flush();
            }
            @flush();

            if (function_exists('fastcgi_finish_request')) {
                @fastcgi_finish_request();
            } elseif (function_exists('litespeed_finish_request')) {
                @litespeed_finish_request();
            }
        };

        @ignore_user_abort(true);

        try {
            $security = new Security($config);
            $heartbeat = new HeartbeatManager($security, $config);
            $heartbeat->trigger($flushResponse, 'public_heartbeat');
        } catch (\Throwable) {
            // Never expose internal exception details on the public wake-up route
        }

        $flushResponse();
        exit;
    }

    /**
     * Verifies a short-lived HMAC-SHA256 presigned workspace VFS download query
     * (`?exp=...&sig=...` or `?exp=...&disp=inline&sig=...`).
     *
     * @param array<string, mixed> $config
     * @param array<string, mixed> $query
     * @return array{ok: bool, disposition: ?string}
     */
    private function verifyPresignedWorkspaceDownload(
        array $config,
        string $memberId,
        string $entryPath,
        array $query
    ): array {
        $exp = isset($query['exp']) ? trim((string) $query['exp']) : '';
        $sig = isset($query['sig']) ? strtolower(trim((string) $query['sig'])) : '';
        $rawDisp = isset($query['disp']) ? strtolower(trim((string) $query['disp'])) : '';
        if ($exp === '' || $sig === '' || !ctype_digit($exp)) {
            return ['ok' => false, 'disposition' => null];
        }
        if ($rawDisp !== '' && $rawDisp !== 'attachment' && $rawDisp !== 'inline') {
            return ['ok' => false, 'disposition' => null];
        }
        $expTs = (int) $exp;
        if ($expTs < time() || $expTs > time() + 86400 * 8) {
            return ['ok' => false, 'disposition' => null];
        }
        $secret = (string) ($config['hmac_secret'] ?? '');
        if ($secret === '' || str_starts_with($secret, 'REPLACE_WITH_')) {
            return ['ok' => false, 'disposition' => null];
        }
        $normalizedMember = strtolower(trim($memberId));
        $normalizedPath = ltrim(str_replace('\\', '/', trim($entryPath)), '/');
        $canonical = $rawDisp === 'inline'
            ? "vfs-download\n{$normalizedMember}\n{$normalizedPath}\n{$expTs}\ninline"
            : "vfs-download\n{$normalizedMember}\n{$normalizedPath}\n{$expTs}";
        $expected = hash_hmac('sha256', $canonical, $secret);
        if (!hash_equals($expected, $sig)) {
            return ['ok' => false, 'disposition' => null];
        }

        return [
            'ok' => true,
            'disposition' => $rawDisp === 'inline' ? 'inline' : 'attachment',
        ];
    }

    /**
     * Evaluates an authenticated streaming binary VFS upload (`POST`/`PUT /vfs/upload` or
     * `/workspace/{member_id}/upload`) without emitting HTTP headers or exiting.
     *
     * @param array<string, mixed>|null $server
     * @param array<string, mixed>|null $query
     * @param resource|null $inputStream Optional stream override for deterministic CLI tests.
     * @return array{status: int, headers: array<string, string>, body: array<string, mixed>}
     */
    public function prepareVfsUploadResponse(
        ?string $routeMemberId = null,
        ?array $server = null,
        ?array $query = null,
        mixed $inputStream = null
    ): array {
        $srv = $server ?? $this->serverOverride ?? $_SERVER;
        $qry = $query ?? $this->queryOverride ?? $_GET;
        $method = strtoupper(trim((string) ($srv['REQUEST_METHOD'] ?? 'POST')));

        if ($method !== 'POST' && $method !== 'PUT') {
            return [
                'status' => 405,
                'headers' => ['Allow' => 'POST, PUT'],
                'body' => [
                    'ok' => false,
                    'code' => 'METHOD_NOT_ALLOWED',
                    'error' => 'Only POST and PUT are supported for streaming VFS uploads.',
                ],
            ];
        }

        $config = $this->loadRuntimeConfig();
        if ($config === null) {
            return [
                'status' => 503,
                'headers' => [],
                'body' => [
                    'ok' => false,
                    'code' => 'SERVICE_UNAVAILABLE',
                    'error' => 'Agent configuration is unavailable.',
                ],
            ];
        }

        $security = new Security($config);
        if ($security->isReadOnly()) {
            return [
                'status' => 403,
                'headers' => [],
                'body' => [
                    'ok' => false,
                    'code' => 'HOST_READ_ONLY',
                    'error' => 'Host is in read_only mode. Workspace uploads are disabled.',
                ],
            ];
        }

        $requestedMember = trim((string) (
            $routeMemberId
            ?? $qry['workspace']
            ?? $qry['member_id']
            ?? $srv['HTTP_X_VFS_WORKSPACE']
            ?? $srv['HTTP_X_WORKSPACE_ID']
            ?? ''
        ));
        $virtualPath = trim((string) (
            $qry['path']
            ?? $srv['HTTP_X_VFS_PATH']
            ?? ''
        ));
        $expectedSha256 = trim((string) (
            $qry['expected_sha256']
            ?? $qry['sha256']
            ?? $srv['HTTP_X_VFS_SHA256']
            ?? ''
        ));
        $rawTags = $qry['tags'] ?? $srv['HTTP_X_VFS_TAGS'] ?? '';
        $rawOverwrite = $qry['overwrite'] ?? $srv['HTTP_X_VFS_OVERWRITE'] ?? null;
        $overwrite = true;
        if ($rawOverwrite !== null && $rawOverwrite !== '') {
            $lowerOw = strtolower(trim((string) $rawOverwrite));
            $overwrite = !in_array($lowerOw, ['0', 'false', 'no'], true);
        }
        $rawTtl = $qry['ttl_seconds'] ?? $srv['HTTP_X_VFS_TTL'] ?? null;
        $rawMaxBytes = $qry['max_bytes'] ?? null;
        $contentType = trim((string) ($srv['CONTENT_TYPE'] ?? $srv['HTTP_CONTENT_TYPE'] ?? ''));
        $contentLengthRaw = $srv['CONTENT_LENGTH'] ?? $srv['HTTP_CONTENT_LENGTH'] ?? null;
        $contentLength = is_numeric($contentLengthRaw) ? (int) $contentLengthRaw : null;

        $actor = 'vfs-upload';
        $memberId = $requestedMember;
        $signedMaxBytes = null;

        $hasPresignParams = isset($qry['exp'], $qry['sig'])
            && trim((string) $qry['exp']) !== ''
            && trim((string) $qry['sig']) !== '';

        if ($hasPresignParams) {
            $presigned = $this->verifyPresignedWorkspaceUpload($config, $requestedMember, $virtualPath, $qry);
            if ($presigned === null) {
                $security->writeAuditLog('vfs.upload', 'denied', ['reason' => 'invalid_presign']);
                return [
                    'status' => 403,
                    'headers' => [],
                    'body' => [
                        'ok' => false,
                        'code' => 'FORBIDDEN',
                        'error' => 'Invalid or expired presigned VFS upload signature.',
                    ],
                ];
            }
            $memberId = $presigned['member_id'];
            $virtualPath = $presigned['path'];
            $signedMaxBytes = $presigned['max_bytes'];
            $expectedSha256 = $presigned['expected_sha256'];
            $overwrite = $presigned['overwrite'];
            $actor = 'presigned-upload:' . $memberId;
        } else {
            $auth = $security->authenticateMcpRequest();
            if (!$auth['ok']) {
                $status = (int) ($auth['status'] ?? 401);
                $code = $status === 429 ? 'RATE_LIMITED' : ($status === 403 ? 'FORBIDDEN' : 'UNAUTHORIZED');
                $security->writeAuditLog('vfs.upload', 'denied', ['status' => $status, 'reason' => $code]);
                return [
                    'status' => $status,
                    'headers' => [],
                    'body' => [
                        'ok' => false,
                        'code' => $code,
                        'error' => (string) ($auth['error'] ?? 'Authentication required.'),
                    ],
                ];
            }

            $actor = (string) ($auth['actor'] ?? 'mcp');
            $policy = is_array($auth['policy'] ?? null) ? $auth['policy'] : null;
            if ($policy !== null && ($policy['read_only'] ?? false) === true) {
                $security->writeAuditLog('vfs.upload', 'denied', ['actor' => $actor, 'reason' => 'read_only_token']);
                return [
                    'status' => 403,
                    'headers' => [],
                    'body' => [
                        'ok' => false,
                        'code' => 'READ_ONLY_TOKEN',
                        'error' => 'Access denied: read-only token cannot perform streaming VFS uploads.',
                    ],
                ];
            }

            $tier = (string) ($auth['tier'] ?? 'member');
            if ($tier === 'member') {
                $tokenMemberId = strtolower(trim((string) ($auth['scope']['member_id'] ?? '')));
                if ($tokenMemberId === '') {
                    return [
                        'status' => 403,
                        'headers' => [],
                        'body' => [
                            'ok' => false,
                            'code' => 'FORBIDDEN',
                            'error' => 'Member token is not bound to a valid workspace.',
                        ],
                    ];
                }
                if ($memberId !== '' && strtolower($memberId) !== $tokenMemberId) {
                    $security->writeAuditLog('vfs.upload', 'denied', ['actor' => $actor, 'reason' => 'cross_member_upload']);
                    return [
                        'status' => 403,
                        'headers' => [],
                        'body' => [
                            'ok' => false,
                            'code' => 'FORBIDDEN',
                            'error' => 'Member token cannot upload to another member workspace.',
                        ],
                    ];
                }
                $memberId = $tokenMemberId;
            } elseif ($memberId === '') {
                return [
                    'status' => 400,
                    'headers' => [],
                    'body' => [
                        'ok' => false,
                        'code' => 'VALIDATION_ERROR',
                        'error' => 'Target workspace / member_id is required (pass ?workspace=<id>, /workspace/<id>/upload, or X-Vfs-Workspace header).',
                    ],
                ];
            }

            if ($virtualPath === '') {
                return [
                    'status' => 400,
                    'headers' => [],
                    'body' => [
                        'ok' => false,
                        'code' => 'VALIDATION_ERROR',
                        'error' => 'Target VFS path is required (pass ?path=... or X-Vfs-Path header).',
                    ],
                ];
            }

            try {
                McpProtocol::enforceTokenPolicy(
                    $policy,
                    'papihost_workspace_vfs_write',
                    ['path' => $virtualPath],
                    true
                );
            } catch (McpException $e) {
                $security->writeAuditLog('vfs.upload', 'denied', ['actor' => $actor, 'reason' => $e->getErrorCode()]);
                return [
                    'status' => $e->getHttpStatus(),
                    'headers' => [],
                    'body' => [
                        'ok' => false,
                        'code' => $e->getErrorCode(),
                        'error' => $e->getMessage(),
                        'details' => $e->getDetails(),
                    ],
                ];
            }
        }

        if ($virtualPath === '') {
            return [
                'status' => 400,
                'headers' => [],
                'body' => [
                    'ok' => false,
                    'code' => 'VALIDATION_ERROR',
                    'error' => 'Target VFS path is required.',
                ],
            ];
        }

        $openedLocalStream = false;
        $stream = $inputStream;
        if (!is_resource($stream)) {
            $stream = @fopen('php://input', 'rb');
            if ($stream === false) {
                return [
                    'status' => 500,
                    'headers' => [],
                    'body' => [
                        'ok' => false,
                        'code' => 'INTERNAL_ERROR',
                        'error' => 'Unable to open HTTP request body stream.',
                    ],
                ];
            }
            $openedLocalStream = true;
        }

        try {
            $members = new MemberManager($security, $config);
            $member = $members->assertActiveMember($memberId);
            $cacheStore = new CacheStore(CacheConfig::fromArray($config));
            $workspaces = new WorkspaceManager($security, $config, $cacheStore);

            $uploadOpts = [
                'content_type' => $contentType !== '' ? $contentType : null,
                'content_length' => $contentLength,
                'expected_sha256' => $expectedSha256,
                'tags' => $rawTags,
                'overwrite' => $overwrite,
            ];
            if ($rawTtl !== null && $rawTtl !== '' && is_numeric($rawTtl)) {
                $uploadOpts['ttl_seconds'] = (int) $rawTtl;
            }
            if ($signedMaxBytes !== null) {
                $uploadOpts['max_bytes'] = $signedMaxBytes;
            } elseif ($rawMaxBytes !== null && $rawMaxBytes !== '' && is_numeric($rawMaxBytes)) {
                $uploadOpts['max_bytes'] = (int) $rawMaxBytes;
            }

            $data = $workspaces->streamUploadVfsFile(
                (string) $member['id'],
                $virtualPath,
                $stream,
                (int) $member['quota_bytes'],
                $uploadOpts
            );

            $security->writeAuditLog('vfs.upload', 'ok', [
                'actor' => $actor,
                'member_id' => $data['member_id'],
                'path' => $data['path'],
                'size' => $data['size'],
                'sha256' => $data['sha256'],
                'mime_type' => $data['mime_type'],
            ]);

            return [
                'status' => !empty($data['replaced']) ? 200 : 201,
                'headers' => [],
                'body' => [
                    'ok' => true,
                    'data' => $data,
                ],
            ];
        } catch (McpException $e) {
            $security->writeAuditLog('vfs.upload', 'rejected', [
                'actor' => $actor,
                'code' => $e->getErrorCode(),
                'status' => $e->getHttpStatus(),
                'message' => $e->getMessage(),
            ]);
            return [
                'status' => $e->getHttpStatus(),
                'headers' => [],
                'body' => [
                    'ok' => false,
                    'code' => $e->getErrorCode(),
                    'error' => $e->getMessage(),
                    'details' => $e->getDetails(),
                ],
            ];
        } catch (\InvalidArgumentException $e) {
            $security->writeAuditLog('vfs.upload', 'bad_request', ['actor' => $actor, 'message' => $e->getMessage()]);
            return [
                'status' => 400,
                'headers' => [],
                'body' => [
                    'ok' => false,
                    'code' => 'VALIDATION_ERROR',
                    'error' => $e->getMessage(),
                ],
            ];
        } catch (\Throwable $e) {
            $security->writeAuditLog('vfs.upload', 'error', ['actor' => $actor, 'message' => $e->getMessage()]);
            return [
                'status' => 500,
                'headers' => [],
                'body' => [
                    'ok' => false,
                    'code' => 'INTERNAL_ERROR',
                    'error' => $e->getMessage(),
                ],
            ];
        } finally {
            if ($openedLocalStream && is_resource($stream)) {
                @fclose($stream);
            }
        }
    }

    /**
     * Emits the JSON response for streaming binary VFS uploads.
     *
     * @param array<string, mixed> $srv
     */
    private function handleVfsUpload(?string $routeMemberId, array $srv): never
    {
        $res = $this->prepareVfsUploadResponse($routeMemberId, $srv, $this->queryOverride ?? $_GET, null);
        http_response_code($res['status']);
        header('Content-Type: application/json; charset=utf-8');
        header('X-Content-Type-Options: nosniff');
        header('X-Frame-Options: DENY');
        header('Referrer-Policy: no-referrer');
        header('Cache-Control: no-store, max-age=0');
        foreach ($res['headers'] as $name => $value) {
            header($name . ': ' . $value);
        }
        echo json_encode($res['body'], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        exit;
    }

    /**
     * Verifies a short-lived HMAC-SHA256 presigned workspace VFS upload query
     * (`?path=...&exp=...&max_bytes=...&overwrite=...[&sha256=...]&sig=...`).
     *
     * @param array<string, mixed> $config
     * @param array<string, mixed> $query
     * @return array{member_id: string, path: string, max_bytes: int, expected_sha256: string, overwrite: bool}|null
     */
    private function verifyPresignedWorkspaceUpload(
        array $config,
        string $memberId,
        string $virtualPath,
        array $query
    ): ?array {
        $exp = isset($query['exp']) ? trim((string) $query['exp']) : '';
        $sig = isset($query['sig']) ? strtolower(trim((string) $query['sig'])) : '';
        $maxBytesRaw = isset($query['max_bytes']) ? trim((string) $query['max_bytes']) : '';
        $overwriteFlag = isset($query['overwrite']) ? trim((string) $query['overwrite']) : '1';
        $expectedSha256 = isset($query['sha256']) ? strtolower(trim((string) $query['sha256'])) : '';

        if ($exp === '' || $sig === '' || !ctype_digit($exp) || !ctype_digit($maxBytesRaw)) {
            return null;
        }
        if ($overwriteFlag !== '0' && $overwriteFlag !== '1') {
            return null;
        }
        $expTs = (int) $exp;
        if ($expTs < time() || $expTs > time() + 86400 * 2) {
            return null;
        }
        $maxBytes = (int) $maxBytesRaw;
        if ($maxBytes < 1) {
            return null;
        }
        $secret = (string) ($config['hmac_secret'] ?? '');
        if ($secret === '' || str_starts_with($secret, 'REPLACE_WITH_')) {
            return null;
        }

        $normalizedMember = strtolower(trim($memberId));
        $normalizedPath = ltrim(str_replace('\\', '/', trim($virtualPath)), '/');
        if ($normalizedMember === '' || $normalizedPath === '') {
            return null;
        }

        $canonical = "vfs-upload\n{$normalizedMember}\n{$normalizedPath}\n{$expTs}\n{$maxBytes}\n{$expectedSha256}\n{$overwriteFlag}";
        $expected = hash_hmac('sha256', $canonical, $secret);
        if (!hash_equals($expected, $sig)) {
            return null;
        }

        return [
            'member_id' => $normalizedMember,
            'path' => $normalizedPath,
            'max_bytes' => $maxBytes,
            'expected_sha256' => $expectedSha256,
            'overwrite' => $overwriteFlag === '1',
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
            $scheme = HttpHeaders::isHttps($srv) ? 'https' : 'http';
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
            $formsPluginRuntime = $this->resolvePluginRuntime($config);
            $formsHandler = new FormRuntimeHandler($config, null, null, null, null, $formsPluginRuntime);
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

        $pluginRuntime = $this->resolvePluginRuntime($config);
        $pluginRequestCtx = [
            'host' => $requestHost,
            'path' => $rawUriPath,
            'method' => strtoupper(trim((string) ($srv['REQUEST_METHOD'] ?? 'GET'))),
            'query' => $this->queryOverride ?? $_GET,
            'domain' => $domainConfig,
        ];

        if ($pluginRuntime !== null) {
            try {
                $shortCircuit = $pluginRuntime->runFrontSiteBeforeRender($pluginRequestCtx);
                if ($shortCircuit !== null) {
                    $scHeaders = $pluginRuntime->filterResponseHeaders($shortCircuit['headers'], $pluginRequestCtx);
                    $pluginRuntime->runFrontSiteAfterRender(array_merge($pluginRequestCtx, [
                        'status' => $shortCircuit['status'],
                        'headers' => $scHeaders,
                        'short_circuit' => true,
                    ]));
                    return [
                        'status' => $shortCircuit['status'],
                        'headers' => $scHeaders,
                        'sendBody' => $pluginRequestCtx['method'] !== 'HEAD' && $shortCircuit['body'] !== '',
                        'file_path' => '',
                        'body' => $shortCircuit['body'],
                        'cache_uri' => $rawUriPath,
                        'cached_path' => null,
                    ];
                }
            } catch (\Throwable) {
                $pluginRuntime = null;
            }
        }

        $mode = strtolower(trim((string) ($domainConfig['mode'] ?? 'static')));

        if ($mode === 'single_html') {
            $handler = new SingleHtmlHandler($config, $cacheConfig);
            $plan = $handler->prepareResponse($domainConfig, $requestHost, $rawUriPath, $srv);
            $prepared = [
                'status' => $plan['status'],
                'headers' => $plan['headers'],
                'sendBody' => $plan['sendBody'],
                'file_path' => $plan['file_path'] ?? '',
                'body' => $plan['body'],
                'cache_uri' => '/index.html',
                'cached_path' => $plan['cached_path'],
            ];
            return $this->applyFrontSitePluginFilters($prepared, $pluginRuntime, $pluginRequestCtx);
        }

        if ($mode === 'proxy') {
            $managedHosts = array_keys($registry->all());
            $handler = new ReverseProxyHandler($config, $cacheConfig, $proxyTransport, $proxyDnsResolver);
            $plan = $handler->prepareResponse($domainConfig, $requestHost, $rawUriPath, $srv, $managedHosts);
            $prepared = [
                'status' => $plan['status'],
                'headers' => $plan['headers'],
                'sendBody' => $plan['sendBody'],
                'file_path' => '',
                'body' => $plan['body'],
                'cache_uri' => $rawUriPath,
                'cached_path' => $plan['cached_path'],
            ];
            return $this->applyFrontSitePluginFilters($prepared, $pluginRuntime, $pluginRequestCtx);
        }

        if ($mode === 'zip_site') {
            $handler = new ZipSiteHandler($config, $cacheConfig);
            $plan = $handler->prepareResponse($domainConfig, $requestHost, $rawUriPath, $srv);
            if ($plan['status'] === 404 && $pluginRuntime !== null) {
                $notFoundOverride = $pluginRuntime->runFrontSiteNotFound($pluginRequestCtx);
                if ($notFoundOverride !== null) {
                    $plan['status'] = $notFoundOverride['status'];
                    $plan['headers'] = $notFoundOverride['headers'];
                    $plan['body'] = $notFoundOverride['body'];
                    $plan['sendBody'] = $pluginRequestCtx['method'] !== 'HEAD' && $notFoundOverride['body'] !== '';
                    $plan['file_path'] = '';
                    $plan['zip_stream'] = null;
                }
            }
            $prepared = [
                'status' => $plan['status'],
                'headers' => $plan['headers'],
                'sendBody' => $plan['sendBody'],
                'file_path' => $plan['file_path'] ?? '',
                'body' => $plan['body'],
                'cache_uri' => $plan['cache_uri'],
                'cached_path' => $plan['cached_path'],
                'zip_stream' => $plan['zip_stream'],
            ];
            return $this->applyFrontSitePluginFilters($prepared, $pluginRuntime, $pluginRequestCtx);
        }

        if ($mode === 'plugin_site') {
            return $this->preparePluginSiteResponse($domainConfig, $requestHost, $primaryHost, $rawUriPath, $srv, $config, $cacheConfig, $pluginRuntime, $pluginRequestCtx);
        }

        $staticHandler = new StaticSiteHandler($config, $cacheConfig);
        $prepared = $staticHandler->prepareResponse($domainConfig, $requestHost, $rawUriPath, $srv);
        if ($prepared === null) {
            if ($pluginRuntime !== null) {
                $notFoundOverride = $pluginRuntime->runFrontSiteNotFound($pluginRequestCtx);
                if ($notFoundOverride !== null) {
                    $nfPlan = [
                        'status' => $notFoundOverride['status'],
                        'headers' => $notFoundOverride['headers'],
                        'sendBody' => $pluginRequestCtx['method'] !== 'HEAD' && $notFoundOverride['body'] !== '',
                        'file_path' => '',
                        'body' => $notFoundOverride['body'],
                        'cache_uri' => $rawUriPath,
                        'cached_path' => null,
                    ];
                    return $this->applyFrontSitePluginFilters($nfPlan, $pluginRuntime, $pluginRequestCtx);
                }
            }
            return null;
        }
        return $this->applyFrontSitePluginFilters($prepared, $pluginRuntime, $pluginRequestCtx);
    }

    /**
     * Evaluates a `plugin_site` domain request:
     *  1. Enforces safe_mode / circuit-breaker degradation (`503` or opt-in static-only fallback).
     *  2. Dispatches clean domain-mounted API routes (`plugin_mount_prefix`, default `/api/*`) to the
     *     pinned plugin version with per-domain isolated storage and `Cache-Control: no-store`.
     *  3. Serves static files lazily from the pinned plugin version's 1-inode `site.zip` via `ZipSiteHandler`
     *     (respecting `plugin_cache_html` so dynamic HTML never warms Tier-1 Apache bypass unintentionally).
     *  4. Dispatches opt-in `plugin_dynamic_fallback` on static 404 misses.
     *
     * @param array<string, mixed> $domainConfig
     * @param array<string, mixed> $srv
     * @param array<string, mixed> $config
     * @param array<string, mixed> $pluginRequestCtx
     * @return array<string, mixed>
     */
    private function preparePluginSiteResponse(
        array $domainConfig,
        string $requestHost,
        string $primaryHost,
        string $rawUriPath,
        array $srv,
        array $config,
        CacheConfig $cacheConfig,
        ?Plugins\PluginRuntime $pluginRuntime,
        array $pluginRequestCtx
    ): array {
        $slug = strtolower(trim((string) ($domainConfig['plugin_slug'] ?? '')));
        $pinnedVersion = is_string($domainConfig['plugin_version'] ?? null) ? trim((string) $domainConfig['plugin_version']) : null;
        $mountPrefix = trim((string) ($domainConfig['plugin_mount_prefix'] ?? '/api'));
        $dynamicFallback = ($domainConfig['plugin_dynamic_fallback'] ?? false) === true;
        $isolatedStorage = strtolower(trim((string) ($domainConfig['plugin_isolated_storage'] ?? 'per_domain'))) !== 'shared';
        $safeModeStaticFallback = ($domainConfig['plugin_safe_mode_static_fallback'] ?? false) === true;
        $method = (string) ($pluginRequestCtx['method'] ?? 'GET');

        $isApiRoute = $mountPrefix !== ''
            && ($rawUriPath === $mountPrefix || str_starts_with($rawUriPath, $mountPrefix . '/'));

        $isHealthy = $pluginRuntime !== null
            && $slug !== ''
            && $pluginRuntime->isPluginHealthyForDomain($slug, $primaryHost);

        if (!$isHealthy) {
            if ($safeModeStaticFallback && !$isApiRoute) {
                $handler = new ZipSiteHandler($config, $cacheConfig);
                $plan = $handler->prepareResponse($domainConfig, $requestHost, $rawUriPath, $srv);
                $plan['headers']['X-PapiHost-Degraded'] = 'safe-mode-static';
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

            $body = $isApiRoute
                ? (json_encode(['ok' => false, 'error' => 'Site App runtime is currently disabled or in safe mode.']) ?: '{}')
                : "503 Service Unavailable\n";
            $contentType = $isApiRoute ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8';
            return [
                'status' => 503,
                'headers' => [
                    'Content-Type' => $contentType,
                    'Cache-Control' => 'no-store, max-age=0',
                    'X-Content-Type-Options' => 'nosniff',
                    'X-PapiHost-Mode' => 'plugin_site',
                    'X-PapiHost-Degraded' => 'safe-mode',
                ],
                'sendBody' => $method !== 'HEAD',
                'file_path' => '',
                'body' => $body,
                'cache_uri' => $rawUriPath,
                'cached_path' => null,
                'zip_stream' => null,
            ];
        }

        if ($isApiRoute) {
            $subpath = substr($rawUriPath, strlen($mountPrefix));
            if (!is_string($subpath) || $subpath === '') {
                $subpath = '/';
            }

            $rawBody = is_string($srv['PAPIHOST_RAW_BODY'] ?? null)
                ? (string) $srv['PAPIHOST_RAW_BODY']
                : (string) @file_get_contents('php://input');

            $isAdmin = false;
            try {
                $security = new Security($config);
                $mcpAuth = $security->authenticateMcpRequest();
                if (($mcpAuth['ok'] ?? false) === true && in_array((string) ($mcpAuth['tier'] ?? ''), ['root_admin', 'admin'], true)) {
                    $isAdmin = true;
                }
            } catch (\Throwable) {
                $isAdmin = false;
            }

            $routeRequest = [
                'method' => $method,
                'path' => $subpath,
                'full_path' => $rawUriPath,
                'host' => $primaryHost,
                'request_host' => $requestHost,
                'query' => $this->queryOverride ?? $_GET,
                'body' => $rawBody,
                'json' => $rawBody !== '' ? json_decode($rawBody, true) : null,
                'is_admin' => $isAdmin,
                'domain' => $domainConfig,
            ];

            $apiResp = $pluginRuntime->dispatchDomainRoute(
                $slug,
                $pinnedVersion,
                $primaryHost,
                $method,
                $subpath,
                $routeRequest,
                $isolatedStorage
            );

            if ($apiResp === null) {
                return [
                    'status' => 404,
                    'headers' => [
                        'Content-Type' => 'application/json; charset=utf-8',
                        'Cache-Control' => 'no-store, max-age=0',
                        'X-Content-Type-Options' => 'nosniff',
                        'X-PapiHost-Mode' => 'plugin_site',
                    ],
                    'sendBody' => $method !== 'HEAD',
                    'file_path' => '',
                    'body' => json_encode(['ok' => false, 'error' => 'Site App route not found.']) ?: '{}',
                    'cache_uri' => $rawUriPath,
                    'cached_path' => null,
                    'zip_stream' => null,
                ];
            }

            $headers = $apiResp['headers'];
            $headers['X-Content-Type-Options'] = 'nosniff';
            $headers['X-PapiHost-Mode'] = 'plugin_site';
            $headers = $pluginRuntime->filterResponseHeaders($headers, $pluginRequestCtx);

            return [
                'status' => $apiResp['status'],
                'headers' => $headers,
                'sendBody' => $method !== 'HEAD' && $apiResp['body'] !== '',
                'file_path' => '',
                'body' => $apiResp['body'],
                'cache_uri' => $rawUriPath,
                'cached_path' => null,
                'zip_stream' => null,
            ];
        }

        // Static-first delivery from pinned plugin version's 1-inode site.zip
        $handler = new ZipSiteHandler($config, $cacheConfig);
        $plan = $handler->prepareResponse($domainConfig, $requestHost, $rawUriPath, $srv);

        if ($plan['status'] === 404 && $dynamicFallback) {
            $fallbackCtx = array_merge($pluginRequestCtx, [
                'host' => $primaryHost,
                'request_host' => $requestHost,
                'path' => $rawUriPath,
            ]);
            $dynamicResp = $pluginRuntime->runDomainDynamicFallback(
                $slug,
                $pinnedVersion,
                $primaryHost,
                $fallbackCtx,
                $isolatedStorage
            );
            if ($dynamicResp !== null) {
                $dynHeaders = $dynamicResp['headers'];
                $dynHeaders['X-Content-Type-Options'] = 'nosniff';
                $dynHeaders['X-PapiHost-Mode'] = 'plugin_site';
                $plan['status'] = $dynamicResp['status'];
                $plan['headers'] = $dynHeaders;
                $plan['body'] = $dynamicResp['body'];
                $plan['sendBody'] = $method !== 'HEAD' && $dynamicResp['body'] !== '';
                $plan['file_path'] = '';
                $plan['zip_stream'] = null;
            }
        }

        $prepared = [
            'status' => $plan['status'],
            'headers' => $plan['headers'],
            'sendBody' => $plan['sendBody'],
            'file_path' => $plan['file_path'] ?? '',
            'body' => $plan['body'],
            'cache_uri' => $plan['cache_uri'],
            'cached_path' => $plan['cached_path'],
            'zip_stream' => $plan['zip_stream'],
        ];

        return $this->applyFrontSitePluginFilters($prepared, $pluginRuntime, $pluginRequestCtx);
    }

    /**
     * Pipes prepared front-site response headers and HTML body through active plugin hooks.
     *
     * @param array<string, mixed> $plan
     * @param array<string, mixed> $requestCtx
     * @return array<string, mixed>
     */
    private function applyFrontSitePluginFilters(
        array $plan,
        ?Plugins\PluginRuntime $runtime,
        array $requestCtx
    ): array {
        if ($runtime === null) {
            return $plan;
        }

        try {
            $headers = is_array($plan['headers'] ?? null) ? $plan['headers'] : [];
            $headers = $runtime->filterResponseHeaders($headers, $requestCtx);

            $contentType = '';
            foreach ($headers as $k => $v) {
                if (strcasecmp((string) $k, 'Content-Type') === 0) {
                    $contentType = strtolower((string) $v);
                    break;
                }
            }

            if (
                ($plan['sendBody'] ?? false) === true
                && str_contains($contentType, 'text/html')
                && ($plan['status'] ?? 200) >= 200
                && ($plan['status'] ?? 200) < 300
            ) {
                $html = null;
                if (isset($plan['body']) && is_string($plan['body'])) {
                    $html = $plan['body'];
                } elseif (
                    is_string($plan['file_path'] ?? null)
                    && $plan['file_path'] !== ''
                    && is_file($plan['file_path'])
                    && filesize($plan['file_path']) <= 2 * 1024 * 1024
                ) {
                    $raw = @file_get_contents($plan['file_path']);
                    if (is_string($raw)) {
                        $html = $raw;
                    }
                }

                if ($html !== null) {
                    $filtered = $runtime->filterFrontSiteHtml($html, $requestCtx);
                    if ($filtered !== $html) {
                        $plan['body'] = $filtered;
                        $plan['file_path'] = '';
                        $headers['Content-Length'] = (string) strlen($filtered);
                        unset($headers['ETag']);
                    }
                }
            }

            $plan['headers'] = $headers;
            $runtime->runFrontSiteAfterRender(array_merge($requestCtx, [
                'status' => (int) ($plan['status'] ?? 200),
                'headers' => $headers,
            ]));
        } catch (\Throwable) {
            // Fault isolation: plugin filter failures must never break front-site delivery
        }

        return $plan;
    }

    /**
     * Dispatches `/_plugins/<slug>/<subpath>` to an active plugin route handler.
     *
     * @param array<string, mixed> $config
     * @param array<string, mixed> $server
     * @param array<string, mixed> $query
     */
    private function tryHandlePluginRoute(
        string $slug,
        string $subpath,
        array $config,
        array $server,
        array $query
    ): void {
        if (($config['plugins']['enabled'] ?? true) === false) {
            return;
        }

        $method = strtoupper(trim((string) ($server['REQUEST_METHOD'] ?? 'GET')));
        $rawBody = (string) @file_get_contents('php://input');
        $isAdmin = false;

        try {
            $security = new Security($config);
            $mcpAuth = $security->authenticateMcpRequest();
            if (($mcpAuth['ok'] ?? false) === true && (($mcpAuth['tier'] ?? '') === 'root_admin' || ($mcpAuth['tier'] ?? '') === 'admin')) {
                $isAdmin = true;
            }
        } catch (\Throwable) {
            $isAdmin = false;
        }

        $request = [
            'method' => $method,
            'path' => $subpath,
            'host' => (string) ($server['HTTP_HOST'] ?? ''),
            'query' => $query,
            'body' => $rawBody,
            'json' => $rawBody !== '' ? json_decode($rawBody, true) : null,
            'is_admin' => $isAdmin,
        ];

        try {
            $runtime = $this->resolvePluginRuntime($config);
            $response = $runtime !== null ? $runtime->dispatchRoute($slug, $method, $subpath, $request) : null;
        } catch (\Throwable) {
            return;
        }

        if ($response === null) {
            return;
        }

        while (ob_get_level() > 0) {
            if (!@ob_end_clean()) {
                break;
            }
        }

        http_response_code($response['status']);
        header('X-Content-Type-Options: nosniff', true);
        foreach ($response['headers'] as $name => $value) {
            if (preg_match('/[\r\n]/', (string) $name . (string) $value) !== 1) {
                header($name . ': ' . $value, true);
            }
        }
        if ($method !== 'HEAD') {
            echo $response['body'];
        }
        exit;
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
            $disposition = isset($result['disposition']) && is_string($result['disposition']) ? $result['disposition'] : null;
            $responder->respond($result['entry'], true, null, false, $disposition);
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

        if (($plan['status'] ?? 200) === 404) {
            $this->recordNotFoundHit($this->loadRuntimeConfig(), $server, $rawUriPath);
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
     * Resolves and memoizes the per-request PluginRuntime when plugins are enabled.
     *
     * @param array<string, mixed>|null $config
     */
    private function resolvePluginRuntime(?array $config): ?Plugins\PluginRuntime
    {
        if ($this->pluginRuntimeResolved) {
            return $this->pluginRuntimeCache;
        }
        $this->pluginRuntimeResolved = true;

        if ($config === null || ($config['plugins']['enabled'] ?? true) === false) {
            return null;
        }

        try {
            $this->pluginRuntimeCache = (new PluginManager($config))->runtime();
        } catch (\Throwable) {
            $this->pluginRuntimeCache = null;
        }

        return $this->pluginRuntimeCache;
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

        foreach (HttpHeaders::plainTextErrorHeaders($headers) as $name => $value) {
            header($name . ': ' . $value, true);
        }

        $method = strtoupper(trim((string) (($this->serverOverride ?? $_SERVER)['REQUEST_METHOD'] ?? 'GET')));
        if ($method !== 'HEAD') {
            echo $message . "\n";
        }

        exit;
    }

    /**
     * Non-fatal, <1 ms append to the size-capped 404 spool (never blocks or throws on live 404s).
     *
     * @param array<string, mixed>|null $config
     * @param array<string, mixed> $server
     */
    private function recordNotFoundHit(?array $config, array $server, ?string $rawUriPath = null): void
    {
        if ($config === null) {
            return;
        }
        try {
            $monitor = new NotFoundMonitor(new Security($config), $config);
            $monitor->record404($server, $rawUriPath);
        } catch (\Throwable) {
            // Never disrupt a 404 response if spooling fails
        }
    }
}

