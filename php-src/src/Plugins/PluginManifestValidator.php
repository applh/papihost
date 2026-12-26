<?php
declare(strict_types=1);

namespace PapiHost\Plugins;

/**
 * Validates and normalizes PapiHost Plugin Manifest v1.0 (`plugin.json`).
 *
 * Enforces strict slug format, reserved slug exclusion, semver, allowlisted
 * capabilities/hooks, safe relative PHP entry path, plugin_<slug>_* MCP tool
 * namespacing, and typed settings sanitization.
 */
final class PluginManifestValidator
{
    public const SCHEMA_VERSION = '1.0';
    public const SLUG_REGEX = '/^[a-z0-9][a-z0-9-]{1,47}$/';
    public const SEMVER_REGEX = '/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/';

    /** @var string[] */
    public const RESERVED_SLUGS = [
        'core',
        'system',
        'admin',
        'mcp',
        'api',
        'health',
        'plugins',
        '_staging',
        '_backups',
    ];

    /** @var string[] */
    public const ALLOWED_CAPABILITIES = [
        'http_headers',
        'http_routes',
        'front_site_inject',
        'hooks',
        'mcp_tools',
        'storage',
        'storage_sqlite',
        'domain_zip_manifest',
        'cache_purge_path',
        'mail_send',
        'http_outbound',
        'secret_ref',
    ];

    /** @var string[] */
    public const ALLOWED_HOOKS = [
        'http.response_headers',
        'front_site.before_render',
        'front_site.after_render',
        'front_site.html_filter',
        'front_site.not_found',
        'seo.sitemap_urls',
        'seo.robots_txt',
        'cron.tick',
        'plugin.installed',
        'plugin.enabled',
        'plugin.disabled',
        'plugin.uninstalled',
        'plugin.settings_updated',
        'domain.published',
        'form.before_submit',
        'form.submitted',
    ];

    /** @var string[] */
    public const ALLOWED_HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'ANY'];

    /** @var string[] */
    public const ALLOWED_SETTING_TYPES = ['string', 'boolean', 'number', 'select', 'json'];

    /**
     * @param mixed $raw
     * @return array{ok: bool, errors: string[], warnings: string[], normalized: ?array<string, mixed>}
     */
    public static function validate(mixed $raw): array
    {
        $errors = [];
        $warnings = [];

        if (!is_array($raw) || array_is_list($raw)) {
            return [
                'ok' => false,
                'errors' => ['Manifest must be a JSON object.'],
                'warnings' => [],
                'normalized' => null,
            ];
        }

        $schemaVersion = trim((string) ($raw['schema_version'] ?? ''));
        if ($schemaVersion !== self::SCHEMA_VERSION) {
            $errors[] = sprintf("schema_version must equal '%s'.", self::SCHEMA_VERSION);
        }

        $slug = strtolower(trim((string) ($raw['slug'] ?? '')));
        if (preg_match(self::SLUG_REGEX, $slug) !== 1) {
            $errors[] = 'slug must be 2-48 lowercase alphanumeric characters or hyphens (matching ^[a-z0-9][a-z0-9-]{1,47}$).';
        } elseif (in_array($slug, self::RESERVED_SLUGS, true)) {
            $errors[] = sprintf("slug '%s' is reserved by the PapiHost core.", $slug);
        }

        $name = trim((string) ($raw['name'] ?? ''));
        if (strlen($name) < 2 || strlen($name) > 80) {
            $errors[] = 'name must be between 2 and 80 characters.';
        }

        $version = trim((string) ($raw['version'] ?? ''));
        if (preg_match(self::SEMVER_REGEX, $version) !== 1) {
            $errors[] = 'version must be a valid semantic version (e.g., 1.0.0).';
        }

        $description = trim((string) ($raw['description'] ?? ''));
        if (strlen($description) > 500) {
            $errors[] = 'description must not exceed 500 characters.';
        }

        $author = trim((string) ($raw['author'] ?? 'Unknown'));
        if (strlen($author) > 120) {
            $errors[] = 'author must not exceed 120 characters.';
        }

        $license = isset($raw['license']) ? trim((string) $raw['license']) : 'MIT';
        if (strlen($license) > 64) {
            $errors[] = 'license must not exceed 64 characters.';
        }

        $homepage = isset($raw['homepage']) ? trim((string) $raw['homepage']) : '';
        if ($homepage !== '') {
            $parsedHome = parse_url($homepage);
            $homeScheme = strtolower((string) ($parsedHome['scheme'] ?? ''));
            if (!is_array($parsedHome) || ($homeScheme !== 'https' && $homeScheme !== 'http')) {
                $errors[] = 'homepage must be a valid http:// or https:// URL.';
            }
        }

        $minPhp = trim((string) ($raw['min_php'] ?? '8.1'));
        if (preg_match('/^\d+\.\d+(?:\.\d+)?$/', $minPhp) !== 1) {
            $errors[] = 'min_php must be a valid PHP version (e.g., 8.1).';
        }

        $minPapiHost = trim((string) ($raw['min_papihost'] ?? '1.0.0'));
        if ($minPapiHost !== '' && preg_match(self::SEMVER_REGEX, $minPapiHost) !== 1) {
            $errors[] = 'min_papihost must be a valid semantic version.';
        }

        $entry = str_replace('\\', '/', trim((string) ($raw['entry'] ?? 'plugin.php')));
        $entry = ltrim($entry, './');
        if (
            $entry === ''
            || str_starts_with($entry, '/')
            || str_contains($entry, '..')
            || preg_match('/^[A-Za-z0-9_\/.-]+\.php$/', $entry) !== 1
        ) {
            $errors[] = 'entry must be a safe relative .php file path inside the archive (e.g., plugin.php).';
        }

        // Capabilities
        $capabilities = [];
        $rawCaps = $raw['capabilities'] ?? [];
        if (!is_array($rawCaps)) {
            $errors[] = 'capabilities must be an array of strings.';
        } else {
            foreach ($rawCaps as $cap) {
                $c = trim((string) $cap);
                if (!in_array($c, self::ALLOWED_CAPABILITIES, true)) {
                    $errors[] = sprintf("Unknown capability '%s'.", $c);
                } elseif (!in_array($c, $capabilities, true)) {
                    $capabilities[] = $c;
                }
            }
        }

        // Hooks
        $hooks = [];
        $rawHooks = $raw['hooks'] ?? [];
        if (!is_array($rawHooks)) {
            $errors[] = 'hooks must be an array of hook names.';
        } else {
            foreach ($rawHooks as $hook) {
                $h = trim((string) $hook);
                if (!in_array($h, self::ALLOWED_HOOKS, true)) {
                    $errors[] = sprintf("Unknown hook '%s'.", $h);
                } elseif (!in_array($h, $hooks, true)) {
                    $hooks[] = $h;
                }
            }
        }

        // Routes
        $routes = [];
        $rawRoutes = $raw['routes'] ?? [];
        if (!is_array($rawRoutes)) {
            $errors[] = 'routes must be an array of route descriptors.';
        } else {
            if (count($rawRoutes) > 20) {
                $errors[] = 'routes must not declare more than 20 endpoints.';
            }
            foreach ($rawRoutes as $idx => $route) {
                if (!is_array($route)) {
                    $errors[] = sprintf('routes[%d] must be an object.', $idx);
                    continue;
                }
                $method = strtoupper(trim((string) ($route['method'] ?? 'GET')));
                if (!in_array($method, self::ALLOWED_HTTP_METHODS, true)) {
                    $errors[] = sprintf("routes[%d].method '%s' is invalid.", $idx, $method);
                }
                $path = trim((string) ($route['path'] ?? ''));
                if ($path === '' || !str_starts_with($path, '/') || str_contains($path, '..') || preg_match('/^\/[A-Za-z0-9\/_.-]{0,120}$/', $path) !== 1) {
                    $errors[] = sprintf("routes[%d].path '%s' must start with '/' and use safe URL characters.", $idx, $path);
                }
                $routes[] = [
                    'method' => $method,
                    'path' => $path,
                    'description' => trim((string) ($route['description'] ?? '')),
                    'public' => (bool) ($route['public'] ?? false),
                ];
            }
            if ($routes !== [] && !in_array('http_routes', $capabilities, true)) {
                $warnings[] = 'routes declared without http_routes capability; routes will not be mounted until http_routes is declared.';
            }
        }

        // MCP Tools
        $mcpTools = [];
        $rawMcp = $raw['mcp_tools'] ?? [];
        $expectedPrefix = 'plugin_' . str_replace('-', '_', $slug) . '_';
        if (!is_array($rawMcp)) {
            $errors[] = 'mcp_tools must be an array of tool descriptors.';
        } else {
            if (count($rawMcp) > 20) {
                $errors[] = 'mcp_tools must not declare more than 20 tools.';
            }
            foreach ($rawMcp as $idx => $tool) {
                if (!is_array($tool)) {
                    $errors[] = sprintf('mcp_tools[%d] must be an object.', $idx);
                    continue;
                }
                $toolName = trim((string) ($tool['name'] ?? ''));
                $toolDesc = trim((string) ($tool['description'] ?? ''));
                if ($slug !== '' && !str_starts_with($toolName, $expectedPrefix)) {
                    $errors[] = sprintf("mcp_tools[%d].name '%s' must start with '%s'.", $idx, $toolName, $expectedPrefix);
                } elseif (preg_match('/^plugin_[a-z0-9_]{3,80}$/', $toolName) !== 1) {
                    $errors[] = sprintf("mcp_tools[%d].name '%s' must contain only lowercase letters, numbers, and underscores.", $idx, $toolName);
                }
                if (strlen($toolDesc) < 4 || strlen($toolDesc) > 400) {
                    $errors[] = sprintf('mcp_tools[%d].description must be between 4 and 400 characters.', $idx);
                }
                $mcpTools[] = [
                    'name' => $toolName,
                    'description' => $toolDesc,
                    'read_only' => array_key_exists('read_only', $tool) ? (bool) $tool['read_only'] : true,
                ];
            }
            if ($mcpTools !== [] && !in_array('mcp_tools', $capabilities, true)) {
                $warnings[] = 'mcp_tools declared without mcp_tools capability.';
            }
        }

        // Settings Schema
        $settingsSchema = [];
        $rawSchema = $raw['settings_schema'] ?? [];
        if (!is_array($rawSchema)) {
            $errors[] = 'settings_schema must be an array of field definitions.';
        } else {
            $seenKeys = [];
            foreach ($rawSchema as $idx => $field) {
                if (!is_array($field)) {
                    $errors[] = sprintf('settings_schema[%d] must be an object.', $idx);
                    continue;
                }
                $key = trim((string) ($field['key'] ?? ''));
                $label = trim((string) ($field['label'] ?? $key));
                $type = trim((string) ($field['type'] ?? 'string'));
                if (preg_match('/^[a-z][a-z0-9_]{1,47}$/', $key) !== 1) {
                    $errors[] = sprintf("settings_schema[%d].key '%s' must be lowercase snake_case.", $idx, $key);
                } elseif (isset($seenKeys[$key])) {
                    $errors[] = sprintf("Duplicate settings_schema key '%s'.", $key);
                }
                $seenKeys[$key] = true;

                if (!in_array($type, self::ALLOWED_SETTING_TYPES, true)) {
                    $errors[] = sprintf("settings_schema[%d].type '%s' is not supported.", $idx, $type);
                }

                $entryDef = [
                    'key' => $key,
                    'label' => $label,
                    'type' => $type,
                    'description' => trim((string) ($field['description'] ?? '')),
                    'required' => (bool) ($field['required'] ?? false),
                ];
                if (array_key_exists('default', $field)) {
                    $entryDef['default'] = $field['default'];
                }
                if ($type === 'select') {
                    $opts = is_array($field['options'] ?? null)
                        ? array_values(array_map(static fn($v): string => (string) $v, $field['options']))
                        : [];
                    if ($opts === []) {
                        $errors[] = sprintf("settings_schema[%d] of type 'select' must define non-empty options.", $idx);
                    }
                    $entryDef['options'] = $opts;
                }
                $settingsSchema[] = $entryDef;
            }
        }

        $defaultSettings = [];
        foreach ($settingsSchema as $field) {
            if (array_key_exists('default', $field)) {
                $defaultSettings[$field['key']] = $field['default'];
            }
        }
        if (is_array($raw['default_settings'] ?? null)) {
            foreach ($raw['default_settings'] as $k => $v) {
                $defaultSettings[(string) $k] = $v;
            }
        }

        if ($errors !== []) {
            return [
                'ok' => false,
                'errors' => $errors,
                'warnings' => $warnings,
                'normalized' => null,
            ];
        }

        $normalized = [
            'schema_version' => self::SCHEMA_VERSION,
            'slug' => $slug,
            'name' => $name,
            'version' => $version,
            'description' => $description,
            'author' => $author,
            'license' => $license,
            'min_php' => $minPhp,
            'min_papihost' => $minPapiHost,
            'entry' => $entry,
            'capabilities' => $capabilities,
            'hooks' => $hooks,
            'routes' => $routes,
            'mcp_tools' => $mcpTools,
            'settings_schema' => $settingsSchema,
            'default_settings' => $defaultSettings,
        ];
        if ($homepage !== '') {
            $normalized['homepage'] = $homepage;
        }

        return [
            'ok' => true,
            'errors' => [],
            'warnings' => $warnings,
            'normalized' => $normalized,
        ];
    }

    /**
     * Sanitizes candidate settings against the manifest's settings_schema.
     *
     * @param array<string, mixed> $manifest
     * @param array<string, mixed> $incoming
     * @return array<string, mixed>
     */
    public static function sanitizeSettings(array $manifest, array $incoming): array
    {
        $schema = is_array($manifest['settings_schema'] ?? null) ? $manifest['settings_schema'] : [];
        $defaults = is_array($manifest['default_settings'] ?? null) ? $manifest['default_settings'] : [];
        $clean = $defaults;

        if ($schema === []) {
            foreach ($incoming as $k => $v) {
                $key = trim((string) $k);
                if (preg_match('/^[a-z][a-z0-9_]{1,47}$/', $key) === 1) {
                    $clean[$key] = $v;
                }
            }
            return $clean;
        }

        $byKey = [];
        foreach ($schema as $field) {
            if (is_array($field) && isset($field['key'])) {
                $byKey[(string) $field['key']] = $field;
            }
        }

        foreach ($byKey as $key => $field) {
            $hasValue = array_key_exists($key, $incoming);
            if (!$hasValue) {
                if (array_key_exists('default', $field) && !array_key_exists($key, $clean)) {
                    $clean[$key] = $field['default'];
                }
                continue;
            }

            $val = $incoming[$key];
            $type = (string) ($field['type'] ?? 'string');

            if ($type === 'boolean') {
                $clean[$key] = filter_var($val, FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE) ?? (bool) $val;
            } elseif ($type === 'number') {
                if (!is_numeric($val)) {
                    throw new \InvalidArgumentException(sprintf("Setting '%s' must be numeric.", $key));
                }
                $clean[$key] = str_contains((string) $val, '.') ? (float) $val : (int) $val;
            } elseif ($type === 'select') {
                $strVal = (string) $val;
                $opts = is_array($field['options'] ?? null) ? $field['options'] : [];
                if ($opts !== [] && !in_array($strVal, $opts, true)) {
                    throw new \InvalidArgumentException(sprintf("Setting '%s' must be one of: %s.", $key, implode(', ', $opts)));
                }
                $clean[$key] = $strVal;
            } elseif ($type === 'json') {
                if (is_string($val)) {
                    $decoded = json_decode($val, true);
                    if (json_last_error() !== JSON_ERROR_NONE) {
                        throw new \InvalidArgumentException(sprintf("Setting '%s' must be valid JSON.", $key));
                    }
                    $clean[$key] = $decoded;
                } elseif (is_array($val)) {
                    $clean[$key] = $val;
                } else {
                    throw new \InvalidArgumentException(sprintf("Setting '%s' must be a JSON object/array.", $key));
                }
            } else {
                $clean[$key] = mb_substr((string) $val, 0, 4000);
            }
        }

        return $clean;
    }

    /**
     * Returns schema metadata and a starter plugin.json template.
     *
     * @return array<string, mixed>
     */
    public static function getSchemaMetadata(): array
    {
        return [
            'schema_version' => self::SCHEMA_VERSION,
            'slug_regex' => '^[a-z0-9][a-z0-9-]{1,47}$',
            'reserved_slugs' => self::RESERVED_SLUGS,
            'capabilities' => self::ALLOWED_CAPABILITIES,
            'hooks' => self::ALLOWED_HOOKS,
            'http_methods' => self::ALLOWED_HTTP_METHODS,
            'setting_types' => self::ALLOWED_SETTING_TYPES,
            'route_prefix' => '/_plugins/<slug><path>',
            'mcp_tool_prefix' => 'plugin_<slug_underscored>_<action>',
            'starter_manifest' => [
                'schema_version' => self::SCHEMA_VERSION,
                'slug' => 'custom-headers',
                'name' => 'Custom Headers',
                'version' => '1.0.0',
                'description' => 'Adds configurable HTTP headers and a diagnostic status endpoint.',
                'author' => 'Your Team',
                'license' => 'MIT',
                'min_php' => '8.1',
                'min_papihost' => '1.0.0',
                'entry' => 'plugin.php',
                'capabilities' => ['http_headers', 'http_routes', 'hooks'],
                'hooks' => ['http.response_headers'],
                'routes' => [
                    [
                        'method' => 'GET',
                        'path' => '/status',
                        'description' => 'Returns active plugin status and configured header policy.',
                        'public' => true,
                    ],
                ],
                'mcp_tools' => [],
                'settings_schema' => [
                    [
                        'key' => 'powered_by',
                        'label' => 'X-Site-Badge Header',
                        'type' => 'string',
                        'default' => 'PapiHost-Plugin',
                    ],
                ],
                'default_settings' => [
                    'powered_by' => 'PapiHost-Plugin',
                ],
            ],
        ];
    }
}
