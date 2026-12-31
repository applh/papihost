<?php
declare(strict_types=1);

namespace PapiHost\Plugins;

/**
 * Fault-isolated plugin runtime loader and dispatcher for hooks, HTTP routes,
 * and dynamic plugin-registered MCP tools (`plugin_<slug>_*`).
 *
 * Enforces `plugins.safe_mode` emergency kill-switch and automatic circuit-breaker
 * deactivation via PluginStore::recordRuntimeError().
 */
final class PluginRuntime
{
    private readonly PluginStore $store;
    private readonly PluginArchiveService $archives;
    /** @var array<string, mixed> */
    private readonly array $config;
    private readonly PluginAutoloader $autoloader;

    private bool $booted = false;
    /** @var array<string, PluginContext> */
    private array $contexts = [];
    /** @var array<string, array<string, mixed>> */
    private array $records = [];
    /** @var array<string, PluginContext> */
    private array $pinnedContexts = [];

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(
        PluginStore $store,
        PluginArchiveService $archives,
        array $config,
        ?PluginAutoloader $autoloader = null
    ) {
        $this->store = $store;
        $this->archives = $archives;
        $this->config = $config;
        $this->autoloader = $autoloader ?? new PluginAutoloader();
    }

    public function autoloader(): PluginAutoloader
    {
        return $this->autoloader;
    }

    public function isEnabled(): bool
    {
        $cfg = is_array($this->config['plugins'] ?? null) ? $this->config['plugins'] : [];
        return ($cfg['enabled'] ?? true) !== false;
    }

    public function isSafeMode(): bool
    {
        $cfg = is_array($this->config['plugins'] ?? null) ? $this->config['plugins'] : [];
        if (!empty($cfg['safe_mode'])) {
            return true;
        }
        $env = strtolower(trim((string) (getenv('PAPIHOST_PLUGINS_SAFE_MODE') ?: '')));
        return in_array($env, ['1', 'true', 'yes', 'on'], true);
    }

    public function reset(): void
    {
        $this->booted = false;
        $this->contexts = [];
        $this->records = [];
        $this->pinnedContexts = [];
        $this->autoloader->reset();
    }

    /**
     * Boots all enabled plugins once per request inside individual try/catch blocks.
     */
    public function bootEnabled(): void
    {
        if ($this->booted) {
            return;
        }
        $this->booted = true;

        if (!$this->isEnabled() || $this->isSafeMode()) {
            return;
        }

        try {
            $enabledPlugins = $this->store->listPlugins('enabled');
        } catch (\Throwable) {
            return;
        }

        foreach ($enabledPlugins as $plugin) {
            $slug = (string) $plugin['slug'];
            try {
                $ctx = $this->loadPluginRecord($plugin);
                $this->contexts[$slug] = $ctx;
                $this->records[$slug] = $plugin;
            } catch (\Throwable $e) {
                $this->store->recordRuntimeError($slug, 'Boot failure: ' . $e->getMessage());
            }
        }
    }

    /**
     * Evaluates per-domain scoping (`domain_scope_mode`, `scoped_domains`, and `plugin_domain_overrides`)
     * and returns a domain-scoped PluginContext with merged settings, or null if inactive for that domain.
     *
     * @param array<string, mixed> $request
     */
    public function resolveContextForRequest(string $slug, array $request): ?PluginContext
    {
        if (!isset($this->contexts[$slug])) {
            return null;
        }
        $baseCtx = $this->contexts[$slug];
        $record = $this->records[$slug] ?? null;
        $domain = PluginStore::normalizeDomain($request['host'] ?? '');

        if ($record === null || $domain === '') {
            return $baseCtx;
        }

        $overrides = is_array($record['domain_overrides'] ?? null) ? $record['domain_overrides'] : [];
        $override = is_array($overrides[$domain] ?? null) ? $overrides[$domain] : null;
        $overrideEnabled = $override !== null && array_key_exists('enabled', $override) ? $override['enabled'] : null;

        if ($overrideEnabled === false) {
            return null;
        }

        if ($overrideEnabled !== true) {
            $mode = (string) ($record['domain_scope_mode'] ?? 'all');
            if ($mode === 'allowlist') {
                $scoped = is_array($record['scoped_domains'] ?? null) ? $record['scoped_domains'] : [];
                if (!in_array($domain, $scoped, true)) {
                    return null;
                }
            }
        }

        $hostSettings = is_array($record['settings'] ?? null) ? $record['settings'] : [];
        $overrideSettings = ($override !== null && is_array($override['settings'] ?? null)) ? $override['settings'] : [];
        if ($overrideSettings === []) {
            return $baseCtx->forDomain($domain, $hostSettings);
        }

        $merged = array_merge($hostSettings, $overrideSettings);
        return $baseCtx->forDomain($domain, $merged);
    }

    /**
     * Loads a single plugin record in isolation (used for diagnostic tests and booting).
     *
     * @param array<string, mixed> $plugin
     */
    public function loadPluginRecord(array $plugin): PluginContext
    {
        $slug = (string) $plugin['slug'];
        $version = (string) $plugin['active_version'];
        $manifest = is_array($plugin['manifest'] ?? null) ? $plugin['manifest'] : [];
        $settings = is_array($plugin['settings'] ?? null) ? $plugin['settings'] : [];
        $entryRel = (string) ($manifest['entry'] ?? 'plugin.php');

        $versionDir = $this->archives->getInstalledVersionDir($slug, $version);
        $realDir = realpath($versionDir);
        $entryPath = $realDir !== false ? realpath($realDir . '/' . $entryRel) : false;

        if ($realDir === false || $entryPath === false || !str_starts_with($entryPath, $realDir . DIRECTORY_SEPARATOR)) {
            throw new \RuntimeException(sprintf("Plugin '%s' entry file '%s' could not be resolved safely.", $slug, $entryRel));
        }

        $psr4Map = is_array($manifest['autoload']['psr-4'] ?? null) ? $manifest['autoload']['psr-4'] : [];
        if ($psr4Map !== []) {
            $this->autoloader->registerPlugin($slug, $version, $realDir, $psr4Map);
        }

        $ctx = new PluginContext($slug, $version, $manifest, $settings, $this->store, null, $this->config);
        $bootstrap = (static function (string $file) {
            return require $file;
        })($entryPath);

        if (!is_callable($bootstrap)) {
            throw new \RuntimeException(sprintf("Plugin '%s' entry file must return a callable(PluginContext).", $slug));
        }

        $bootstrap($ctx);
        return $ctx;
    }

    /**
     * Loads a specific installed version of a plugin (for per-domain version pinning on `plugin_site` domains)
     * with merged per-domain settings and explicit storage isolation flag.
     */
    public function loadPluginVersion(
        string $slug,
        string $version,
        ?string $domain = null,
        ?bool $isolatedStorage = null
    ): PluginContext {
        $cleanSlug = strtolower(trim($slug));
        $cleanVersion = trim($version);
        $cleanDomain = $domain !== null ? PluginStore::normalizeDomain($domain) : '';
        $isoKey = $isolatedStorage === null ? 'auto' : ($isolatedStorage ? '1' : '0');
        $cacheKey = $cleanSlug . '@' . $cleanVersion . '@' . $cleanDomain . '@' . $isoKey;
        if (isset($this->pinnedContexts[$cacheKey])) {
            return $this->pinnedContexts[$cacheKey];
        }

        $record = $this->store->getPlugin($cleanSlug);
        if ($record === null) {
            throw new \RuntimeException(sprintf("Plugin '%s' is not installed.", $cleanSlug));
        }

        $targetVersion = $cleanVersion !== '' ? $cleanVersion : (string) $record['active_version'];
        $versionDir = $this->archives->getInstalledVersionDir($cleanSlug, $targetVersion);
        $realDir = realpath($versionDir);
        if ($realDir === false || !is_dir($realDir)) {
            throw new \RuntimeException(sprintf("Pinned plugin '%s' version '%s' is missing on disk.", $cleanSlug, $targetVersion));
        }

        $manifestFile = $realDir . DIRECTORY_SEPARATOR . 'plugin.json';
        $manifest = is_array($record['manifest'] ?? null) ? $record['manifest'] : [];
        if (is_file($manifestFile) && !is_link($manifestFile)) {
            $decoded = json_decode((string) @file_get_contents($manifestFile), true);
            if (is_array($decoded)) {
                $val = PluginManifestValidator::validate($decoded);
                if ($val['ok'] && is_array($val['normalized'])) {
                    $manifest = $val['normalized'];
                }
            }
        }

        $entryRel = (string) ($manifest['entry'] ?? 'plugin.php');
        $entryPath = realpath($realDir . DIRECTORY_SEPARATOR . $entryRel);
        if ($entryPath === false || !str_starts_with($entryPath, $realDir . DIRECTORY_SEPARATOR)) {
            throw new \RuntimeException(sprintf("Plugin '%s@%s' entry file '%s' could not be resolved safely.", $cleanSlug, $targetVersion, $entryRel));
        }

        $hostSettings = is_array($record['settings'] ?? null) ? $record['settings'] : [];
        $mergedSettings = $hostSettings;
        if ($cleanDomain !== '') {
            $overrides = is_array($record['domain_overrides'] ?? null) ? $record['domain_overrides'] : [];
            $ov = is_array($overrides[$cleanDomain] ?? null) ? $overrides[$cleanDomain] : null;
            if ($ov !== null && is_array($ov['settings'] ?? null)) {
                $mergedSettings = array_merge($hostSettings, $ov['settings']);
            }
        }

        $psr4Map = is_array($manifest['autoload']['psr-4'] ?? null) ? $manifest['autoload']['psr-4'] : [];
        if ($psr4Map !== []) {
            $this->autoloader->registerPlugin($cleanSlug, $targetVersion, $realDir, $psr4Map);
        }

        $ctx = new PluginContext(
            $cleanSlug,
            $targetVersion,
            $manifest,
            $mergedSettings,
            $this->store,
            $cleanDomain !== '' ? $cleanDomain : null,
            $this->config,
            $isolatedStorage
        );
        $bootstrap = (static function (string $file) {
            return require $file;
        })($entryPath);

        if (!is_callable($bootstrap)) {
            throw new \RuntimeException(sprintf("Plugin '%s@%s' entry file must return a callable(PluginContext).", $cleanSlug, $targetVersion));
        }

        $bootstrap($ctx);
        $this->pinnedContexts[$cacheKey] = $ctx;
        return $ctx;
    }

    /**
     * Checks whether a plugin is enabled and healthy (not disabled by admin or circuit breaker)
     * for a specific `plugin_site` domain.
     */
    public function isPluginHealthyForDomain(string $slug, string $domain): bool
    {
        if (!$this->isEnabled() || $this->isSafeMode()) {
            return false;
        }
        $record = $this->store->getPlugin(strtolower(trim($slug)));
        if ($record === null || empty($record['enabled'])) {
            return false;
        }
        $cleanDomain = PluginStore::normalizeDomain($domain);
        if ($cleanDomain !== '') {
            $overrides = is_array($record['domain_overrides'] ?? null) ? $record['domain_overrides'] : [];
            $ov = is_array($overrides[$cleanDomain] ?? null) ? $overrides[$cleanDomain] : null;
            if ($ov !== null && array_key_exists('enabled', $ov) && $ov['enabled'] === false) {
                return false;
            }
        }
        return true;
    }

    /**
     * Executes `front_site.before_render` hooks. If any plugin returns a short-circuit
     * response array (`status`, `headers`, `body`), returns it immediately.
     *
     * @param array<string, mixed> $request
     * @return ?array{status: int, headers: array<string, string>, body: string}
     */
    public function runFrontSiteBeforeRender(array $request): ?array
    {
        $this->bootEnabled();

        foreach ($this->contexts as $slug => $ctx) {
            $callbacks = $ctx->getRegisteredHooks()['front_site.before_render'] ?? [];
            if ($callbacks === []) {
                continue;
            }
            $scopedCtx = $this->resolveContextForRequest($slug, $request);
            if ($scopedCtx === null) {
                continue;
            }
            foreach ($callbacks as $cb) {
                try {
                    $result = $cb($request, $scopedCtx);
                    if (is_array($result) && isset($result['status'])) {
                        $headers = is_array($result['headers'] ?? null) ? $result['headers'] : [];
                        return [
                            'status' => (int) $result['status'],
                            'headers' => $headers,
                            'body' => (string) ($result['body'] ?? ''),
                        ];
                    }
                } catch (\Throwable $e) {
                    $this->store->recordRuntimeError($slug, 'Hook front_site.before_render: ' . $e->getMessage());
                }
            }
        }

        return null;
    }

    /**
     * Pipes front-site HTTP response headers through all active `http.response_headers` hooks.
     *
     * @param array<string, string> $headers
     * @param array<string, mixed> $request
     * @return array<string, string>
     */
    public function filterResponseHeaders(array $headers, array $request): array
    {
        $this->bootEnabled();
        $current = $headers;

        foreach ($this->contexts as $slug => $ctx) {
            $callbacks = $ctx->getRegisteredHooks()['http.response_headers'] ?? [];
            if ($callbacks === []) {
                continue;
            }
            $scopedCtx = $this->resolveContextForRequest($slug, $request);
            if ($scopedCtx === null) {
                continue;
            }
            foreach ($callbacks as $cb) {
                try {
                    $next = $cb($current, $request, $scopedCtx);
                    if (is_array($next)) {
                        $safe = [];
                        foreach ($next as $k => $v) {
                            $hk = trim((string) $k);
                            $hv = trim((string) $v);
                            if ($hk !== '' && preg_match('/[\r\n]/', $hk . $hv) !== 1) {
                                $safe[$hk] = $hv;
                            }
                        }
                        $current = $safe;
                    }
                } catch (\Throwable $e) {
                    $this->store->recordRuntimeError($slug, 'Hook http.response_headers: ' . $e->getMessage());
                }
            }
        }

        return $current;
    }

    /**
     * Pipes front-site HTML through all active `front_site.html_filter` hooks.
     *
     * @param array<string, mixed> $request
     */
    public function filterFrontSiteHtml(string $html, array $request): string
    {
        $this->bootEnabled();
        $current = $html;

        foreach ($this->contexts as $slug => $ctx) {
            $callbacks = $ctx->getRegisteredHooks()['front_site.html_filter'] ?? [];
            if ($callbacks === []) {
                continue;
            }
            $scopedCtx = $this->resolveContextForRequest($slug, $request);
            if ($scopedCtx === null) {
                continue;
            }
            foreach ($callbacks as $cb) {
                try {
                    $next = $cb($current, $request, $scopedCtx);
                    if (is_string($next)) {
                        $current = $next;
                    }
                } catch (\Throwable $e) {
                    $this->store->recordRuntimeError($slug, 'Hook front_site.html_filter: ' . $e->getMessage());
                }
            }
        }

        return $current;
    }

    /**
     * Dispatches `front_site.after_render` observation hooks after headers and HTML
     * filters complete (fault-isolated, never modifies response delivery).
     *
     * @param array<string, mixed> $context
     */
    public function runFrontSiteAfterRender(array $context): void
    {
        $this->bootEnabled();

        foreach ($this->contexts as $slug => $ctx) {
            $callbacks = $ctx->getRegisteredHooks()['front_site.after_render'] ?? [];
            if ($callbacks === []) {
                continue;
            }
            $scopedCtx = $this->resolveContextForRequest($slug, $context);
            if ($scopedCtx === null) {
                continue;
            }
            foreach ($callbacks as $cb) {
                try {
                    $cb($context, $scopedCtx);
                } catch (\Throwable $e) {
                    $this->store->recordRuntimeError($slug, 'Hook front_site.after_render: ' . $e->getMessage());
                }
            }
        }
    }

    /**
     * Dispatches `front_site.not_found` hooks when a front-site request misses.
     * If any plugin returns a response array (`status`, `headers`, `body`), returns it.
     *
     * @param array<string, mixed> $request
     * @return ?array{status: int, headers: array<string, string>, body: string}
     */
    public function runFrontSiteNotFound(array $request): ?array
    {
        $this->bootEnabled();

        foreach ($this->contexts as $slug => $ctx) {
            $callbacks = $ctx->getRegisteredHooks()['front_site.not_found'] ?? [];
            if ($callbacks === []) {
                continue;
            }
            $scopedCtx = $this->resolveContextForRequest($slug, $request);
            if ($scopedCtx === null) {
                continue;
            }
            foreach ($callbacks as $cb) {
                try {
                    $result = $cb($request, $scopedCtx);
                    if (is_array($result) && isset($result['status'])) {
                        $headers = is_array($result['headers'] ?? null) ? $result['headers'] : [];
                        return [
                            'status' => (int) $result['status'],
                            'headers' => $headers,
                            'body' => (string) ($result['body'] ?? ''),
                        ];
                    }
                } catch (\Throwable $e) {
                    $this->store->recordRuntimeError($slug, 'Hook front_site.not_found: ' . $e->getMessage());
                }
            }
        }

        return null;
    }

    /**
     * Pipes sitemap URL entries through active `seo.sitemap_urls` hooks.
     *
     * @param array<int, array<string, mixed>> $urls
     * @param array<string, mixed> $context
     * @return array<int, array<string, mixed>>
     */
    public function runSeoSitemapUrls(array $urls, array $context): array
    {
        $this->bootEnabled();
        $current = $urls;

        foreach ($this->contexts as $slug => $ctx) {
            $callbacks = $ctx->getRegisteredHooks()['seo.sitemap_urls'] ?? [];
            if ($callbacks === []) {
                continue;
            }
            $scopedCtx = $this->resolveContextForRequest($slug, $context);
            if ($scopedCtx === null) {
                continue;
            }
            foreach ($callbacks as $cb) {
                try {
                    $next = $cb($current, $context, $scopedCtx);
                    if (is_array($next)) {
                        $current = array_values($next);
                    }
                } catch (\Throwable $e) {
                    $this->store->recordRuntimeError($slug, 'Hook seo.sitemap_urls: ' . $e->getMessage());
                }
            }
        }

        return $current;
    }

    /**
     * Pipes robots.txt output through active `seo.robots_txt` hooks.
     *
     * @param array<string, mixed> $context
     */
    public function runSeoRobotsTxt(string $robotsTxt, array $context): string
    {
        $this->bootEnabled();
        $current = $robotsTxt;

        foreach ($this->contexts as $slug => $ctx) {
            $callbacks = $ctx->getRegisteredHooks()['seo.robots_txt'] ?? [];
            if ($callbacks === []) {
                continue;
            }
            $scopedCtx = $this->resolveContextForRequest($slug, $context);
            if ($scopedCtx === null) {
                continue;
            }
            foreach ($callbacks as $cb) {
                try {
                    $next = $cb($current, $context, $scopedCtx);
                    if (is_string($next)) {
                        $current = $next;
                    }
                } catch (\Throwable $e) {
                    $this->store->recordRuntimeError($slug, 'Hook seo.robots_txt: ' . $e->getMessage());
                }
            }
        }

        return $current;
    }

    /**
     * Dispatches `cron.tick` hooks across active plugins with fault isolation.
     *
     * @param array<string, mixed> $context
     * @return array<string, mixed>
     */
    public function runCronTick(array $context = []): array
    {
        $this->bootEnabled();
        $tickContext = array_merge([
            'timestamp' => time(),
            'iso_time' => gmdate('c'),
        ], $context);

        $results = [];
        foreach ($this->contexts as $slug => $ctx) {
            $callbacks = $ctx->getRegisteredHooks()['cron.tick'] ?? [];
            if ($callbacks === []) {
                continue;
            }
            $pluginOutputs = [];
            foreach ($callbacks as $cb) {
                try {
                    $pluginOutputs[] = $cb($tickContext, $ctx);
                } catch (\Throwable $e) {
                    $this->store->recordRuntimeError($slug, 'Hook cron.tick: ' . $e->getMessage());
                    $pluginOutputs[] = ['ok' => false, 'error' => $e->getMessage()];
                }
            }
            $results[$slug] = $pluginOutputs;
        }

        return [
            'tick_at' => $tickContext['iso_time'],
            'plugins_executed' => count($results),
            'results' => $results,
        ];
    }

    /**
     * Dispatches `form.before_submit` veto/enrichment hooks before form persistence.
     *
     * @param array<string, mixed> $payload
     * @param array<string, mixed> $meta
     * @return array{reject: bool, status: int, message: string, payload: array<string, mixed>}
     */
    public function runFormBeforeSubmit(string $host, string $formId, array $payload, array $meta = []): array
    {
        $this->bootEnabled();
        $currentPayload = $payload;
        $requestCtx = [
            'host' => $host,
            'form_id' => $formId,
            'meta' => $meta,
        ];

        foreach ($this->contexts as $slug => $ctx) {
            $callbacks = $ctx->getRegisteredHooks()['form.before_submit'] ?? [];
            if ($callbacks === []) {
                continue;
            }
            $scopedCtx = $this->resolveContextForRequest($slug, $requestCtx);
            if ($scopedCtx === null) {
                continue;
            }
            foreach ($callbacks as $cb) {
                try {
                    $res = $cb($currentPayload, $requestCtx, $scopedCtx);
                    if (is_array($res)) {
                        if (!empty($res['reject'])) {
                            return [
                                'reject' => true,
                                'status' => max(400, min(499, (int) ($res['status'] ?? 422))),
                                'message' => trim((string) ($res['message'] ?? 'Submission rejected by plugin validation.')),
                                'payload' => $currentPayload,
                            ];
                        }
                        if (isset($res['payload']) && is_array($res['payload'])) {
                            $currentPayload = $res['payload'];
                        }
                    }
                } catch (\Throwable $e) {
                    $this->store->recordRuntimeError($slug, 'Hook form.before_submit: ' . $e->getMessage());
                }
            }
        }

        return [
            'reject' => false,
            'status' => 200,
            'message' => '',
            'payload' => $currentPayload,
        ];
    }

    /**
     * Dispatches a lifecycle event hook (e.g., plugin.installed, plugin.enabled) to active listeners.
     *
     * @param array<string, mixed> $payload
     */
    public function emitLifecycleEvent(string $hookName, array $payload): void
    {
        $this->bootEnabled();

        foreach ($this->contexts as $slug => $ctx) {
            $callbacks = $ctx->getRegisteredHooks()[$hookName] ?? [];
            foreach ($callbacks as $cb) {
                try {
                    $cb($payload, $ctx);
                } catch (\Throwable $e) {
                    $this->store->recordRuntimeError($slug, sprintf('Hook %s: %s', $hookName, $e->getMessage()));
                }
            }
        }
    }

    /**
     * Dispatches a matched `/_plugins/<slug><subpath>` HTTP route.
     *
     * @param array<string, mixed> $request
     * @return ?array{status: int, headers: array<string, string>, body: string}
     */
    public function dispatchRoute(string $slug, string $method, string $subpath, array $request): ?array
    {
        $this->bootEnabled();
        if (!isset($this->contexts[$slug])) {
            return null;
        }

        $ctx = $this->contexts[$slug];
        $scopedCtx = $this->resolveContextForRequest($slug, $request);
        if ($scopedCtx === null) {
            return null;
        }
        $cleanMethod = strtoupper(trim($method));
        $cleanPath = '/' . ltrim(trim($subpath), '/');

        foreach ($ctx->getRegisteredRoutes() as $route) {
            $params = self::matchRoutePattern($route['path'], $cleanPath);
            if ($params === null) {
                continue;
            }
            if ($route['method'] !== 'ANY' && $route['method'] !== $cleanMethod) {
                continue;
            }
            if (!$route['public'] && empty($request['is_admin'])) {
                return [
                    'status' => 403,
                    'headers' => ['Content-Type' => 'application/json; charset=utf-8'],
                    'body' => json_encode(['ok' => false, 'error' => 'Plugin route requires admin authentication.']) ?: '{}',
                ];
            }

            try {
                $reqWithParams = array_merge($request, ['params' => $params]);
                $res = ($route['handler'])($reqWithParams, $scopedCtx);
                return self::normalizeRouteResult($res);
            } catch (\Throwable $e) {
                $this->store->recordRuntimeError($slug, sprintf('Route %s %s: %s', $cleanMethod, $cleanPath, $e->getMessage()));
                return [
                    'status' => 500,
                    'headers' => ['Content-Type' => 'application/json; charset=utf-8'],
                    'body' => json_encode(['ok' => false, 'error' => 'Plugin route execution failed.']) ?: '{}',
                ];
            }
        }

        return null;
    }

    /**
     * Dispatches a clean domain-mounted route (e.g., `/api/*`) directly to the pinned plugin
     * bound to a `plugin_site` domain, with per-domain isolated storage and no-store cache headers.
     *
     * @param array<string, mixed> $request
     * @return ?array{status: int, headers: array<string, string>, body: string}
     */
    public function dispatchDomainRoute(
        string $slug,
        ?string $pinnedVersion,
        string $host,
        string $method,
        string $subpath,
        array $request,
        bool $isolatedStorage = true
    ): ?array {
        if (!$this->isPluginHealthyForDomain($slug, $host)) {
            return null;
        }

        $cleanSlug = strtolower(trim($slug));
        $cleanMethod = strtoupper(trim($method));
        $cleanPath = '/' . ltrim(trim($subpath), '/');
        if ($cleanPath !== '/' && str_ends_with($cleanPath, '/')) {
            $cleanPath = rtrim($cleanPath, '/');
        }

        try {
            $ctx = $this->loadPluginVersion($cleanSlug, (string) ($pinnedVersion ?? ''), $host, $isolatedStorage);
        } catch (\Throwable $e) {
            $this->store->recordRuntimeError($cleanSlug, sprintf('Domain boot (%s): %s', $host, $e->getMessage()));
            return [
                'status' => 503,
                'headers' => [
                    'Content-Type' => 'application/json; charset=utf-8',
                    'Cache-Control' => 'no-store, max-age=0',
                ],
                'body' => json_encode(['ok' => false, 'error' => 'Site App runtime unavailable.']) ?: '{}',
            ];
        }

        foreach ($ctx->getRegisteredRoutes() as $route) {
            $params = self::matchRoutePattern($route['path'], $cleanPath);
            if ($params === null) {
                continue;
            }
            if ($route['method'] !== 'ANY' && $route['method'] !== $cleanMethod) {
                continue;
            }
            if (!$route['public'] && empty($request['is_admin'])) {
                return [
                    'status' => 403,
                    'headers' => [
                        'Content-Type' => 'application/json; charset=utf-8',
                        'Cache-Control' => 'no-store, max-age=0',
                    ],
                    'body' => json_encode(['ok' => false, 'error' => 'Plugin route requires admin authentication.']) ?: '{}',
                ];
            }

            try {
                $reqWithParams = array_merge($request, ['params' => $params]);
                $res = ($route['handler'])($reqWithParams, $ctx);
                $normalized = self::normalizeRouteResult($res);
                if (!self::hasHeader($normalized['headers'], 'Cache-Control')) {
                    $normalized['headers']['Cache-Control'] = 'no-store, max-age=0';
                }
                return $normalized;
            } catch (\Throwable $e) {
                $this->store->recordRuntimeError($cleanSlug, sprintf('SiteApp route %s %s (%s): %s', $cleanMethod, $cleanPath, $host, $e->getMessage()));
                return [
                    'status' => 500,
                    'headers' => [
                        'Content-Type' => 'application/json; charset=utf-8',
                        'Cache-Control' => 'no-store, max-age=0',
                    ],
                    'body' => json_encode(['ok' => false, 'error' => 'Site App route execution failed.']) ?: '{}',
                ];
            }
        }

        return null;
    }

    /**
     * Dispatches dynamic fallback (`front_site.not_found` hooks on the bound pinned plugin)
     * when static asset resolution in `site.zip` misses on a `plugin_site` domain with
     * `dynamic_fallback = true`.
     *
     * @param array<string, mixed> $request
     * @return ?array{status: int, headers: array<string, string>, body: string}
     */
    public function runDomainDynamicFallback(
        string $slug,
        ?string $pinnedVersion,
        string $host,
        array $request,
        bool $isolatedStorage = true
    ): ?array {
        if (!$this->isPluginHealthyForDomain($slug, $host)) {
            return null;
        }

        $cleanSlug = strtolower(trim($slug));
        try {
            $ctx = $this->loadPluginVersion($cleanSlug, (string) ($pinnedVersion ?? ''), $host, $isolatedStorage);
        } catch (\Throwable $e) {
            $this->store->recordRuntimeError($cleanSlug, sprintf('SiteApp fallback boot (%s): %s', $host, $e->getMessage()));
            return null;
        }

        $callbacks = $ctx->getRegisteredHooks()['front_site.not_found'] ?? [];
        foreach ($callbacks as $cb) {
            try {
                $result = $cb($request, $ctx);
                if (is_array($result) && isset($result['status'])) {
                    $headers = is_array($result['headers'] ?? null) ? $result['headers'] : [];
                    if (!self::hasHeader($headers, 'Cache-Control')) {
                        $headers['Cache-Control'] = 'no-store, max-age=0';
                    }
                    return [
                        'status' => (int) $result['status'],
                        'headers' => $headers,
                        'body' => (string) ($result['body'] ?? ''),
                    ];
                }
            } catch (\Throwable $e) {
                $this->store->recordRuntimeError($cleanSlug, sprintf('SiteApp dynamic_fallback (%s): %s', $host, $e->getMessage()));
            }
        }

        return null;
    }

    /**
     * Emits the `plugin.upgraded` lifecycle hook directly on a newly upgraded plugin version
     * (per bound domain when per-domain isolated, or globally when unbound).
     *
     * @param string[] $boundDomains
     */
    public function emitUpgradedEvent(string $slug, string $fromVersion, string $toVersion, array $boundDomains = []): void
    {
        if (!$this->isEnabled() || $this->isSafeMode()) {
            return;
        }
        $cleanSlug = strtolower(trim($slug));
        $targets = $boundDomains !== [] ? array_values(array_unique($boundDomains)) : [null];
        foreach ($targets as $domain) {
            try {
                $ctx = $this->loadPluginVersion($cleanSlug, $toVersion, is_string($domain) ? $domain : null);
                $callbacks = $ctx->getRegisteredHooks()['plugin.upgraded'] ?? [];
                foreach ($callbacks as $cb) {
                    $cb([
                        'slug' => $cleanSlug,
                        'from_version' => $fromVersion,
                        'to_version' => $toVersion,
                        'domain' => $domain,
                    ], $ctx);
                }
            } catch (\Throwable $e) {
                $this->store->recordRuntimeError($cleanSlug, sprintf('Hook plugin.upgraded (%s): %s', (string) ($domain ?? 'global'), $e->getMessage()));
            }
        }
    }

    /**
     * Matches an exact path or `:param` segment pattern (e.g. `/items/:id` against `/items/42`).
     *
     * @return ?array<string, string>
     */
    private static function matchRoutePattern(string $pattern, string $path): ?array
    {
        $cleanPattern = $pattern !== '/' ? rtrim($pattern, '/') : '/';
        $cleanPath = $path !== '/' ? rtrim($path, '/') : '/';
        if ($cleanPattern === $cleanPath) {
            return [];
        }
        if (!str_contains($cleanPattern, ':')) {
            return null;
        }

        $pSegs = explode('/', ltrim($cleanPattern, '/'));
        $rSegs = explode('/', ltrim($cleanPath, '/'));
        if (count($pSegs) !== count($rSegs)) {
            return null;
        }

        $params = [];
        foreach ($pSegs as $idx => $pSeg) {
            $rSeg = $rSegs[$idx];
            if (str_starts_with($pSeg, ':') && strlen($pSeg) > 1) {
                $params[substr($pSeg, 1)] = rawurldecode($rSeg);
            } elseif ($pSeg !== $rSeg) {
                return null;
            }
        }

        return $params;
    }

    /**
     * @return array{status: int, headers: array<string, string>, body: string}
     */
    private static function normalizeRouteResult(mixed $res): array
    {
        if (is_array($res) && isset($res['status'])) {
            return [
                'status' => (int) $res['status'],
                'headers' => is_array($res['headers'] ?? null) ? $res['headers'] : ['Content-Type' => 'application/json; charset=utf-8'],
                'body' => is_string($res['body'] ?? null) ? $res['body'] : (json_encode($res['body'] ?? $res, JSON_UNESCAPED_SLASHES) ?: '{}'),
            ];
        }
        return [
            'status' => 200,
            'headers' => ['Content-Type' => 'application/json; charset=utf-8'],
            'body' => json_encode($res, JSON_UNESCAPED_SLASHES) ?: '{}',
        ];
    }

    /**
     * @param array<string, string> $headers
     */
    private static function hasHeader(array $headers, string $needle): bool
    {
        foreach (array_keys($headers) as $k) {
            if (strcasecmp((string) $k, $needle) === 0) {
                return true;
            }
        }
        return false;
    }

    /**
     * Returns all custom MCP tools registered by active plugins.
     *
     * @return array<int, array{slug: string, name: string, description: string, inputSchema: array<string, mixed>, read_only: bool}>
     */
    public function listActiveMcpTools(): array
    {
        $this->bootEnabled();
        $list = [];
        foreach ($this->contexts as $slug => $ctx) {
            foreach ($ctx->getRegisteredMcpTools() as $tool) {
                $list[] = [
                    'slug' => $slug,
                    'name' => $tool['name'],
                    'description' => $tool['description'],
                    'inputSchema' => $tool['inputSchema'],
                    'read_only' => $tool['read_only'],
                ];
            }
        }
        return $list;
    }

    /**
     * Executes a dynamic plugin-registered MCP tool (`plugin_<slug>_*`).
     *
     * @param array<string, mixed> $args
     * @return array<string, mixed>
     */
    public function callMcpTool(string $toolName, array $args, bool $readOnlyHost = false): array
    {
        $this->bootEnabled();

        foreach ($this->contexts as $slug => $ctx) {
            $tools = $ctx->getRegisteredMcpTools();
            if (!isset($tools[$toolName])) {
                continue;
            }
            $tool = $tools[$toolName];
            if ($readOnlyHost && !$tool['read_only']) {
                throw new \RuntimeException(sprintf("Plugin MCP tool '%s' is disabled while host is in read_only mode.", $toolName));
            }
            try {
                $res = ($tool['handler'])($args, $ctx);
                return is_array($res) ? $res : ['result' => $res];
            } catch (\Throwable $e) {
                $this->store->recordRuntimeError($slug, sprintf('MCP tool %s: %s', $toolName, $e->getMessage()));
                throw new \RuntimeException(sprintf("Plugin tool '%s' failed: %s", $toolName, $e->getMessage()), 0, $e);
            }
        }

        throw new \InvalidArgumentException(sprintf("Plugin MCP tool '%s' is not registered by any active plugin.", $toolName));
    }
}
