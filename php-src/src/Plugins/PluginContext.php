<?php
declare(strict_types=1);

namespace PapiHost\Plugins;

/**
 * Capability-scoped runtime context passed into each plugin's entry callable.
 *
 * Enforces declared capabilities for hooks, routes, MCP tools, and isolated KV storage.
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

    /** @var array<string, array<int, callable>> */
    private array $hooks = [];
    /** @var array<int, array{method: string, path: string, public: bool, handler: callable}> */
    private array $routes = [];
    /** @var array<string, array{name: string, description: string, inputSchema: array<string, mixed>, read_only: bool, handler: callable}> */
    private array $mcpTools = [];

    /**
     * @param array<string, mixed> $manifest
     * @param array<string, mixed> $settings
     */
    public function __construct(
        string $slug,
        string $version,
        array $manifest,
        array $settings,
        PluginStore $store,
        ?string $currentDomain = null
    ) {
        $this->slug = $slug;
        $this->version = $version;
        $this->manifest = $manifest;
        $this->settings = $settings;
        $caps = is_array($manifest['capabilities'] ?? null) ? $manifest['capabilities'] : [];
        $this->capabilities = array_values(array_map(static fn($c): string => (string) $c, $caps));
        $this->store = $store;
        $this->currentDomain = $currentDomain;
    }

    /**
     * Returns a lightweight domain-scoped view of this context with merged domain settings.
     *
     * @param array<string, mixed> $mergedSettings
     */
    public function forDomain(?string $domain, array $mergedSettings): self
    {
        return new self(
            $this->slug,
            $this->version,
            $this->manifest,
            $mergedSettings,
            $this->store,
            $domain
        );
    }

    public function currentDomain(): ?string
    {
        return $this->currentDomain;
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
        $val = $this->store->kvGet($this->slug, $key);
        return $val === null ? $default : $val;
    }

    public function kvSet(string $key, mixed $value): void
    {
        $this->assertStorageCapability();
        $this->store->kvSet($this->slug, $key, $value);
    }

    public function kvDelete(string $key): void
    {
        $this->assertStorageCapability();
        $this->store->kvDelete($this->slug, $key);
    }

    /**
     * @return array<string, mixed>
     */
    public function kvList(string $prefix = ''): array
    {
        $this->assertStorageCapability();
        return $this->store->kvList($this->slug, $prefix);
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
