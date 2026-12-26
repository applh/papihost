<?php
declare(strict_types=1);

namespace PapiHost\Plugins;

use PapiHost\Cache\CacheConfig;
use PapiHost\Cache\PublicPageCache;
use PapiHost\Cache\SafePath;
use PapiHost\Domains\DomainRegistry;
use PapiHost\Domains\ProxySecurityGuard;
use PapiHost\MailService;
use PapiHost\MariaDbManager;
use PapiHost\Security;

/**
 * Capability-scoped runtime context passed into each plugin's entry callable.
 *
 * Enforces declared capabilities for hooks, routes, MCP tools, isolated KV storage,
 * sandboxed per-plugin SQLite, domain ZIP manifests, granular cache purges,
 * outbound mail, SSRF-guarded outbound HTTP, and secret references.
 */
final class PluginContext
{
    private readonly string $slug;
    private readonly string $version;
    /** @var array<string, mixed> */
    private readonly array $manifest;
    /** @var array<string, mixed> */
    private readonly array $settings;
    /** @var string[] */
    private readonly array $capabilities;
    private readonly PluginStore $store;
    private ?string $currentDomain = null;
    private readonly bool $isolatedStorage;
    /** @var array<string, mixed> */
    private readonly array $config;
    private ?\PDO $sqliteConn = null;
    /** @var array<string, \PDO> */
    private array $mariaDbConns = [];

    /** @var array<string, array<int, callable>> */
    private array $hooks = [];
    /** @var array<int, array{method: string, path: string, public: bool, handler: callable}> */
    private array $routes = [];
    /** @var array<string, array{name: string, description: string, inputSchema: array<string, mixed>, read_only: bool, handler: callable}> */
    private array $mcpTools = [];

    /**
     * @param array<string, mixed> $manifest
     * @param array<string, mixed> $settings
     * @param array<string, mixed> $config
     */
    public function __construct(
        string $slug,
        string $version,
        array $manifest,
        array $settings,
        PluginStore $store,
        ?string $currentDomain = null,
        array $config = [],
        ?bool $isolatedStorage = null
    ) {
        $this->slug = $slug;
        $this->version = $version;
        $this->manifest = $manifest;
        $this->settings = $settings;
        $caps = is_array($manifest['capabilities'] ?? null) ? $manifest['capabilities'] : [];
        $this->capabilities = array_values(array_map(static fn($c): string => (string) $c, $caps));
        $this->store = $store;
        $this->currentDomain = $currentDomain !== null && trim($currentDomain) !== ''
            ? PluginStore::normalizeDomain($currentDomain)
            : null;
        $this->config = $config;
        if ($isolatedStorage !== null) {
            $this->isolatedStorage = $isolatedStorage;
        } else {
            $siteCfg = is_array($manifest['site'] ?? null) ? $manifest['site'] : null;
            $this->isolatedStorage = $siteCfg !== null && (($siteCfg['isolated_storage'] ?? 'per_domain') !== 'shared');
        }
    }

    /**
     * Returns a lightweight domain-scoped view of this context with merged domain settings.
     *
     * @param array<string, mixed> $mergedSettings
     */
    public function forDomain(?string $domain, array $mergedSettings, ?bool $isolatedStorage = null): self
    {
        return new self(
            $this->slug,
            $this->version,
            $this->manifest,
            $mergedSettings,
            $this->store,
            $domain,
            $this->config,
            $isolatedStorage ?? $this->isolatedStorage
        );
    }

    public function currentDomain(): ?string
    {
        return $this->currentDomain;
    }

    public function isPerDomainIsolated(): bool
    {
        return $this->currentDomain !== null && $this->currentDomain !== '' && $this->isolatedStorage;
    }

    public function slug(): string
    {
        return $this->slug;
    }

    public function version(): string
    {
        return $this->version;
    }

    /**
     * @return array<string, mixed>
     */
    public function manifest(): array
    {
        return $this->manifest;
    }

    /**
     * @return array<string, mixed>
     */
    public function settings(): array
    {
        return $this->settings;
    }

    public function getSetting(string $key, mixed $default = null): mixed
    {
        return array_key_exists($key, $this->settings) ? $this->settings[$key] : $default;
    }

    public function hasCapability(string $capability): bool
    {
        return in_array($capability, $this->capabilities, true);
    }

    public function on(string $hookName, callable $callback): void
    {
        if (!in_array($hookName, PluginManifestValidator::ALLOWED_HOOKS, true)) {
            throw new \InvalidArgumentException(sprintf("Plugin '%s' attempted to register unsupported hook '%s'.", $this->slug, $hookName));
        }

        if ($hookName === 'http.response_headers' && !$this->hasCapability('http_headers') && !$this->hasCapability('hooks')) {
            throw new \RuntimeException(sprintf("Plugin '%s' must declare 'http_headers' or 'hooks' capability.", $this->slug));
        }
        if ($hookName === 'front_site.html_filter' && !$this->hasCapability('front_site_inject') && !$this->hasCapability('hooks')) {
            throw new \RuntimeException(sprintf("Plugin '%s' must declare 'front_site_inject' capability.", $this->slug));
        }

        $this->hooks[$hookName][] = $callback;
    }

    public function route(string $method, string $path, callable $handler, bool $public = false): void
    {
        if (!$this->hasCapability('http_routes')) {
            throw new \RuntimeException(sprintf("Plugin '%s' must declare 'http_routes' capability to register HTTP routes.", $this->slug));
        }
        $cleanMethod = strtoupper(trim($method));
        if (!in_array($cleanMethod, PluginManifestValidator::ALLOWED_HTTP_METHODS, true)) {
            throw new \InvalidArgumentException(sprintf("Unsupported plugin route HTTP method '%s'.", $cleanMethod));
        }
        $cleanPath = '/' . ltrim(trim($path), '/');
        $this->routes[] = [
            'method' => $cleanMethod,
            'path' => $cleanPath,
            'public' => $public,
            'handler' => $handler,
        ];
    }

    /**
     * @param array<string, mixed> $inputSchema
     */
    public function registerMcpTool(
        string $name,
        string $description,
        array $inputSchema,
        callable $handler,
        bool $readOnly = true
    ): void {
        if (!$this->hasCapability('mcp_tools')) {
            throw new \RuntimeException(sprintf("Plugin '%s' must declare 'mcp_tools' capability to register MCP tools.", $this->slug));
        }
        $expectedPrefix = 'plugin_' . str_replace('-', '_', $this->slug) . '_';
        if (!str_starts_with($name, $expectedPrefix)) {
            throw new \InvalidArgumentException(sprintf("Plugin MCP tool '%s' must be prefixed with '%s'.", $name, $expectedPrefix));
        }
        $this->mcpTools[$name] = [
            'name' => $name,
            'description' => $description,
            'inputSchema' => $inputSchema === [] ? ['type' => 'object', 'properties' => new \stdClass()] : $inputSchema,
            'read_only' => $readOnly,
            'handler' => $handler,
        ];
    }

    public function kvGet(string $key, mixed $default = null): mixed
    {
        $this->assertStorageCapability();
        $val = $this->store->kvGet($this->slug, $this->scopeKvKey($key));
        return $val === null ? $default : $val;
    }

    public function kvSet(string $key, mixed $value): void
    {
        $this->assertStorageCapability();
        $this->store->kvSet($this->slug, $this->scopeKvKey($key), $value);
    }

    public function kvDelete(string $key): void
    {
        $this->assertStorageCapability();
        $this->store->kvDelete($this->slug, $this->scopeKvKey($key));
    }

    /**
     * @return array<string, mixed>
     */
    public function kvList(string $prefix = ''): array
    {
        $this->assertStorageCapability();
        if (!$this->isPerDomainIsolated()) {
            return $this->store->kvList($this->slug, $prefix);
        }
        $domainPrefix = '__dom:' . $this->currentDomain . ':';
        $raw = $this->store->kvList($this->slug, $domainPrefix . $prefix);
        $stripped = [];
        $prefixLen = strlen($domainPrefix);
        foreach ($raw as $k => $v) {
            if (str_starts_with($k, $domainPrefix)) {
                $stripped[substr($k, $prefixLen)] = $v;
            }
        }
        return $stripped;
    }

    /**
     * Opens a sandboxed SQLite PDO database:
     *  - Per-domain isolated (`storage/domains/<host>/data/<slug>.sqlite`) when running on a
     *    `plugin_site` domain with `isolated_storage = per_domain`.
     *  - Shared per-plugin (`storage/plugins/data/<slug>.sqlite`) otherwise.
     * Configured with IONOS-safe `PRAGMA journal_mode = DELETE`, foreign keys, and busy_timeout.
     */
    public function getSqlite(): \PDO
    {
        if (!$this->hasCapability('storage_sqlite')) {
            throw new \RuntimeException(sprintf("Plugin '%s' must declare 'storage_sqlite' capability to open a SQLite database.", $this->slug));
        }
        if ($this->sqliteConn instanceof \PDO) {
            return $this->sqliteConn;
        }
        if (preg_match(PluginManifestValidator::SLUG_REGEX, $this->slug) !== 1) {
            throw new \RuntimeException('Invalid plugin slug for SQLite storage.');
        }

        $storageRoot = self::resolveStorageRoot($this->config);
        if ($this->isPerDomainIsolated() && $this->currentDomain !== null) {
            $safeHost = SafePath::sanitizeHost($this->currentDomain);
            $domainsRoot = rtrim((string) ($this->config['domains_manager']['storage_dir'] ?? ($storageRoot . '/domains')), '/\\');
            $dataDir = $domainsRoot . DIRECTORY_SEPARATOR . $safeHost . DIRECTORY_SEPARATOR . 'data';
        } else {
            $dataDir = $storageRoot . DIRECTORY_SEPARATOR . 'plugins' . DIRECTORY_SEPARATOR . 'data';
        }

        if (!is_dir($dataDir)) {
            @mkdir($dataDir, 0750, true);
        }

        $realDataDir = realpath($dataDir);
        if ($realDataDir === false || !is_dir($realDataDir)) {
            throw new \RuntimeException('Unable to initialize sandboxed plugin SQLite directory.');
        }

        $dbPath = $realDataDir . DIRECTORY_SEPARATOR . $this->slug . '.sqlite';
        if (is_link($dbPath)) {
            throw new \RuntimeException('Refusing to open symbolic link as plugin SQLite database.');
        }

        $pdo = new \PDO('sqlite:' . $dbPath, null, null, [
            \PDO::ATTR_ERRMODE => \PDO::ERRMODE_EXCEPTION,
            \PDO::ATTR_DEFAULT_FETCH_MODE => \PDO::FETCH_ASSOC,
            \PDO::ATTR_EMULATE_PREPARES => false,
        ]);
        $pdo->exec('PRAGMA journal_mode = DELETE;');
        $pdo->exec('PRAGMA foreign_keys = ON;');
        $pdo->exec('PRAGMA busy_timeout = 5000;');

        $this->sqliteConn = $pdo;
        return $pdo;
    }

    /**
     * Returns the active MariaDB access grant metadata (table_prefix, permission, allow_ddl)
     * authorized for the current managed site domain, or null if not granted.
     *
     * @return array<string, mixed>|null
     */
    public function getMariaDbGrant(?string $alias = null): ?array
    {
        if (!$this->hasCapability('storage_mariadb')) {
            throw new \RuntimeException(sprintf("Plugin '%s' must declare 'storage_mariadb' capability.", $this->slug));
        }
        if ($this->currentDomain === null || $this->currentDomain === '') {
            return null;
        }
        $manager = new MariaDbManager(new Security($this->config), $this->config);
        return $manager->resolveActiveGrant('site', $this->currentDomain, $alias);
    }

    /**
     * Opens a site-scoped MariaDB PDO connection authorized via PapiHost's MariaDB grant registry.
     * Raw database credentials are never exposed to the plugin.
     */
    public function getMariaDb(?string $alias = null): \PDO
    {
        if (!$this->hasCapability('storage_mariadb')) {
            throw new \RuntimeException(sprintf("Plugin '%s' must declare 'storage_mariadb' capability to open a MariaDB connection.", $this->slug));
        }
        if ($this->currentDomain === null || $this->currentDomain === '') {
            throw new \RuntimeException('MariaDB site connections require an active managed domain context.');
        }

        $cacheKey = $this->currentDomain . ':' . strtolower(trim((string) ($alias ?? 'default')));
        if (isset($this->mariaDbConns[$cacheKey])) {
            return $this->mariaDbConns[$cacheKey];
        }

        $manager = new MariaDbManager(new Security($this->config), $this->config);
        $pdo = $manager->openPdoForSite($this->currentDomain, $alias);
        $this->mariaDbConns[$cacheKey] = $pdo;
        return $pdo;
    }

    /**
     * Creates a lightweight pre-upgrade SQLite snapshot (`<slug>.sqlite.bak.<timestamp>`) for
     * a domain's isolated Site App database, retaining at most `$keep` recent snapshots.
     *
     * @param array<string, mixed> $config
     */
    public static function snapshotDomainSqlite(array $config, string $host, string $slug, int $keep = 2): ?string
    {
        if (preg_match(PluginManifestValidator::SLUG_REGEX, $slug) !== 1) {
            return null;
        }
        try {
            $safeHost = SafePath::sanitizeHost($host);
        } catch (\Throwable) {
            return null;
        }

        $storageRoot = self::resolveStorageRoot($config);
        $domainsRoot = rtrim((string) ($config['domains_manager']['storage_dir'] ?? ($storageRoot . '/domains')), '/\\');
        $dataDir = $domainsRoot . DIRECTORY_SEPARATOR . $safeHost . DIRECTORY_SEPARATOR . 'data';
        $realDataDir = realpath($dataDir);
        if ($realDataDir === false || !is_dir($realDataDir)) {
            return null;
        }

        $dbPath = $realDataDir . DIRECTORY_SEPARATOR . $slug . '.sqlite';
        if (!is_file($dbPath) || is_link($dbPath)) {
            return null;
        }

        $stamp = gmdate('YmdHis') . '_' . bin2hex(random_bytes(2));
        $bakPath = $realDataDir . DIRECTORY_SEPARATOR . $slug . '.sqlite.bak.' . $stamp;
        if (!@copy($dbPath, $bakPath)) {
            return null;
        }
        @chmod($bakPath, 0640);

        // Prune older snapshots beyond $keep
        $prefix = $slug . '.sqlite.bak.';
        $entries = @scandir($realDataDir);
        if (is_array($entries)) {
            $snaps = [];
            foreach ($entries as $entry) {
                if (str_starts_with($entry, $prefix)) {
                    $full = $realDataDir . DIRECTORY_SEPARATOR . $entry;
                    if (is_file($full) && !is_link($full)) {
                        $snaps[$entry] = $full;
                    }
                }
            }
            krsort($snaps, SORT_STRING);
            $idx = 0;
            $limit = max(1, $keep);
            foreach ($snaps as $full) {
                $idx++;
                if ($idx > $limit) {
                    @unlink($full);
                }
            }
        }

        return $bakPath;
    }

    /**
     * @param array<string, mixed> $config
     */
    private static function resolveStorageRoot(array $config): string
    {
        if (is_string($config['storage']['root'] ?? null) && trim($config['storage']['root']) !== '') {
            return rtrim(trim($config['storage']['root']), '/\\');
        }
        if (defined('PAPIHOST_STORAGE_DIR')) {
            return rtrim((string) PAPIHOST_STORAGE_DIR, '/\\');
        }
        return dirname(__DIR__, 2) . '/storage';
    }

    private function scopeKvKey(string $key): string
    {
        if (!$this->isPerDomainIsolated()) {
            return $key;
        }
        return '__dom:' . $this->currentDomain . ':' . $key;
    }

    /**
     * Returns read-only list of servable HTML route paths inside a managed domain's `site.zip`.
     *
     * @return string[]
     */
    public function listDomainRoutes(string $host): array
    {
        if (!$this->hasCapability('domain_zip_manifest')) {
            throw new \RuntimeException(sprintf("Plugin '%s' must declare 'domain_zip_manifest' capability.", $this->slug));
        }

        $safeHost = SafePath::sanitizeHost($host);
        $registry = new DomainRegistry($this->config);
        $domainConfig = $registry->resolve($safeHost);
        if (!is_array($domainConfig)) {
            return [];
        }

        $mode = strtolower(trim((string) ($domainConfig['mode'] ?? 'static')));
        if ($mode === 'single_html') {
            return ['/'];
        }
        if (($mode !== 'zip_site' && $mode !== 'plugin_site') || !class_exists(\ZipArchive::class)) {
            return ['/'];
        }

        $primaryHost = is_string($domainConfig['primary_host'] ?? null) && trim($domainConfig['primary_host']) !== ''
            ? SafePath::sanitizeHost((string) $domainConfig['primary_host'])
            : $safeHost;

        $storageRoot = self::resolveStorageRoot($this->config);
        $zipFile = ($mode === 'plugin_site' && is_string($domainConfig['zip_file'] ?? null) && trim($domainConfig['zip_file']) !== '')
            ? trim((string) $domainConfig['zip_file'])
            : ($storageRoot . '/domains/' . $primaryHost . '/site.zip');
        if (!is_file($zipFile) || is_link($zipFile)) {
            return [];
        }

        $docroot = trim(str_replace('\\', '/', (string) ($domainConfig['zip_docroot'] ?? '')), '/');
        if (str_contains($docroot, '..')) {
            return [];
        }
        $prefix = $docroot === '' ? '' : $docroot . '/';

        $zip = new \ZipArchive();
        if ($zip->open($zipFile, \ZipArchive::RDONLY) !== true) {
            return [];
        }

        $routes = [];
        try {
            $count = $zip->numFiles;
            for ($i = 0; $i < $count; $i++) {
                $name = $zip->getNameIndex($i);
                if (!is_string($name) || str_ends_with($name, '/')) {
                    continue;
                }
                $clean = ltrim(str_replace('\\', '/', $name), '/');
                if ($prefix !== '') {
                    if (!str_starts_with($clean, $prefix)) {
                        continue;
                    }
                    $rel = substr($clean, strlen($prefix));
                } else {
                    $rel = $clean;
                }

                if ($rel === '' || str_starts_with($rel, '.') || str_contains($rel, '/.') || str_contains($rel, '..')) {
                    continue;
                }

                $lower = strtolower($rel);
                if (!str_ends_with($lower, '.html') && !str_ends_with($lower, '.htm')) {
                    continue;
                }
                if ($lower === '404.html' || $lower === '404/index.html') {
                    continue;
                }

                if ($lower === 'index.html' || $lower === 'index.htm') {
                    $routes['/'] = true;
                } elseif (str_ends_with($lower, '/index.html') || str_ends_with($lower, '/index.htm')) {
                    $dir = dirname($rel);
                    $routes['/' . trim($dir, '/') . '/'] = true;
                } else {
                    $routes['/' . ltrim($rel, '/')] = true;
                }
            }
        } finally {
            $zip->close();
        }

        $list = array_keys($routes);
        sort($list);
        return $list;
    }

    /**
     * Purges a single cached public page path for a managed domain.
     */
    public function purgePublicCachePath(string $host, string $uri): bool
    {
        if (!$this->hasCapability('cache_purge_path')) {
            throw new \RuntimeException(sprintf("Plugin '%s' must declare 'cache_purge_path' capability.", $this->slug));
        }
        $cache = new PublicPageCache(CacheConfig::fromConfig($this->config));
        return $cache->purgePath($host, $uri);
    }

    /**
     * Purges all cached public pages matching a URI prefix for a managed domain.
     */
    public function purgePublicCachePrefix(string $host, string $prefix): int
    {
        if (!$this->hasCapability('cache_purge_path')) {
            throw new \RuntimeException(sprintf("Plugin '%s' must declare 'cache_purge_path' capability.", $this->slug));
        }
        $cache = new PublicPageCache(CacheConfig::fromConfig($this->config));
        return $cache->purgePrefix($host, $prefix);
    }

    /**
     * Sends an outbound email via PapiHost's rate-limited MailService.
     *
     * @param array<string, mixed> $payload
     * @return array<string, mixed>
     */
    public function sendMail(array $payload): array
    {
        if (!$this->hasCapability('mail_send')) {
            throw new \RuntimeException(sprintf("Plugin '%s' must declare 'mail_send' capability to send email.", $this->slug));
        }
        $mail = new MailService($this->config);
        return $mail->sendEmail($payload, 'plugin:' . $this->slug);
    }

    /**
     * Performs an SSRF-guarded outbound HTTP/HTTPS request with DNS validation and IP pinning.
     *
     * @param array{
     *     headers?: array<string, string>,
     *     body?: string,
     *     timeout?: int,
     *     max_bytes?: int,
     *     allow_self_host?: bool
     * } $options
     * @return array{status: int, headers: array<string, string>, body: string, truncated: bool}
     */
    public function httpRequest(string $method, string $url, array $options = []): array
    {
        if (!$this->hasCapability('http_outbound')) {
            throw new \RuntimeException(sprintf("Plugin '%s' must declare 'http_outbound' capability.", $this->slug));
        }
        if (!function_exists('curl_init')) {
            throw new \RuntimeException('PHP cURL extension is required for outbound plugin HTTP requests.');
        }

        $cleanMethod = strtoupper(trim($method));
        if (!in_array($cleanMethod, ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'], true)) {
            throw new \InvalidArgumentException(sprintf("Unsupported outbound HTTP method '%s'.", $cleanMethod));
        }

        $blockedHosts = [];
        if (empty($options['allow_self_host'])) {
            $registry = new DomainRegistry($this->config);
            $blockedHosts = array_keys($registry->all());
        }

        $validated = ProxySecurityGuard::resolveAndValidateTarget($url, $blockedHosts);

        // Enforce optional plugins.allowed_outbound_hosts allowlist
        $pluginsCfg = is_array($this->config['plugins'] ?? null) ? $this->config['plugins'] : [];
        $allowedHosts = is_array($pluginsCfg['allowed_outbound_hosts'] ?? null) ? $pluginsCfg['allowed_outbound_hosts'] : [];
        if ($allowedHosts !== []) {
            $targetHost = strtolower($validated['host']);
            $matched = false;
            foreach ($allowedHosts as $pattern) {
                $p = strtolower(trim((string) $pattern));
                if ($p === '') {
                    continue;
                }
                if ($p === $targetHost || (str_starts_with($p, '*.') && str_ends_with($targetHost, substr($p, 1)))) {
                    $matched = true;
                    break;
                }
            }
            if (!$matched) {
                throw new \RuntimeException(sprintf("Outbound host '%s' is not in plugins.allowed_outbound_hosts.", $targetHost));
            }
        }

        $timeout = max(1, min(15, (int) ($options['timeout'] ?? 8)));
        $maxBytes = max(1024, min(524288, (int) ($options['max_bytes'] ?? 262144)));

        $reqHeaders = ['User-Agent: PapiHost-Plugin/' . $this->slug . ' (' . $this->version . ')'];
        if (is_array($options['headers'] ?? null)) {
            foreach ($options['headers'] as $k => $v) {
                $hk = trim((string) $k);
                $hv = trim((string) $v);
                if ($hk !== '' && preg_match('/[\r\n]/', $hk . $hv) !== 1) {
                    $reqHeaders[] = $hk . ': ' . $hv;
                }
            }
        }

        $respHeaders = [];
        $respBody = '';
        $truncated = false;

        $ch = curl_init($validated['normalized_url']);
        if ($ch === false) {
            throw new \RuntimeException('Failed to initialize outbound HTTP client.');
        }

        $resolveEntry = sprintf('%s:%d:%s', $validated['host'], $validated['port'], $validated['pinned_ip']);

        curl_setopt_array($ch, [
            CURLOPT_CUSTOMREQUEST => $cleanMethod,
            CURLOPT_HTTPHEADER => $reqHeaders,
            CURLOPT_CONNECTTIMEOUT => min(5, $timeout),
            CURLOPT_TIMEOUT => $timeout,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_MAXREDIRS => 0,
            CURLOPT_PROTOCOLS => CURLPROTO_HTTP | CURLPROTO_HTTPS,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
            CURLOPT_RESOLVE => [$resolveEntry],
            CURLOPT_HEADERFUNCTION => static function ($curl, string $headerLine) use (&$respHeaders): int {
                $len = strlen($headerLine);
                $parts = explode(':', $headerLine, 2);
                if (count($parts) === 2) {
                    $respHeaders[strtolower(trim($parts[0]))] = trim($parts[1]);
                }
                return $len;
            },
            CURLOPT_WRITEFUNCTION => static function ($curl, string $chunk) use (&$respBody, &$truncated, $maxBytes): int {
                $remaining = $maxBytes - strlen($respBody);
                if ($remaining <= 0) {
                    $truncated = true;
                    return 0;
                }
                if (strlen($chunk) > $remaining) {
                    $respBody .= substr($chunk, 0, $remaining);
                    $truncated = true;
                    return 0;
                }
                $respBody .= $chunk;
                return strlen($chunk);
            },
        ]);

        if ($cleanMethod === 'HEAD') {
            curl_setopt($ch, CURLOPT_NOBODY, true);
        } elseif (isset($options['body']) && is_string($options['body'])) {
            curl_setopt($ch, CURLOPT_POSTFIELDS, $options['body']);
        }

        $ok = curl_exec($ch);
        $errno = curl_errno($ch);
        $err = curl_error($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);

        if ($ok === false && !($truncated && $errno === CURLE_WRITE_ERROR)) {
            throw new \RuntimeException('Outbound HTTP request failed: ' . ($err !== '' ? $err : 'error ' . $errno));
        }

        return [
            'status' => $status,
            'headers' => $respHeaders,
            'body' => $respBody,
            'truncated' => $truncated,
        ];
    }

    /**
     * Reads a server-configured named secret alias without exposing raw keys in plugin settings.
     * Checks `config.php` `plugins.plugin_secrets[$alias]` first, then `PAPIHOST_PLUGIN_SECRET_<ALIAS>` env var.
     */
    public function getSecret(string $alias): ?string
    {
        if (!$this->hasCapability('secret_ref')) {
            throw new \RuntimeException(sprintf("Plugin '%s' must declare 'secret_ref' capability to read secret references.", $this->slug));
        }
        $clean = trim($alias);
        if ($clean === '' || preg_match('/^[A-Za-z0-9][A-Za-z0-9_.-]{1,63}$/', $clean) !== 1) {
            throw new \InvalidArgumentException('Invalid secret alias format.');
        }

        $pluginsCfg = is_array($this->config['plugins'] ?? null) ? $this->config['plugins'] : [];
        $secrets = is_array($pluginsCfg['plugin_secrets'] ?? null) ? $pluginsCfg['plugin_secrets'] : [];
        if (isset($secrets[$clean]) && is_string($secrets[$clean]) && trim($secrets[$clean]) !== '') {
            return trim($secrets[$clean]);
        }

        $envKey = 'PAPIHOST_PLUGIN_SECRET_' . strtoupper((string) preg_replace('/[^A-Za-z0-9]+/', '_', $clean));
        $envVal = getenv($envKey);
        if (is_string($envVal) && trim($envVal) !== '') {
            return trim($envVal);
        }

        return null;
    }

    /**
     * @param array<string, mixed> $details
     */
    public function log(string $message, array $details = []): void
    {
        $this->store->appendEvent($this->slug, 'plugin_log', 'plugin:' . $this->slug, [
            'message' => mb_substr($message, 0, 400),
            'details' => $details,
        ]);
    }

    /**
     * @return array<string, array<int, callable>>
     */
    public function getRegisteredHooks(): array
    {
        return $this->hooks;
    }

    /**
     * @return array<int, array{method: string, path: string, public: bool, handler: callable}>
     */
    public function getRegisteredRoutes(): array
    {
        return $this->routes;
    }

    /**
     * @return array<string, array{name: string, description: string, inputSchema: array<string, mixed>, read_only: bool, handler: callable}>
     */
    public function getRegisteredMcpTools(): array
    {
        return $this->mcpTools;
    }

    private function assertStorageCapability(): void
    {
        if (!$this->hasCapability('storage')) {
            throw new \RuntimeException(sprintf("Plugin '%s' must declare 'storage' capability to access KV storage.", $this->slug));
        }
    }
}
