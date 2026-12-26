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

    private bool $booted = false;
    /** @var array<string, PluginContext> */
    private array $contexts = [];
    /** @var array<string, array<string, mixed>> */
    private array $records = [];

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(PluginStore $store, PluginArchiveService $archives, array $config)
    {
        $this->store = $store;
        $this->archives = $archives;
        $this->config = $config;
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
            if ($route['path'] !== $cleanPath) {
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
                $res = ($route['handler'])($request, $scopedCtx);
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
