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
    private function __construct()
    {
    }

    public const SCHEMA_VERSION = '1.0';
    /** @var string[] */
    public const SUPPORTED_SCHEMA_VERSIONS = ['1.0', '1.1', '1.2'];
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
    public const RESERVED_SITE_MOUNT_PREFIXES = [
        '/_forms',
        '/_plugins',
        '/_heartbeat',
        '/mcp',
        '/workspace',
        '/forms-builder',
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
        'storage_mariadb',
        'domain_zip_manifest',
        'cache_purge_path',
        'mail_send',
        'http_outbound',
        'secret_ref',
        'site_app',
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
        'plugin.upgraded',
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
        if (!in_array($schemaVersion, self::SUPPORTED_SCHEMA_VERSIONS, true)) {
            $errors[] = sprintf("schema_version must be one of: %s.", implode(', ', self::SUPPORTED_SCHEMA_VERSIONS));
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

        // Optional Site App (`plugin_site`) block
        $normalizedSite = null;
        if (array_key_exists('site', $raw) && $raw['site'] !== null) {
            if (!is_array($raw['site']) || array_is_list($raw['site'])) {
                $errors[] = 'site must be an object when provided.';
            } else {
                $rawSite = $raw['site'];
                $rawDocroot = str_replace('\\', '/', trim((string) ($rawSite['docroot'] ?? '')));
                $docroot = trim($rawDocroot, '/');
                if (
                    $docroot === ''
                    || strlen($docroot) > 120
                    || str_contains($docroot, '..')
                    || str_contains($docroot, "\0")
                    || preg_match('/^[A-Za-z0-9._\/-]+$/', $docroot) !== 1
                ) {
                    $errors[] = 'site.docroot must be a non-empty relative folder path inside the archive (e.g., "site" or "dist").';
                } else {
                    foreach (explode('/', $docroot) as $seg) {
                        if ($seg === '' || $seg === '.' || $seg === '..' || str_starts_with($seg, '.') || $seg === '__MACOSX') {
                            $errors[] = sprintf("site.docroot contains unsafe folder segment '%s'.", $seg);
                            break;
                        }
                    }
                    if ($entry === $docroot || str_starts_with($entry, $docroot . '/')) {
                        $errors[] = sprintf("entry '%s' must reside outside site.docroot '%s' so PHP code is never served as a static asset.", $entry, $docroot);
                    }
                }

                $mountPrefix = array_key_exists('mount_prefix', $rawSite)
                    ? trim((string) $rawSite['mount_prefix'])
                    : '/api';
                if ($mountPrefix !== '') {
                    $mountPrefix = '/' . trim($mountPrefix, '/');
                    if (preg_match('/^\/[a-z0-9][a-z0-9_-]{0,47}$/', $mountPrefix) !== 1) {
                        $errors[] = 'site.mount_prefix must be empty or a safe single path segment like "/api" or "/app-api".';
                    } elseif (in_array(strtolower($mountPrefix), self::RESERVED_SITE_MOUNT_PREFIXES, true) || str_starts_with($mountPrefix, '/_')) {
                        $errors[] = sprintf("site.mount_prefix '%s' conflicts with a reserved PapiHost platform prefix.", $mountPrefix);
                    }
                }

                $isolatedStorage = strtolower(trim((string) ($rawSite['isolated_storage'] ?? 'per_domain')));
                if (!in_array($isolatedStorage, ['per_domain', 'shared'], true)) {
                    $errors[] = 'site.isolated_storage must be "per_domain" or "shared".';
                }

                $cacheablePaths = [];
                $rawCacheable = $rawSite['cacheable_paths'] ?? ['/assets/*'];
                if (!is_array($rawCacheable)) {
                    $errors[] = 'site.cacheable_paths must be an array of URL path patterns.';
                } else {
                    if (count($rawCacheable) > 20) {
                        $errors[] = 'site.cacheable_paths must not exceed 20 entries.';
                    }
                    foreach ($rawCacheable as $idx => $pat) {
                        $p = trim((string) $pat);
                        if ($p === '' || !str_starts_with($p, '/') || str_contains($p, '..') || preg_match('/^\/[A-Za-z0-9\/_.*-]{0,120}$/', $p) !== 1) {
                            $errors[] = sprintf("site.cacheable_paths[%d] '%s' is invalid.", $idx, $p);
                        } else {
                            $cacheablePaths[] = $p;
                        }
                    }
                }

                $dynamicPaths = [];
                $defaultDynamic = $mountPrefix !== '' ? [$mountPrefix . '/*'] : [];
                $rawDynamic = array_key_exists('dynamic_paths', $rawSite) ? $rawSite['dynamic_paths'] : $defaultDynamic;
                if (!is_array($rawDynamic)) {
                    $errors[] = 'site.dynamic_paths must be an array of URL path patterns.';
                } else {
                    if (count($rawDynamic) > 20) {
                        $errors[] = 'site.dynamic_paths must not exceed 20 entries.';
                    }
                    foreach ($rawDynamic as $idx => $pat) {
                        $p = trim((string) $pat);
                        if ($p === '' || !str_starts_with($p, '/') || str_contains($p, '..') || preg_match('/^\/[A-Za-z0-9\/_.*-]{0,120}$/', $p) !== 1) {
                            $errors[] = sprintf("site.dynamic_paths[%d] '%s' is invalid.", $idx, $p);
                        } else {
                            $dynamicPaths[] = $p;
                        }
                    }
                }

                if (!in_array('site_app', $capabilities, true)) {
                    $warnings[] = 'site block declared without site_app capability; add "site_app" to capabilities for clarity.';
                }

                $normalizedSite = [
                    'docroot' => $docroot,
                    'spa_fallback' => (bool) ($rawSite['spa_fallback'] ?? false),
                    'mount_prefix' => $mountPrefix,
                    'dynamic_fallback' => (bool) ($rawSite['dynamic_fallback'] ?? false),
                    'cache_html' => (bool) ($rawSite['cache_html'] ?? false),
                    'cacheable_paths' => $cacheablePaths,
                    'dynamic_paths' => $dynamicPaths,
                    'isolated_storage' => $isolatedStorage,
                    'safe_mode_static_fallback' => (bool) ($rawSite['safe_mode_static_fallback'] ?? false),
                ];
            }
        }

        // Optional managed PSR-4 autoload block (`schema_version >= 1.2` recommended)
        $normalizedAutoload = null;
        if (array_key_exists('autoload', $raw) && $raw['autoload'] !== null) {
            if (!is_array($raw['autoload']) || array_is_list($raw['autoload'])) {
                $errors[] = 'autoload must be an object when provided.';
            } else {
                $rawPsr4 = $raw['autoload']['psr-4'] ?? null;
                if (!is_array($rawPsr4) || ($rawPsr4 !== [] && array_is_list($rawPsr4))) {
                    $errors[] = 'autoload.psr-4 must be an object mapping namespace prefixes to relative directories.';
                } elseif (count($rawPsr4) > 8) {
                    $errors[] = 'autoload.psr-4 must not declare more than 8 namespace mappings.';
                } else {
                    $normalizedPsr4 = [];
                    $slugValid = preg_match(self::SLUG_REGEX, $slug) === 1;
                    $expectedPrefix = $slugValid ? PluginAutoloader::expectedNamespacePrefix($slug) : 'PapiHostPlugin\\<Slug>\\';
                    foreach ($rawPsr4 as $nsPrefix => $rawDir) {
                        $cleanPrefix = ltrim(trim((string) $nsPrefix), '\\');
                        if (!str_ends_with($cleanPrefix, '\\')) {
                            $errors[] = sprintf("autoload.psr-4 key '%s' must end with a trailing backslash ('\\').", $cleanPrefix);
                            continue;
                        }
                        if ($slugValid && !PluginAutoloader::isValidNamespacePrefixForSlug($slug, $cleanPrefix)) {
                            $errors[] = sprintf(
                                "autoload.psr-4 prefix '%s' must be scoped under '%s'.",
                                $cleanPrefix,
                                $expectedPrefix
                            );
                            continue;
                        }
                        if (!is_string($rawDir)) {
                            $errors[] = sprintf("autoload.psr-4['%s'] directory must be a relative string path.", $cleanPrefix);
                            continue;
                        }
                        $relDir = trim(str_replace('\\', '/', trim($rawDir)), '/');
                        if (
                            $relDir === ''
                            || strlen($relDir) > 120
                            || str_contains($relDir, '..')
                            || str_contains($relDir, "\0")
                            || preg_match('/^[A-Za-z0-9._\/-]+$/', $relDir) !== 1
                        ) {
                            $errors[] = sprintf(
                                "autoload.psr-4['%s'] must be a non-empty safe relative directory (e.g. 'src/').",
                                $cleanPrefix
                            );
                            continue;
                        }
                        $badSeg = false;
                        foreach (explode('/', $relDir) as $seg) {
                            if ($seg === '' || $seg === '.' || $seg === '..' || str_starts_with($seg, '.') || $seg === '__MACOSX') {
                                $errors[] = sprintf("autoload.psr-4['%s'] contains unsafe path segment '%s'.", $cleanPrefix, $seg);
                                $badSeg = true;
                                break;
                            }
                        }
                        if ($badSeg) {
                            continue;
                        }
                        if ($normalizedSite !== null) {
                            $siteDocroot = (string) ($normalizedSite['docroot'] ?? '');
                            if (
                                $siteDocroot !== ''
                                && (
                                    $relDir === $siteDocroot
                                    || str_starts_with($relDir, $siteDocroot . '/')
                                    || str_starts_with($siteDocroot, $relDir . '/')
                                )
                            ) {
                                $errors[] = sprintf(
                                    "autoload.psr-4['%s'] directory '%s' must not overlap with site.docroot '%s'.",
                                    $cleanPrefix,
                                    $relDir,
                                    $siteDocroot
                                );
                                continue;
                            }
                        }
                        $normalizedPsr4[$cleanPrefix] = $relDir . '/';
                    }
                    if ($normalizedPsr4 !== []) {
                        $normalizedAutoload = ['psr-4' => $normalizedPsr4];
                        if ($schemaVersion === '1.0' || $schemaVersion === '1.1') {
                            $warnings[] = 'Prefer schema_version "1.2" when declaring autoload.psr-4 mappings.';
                        }
                    }
                }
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
            'schema_version' => $schemaVersion,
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
        if ($normalizedSite !== null) {
            $normalized['site'] = $normalizedSite;
        }
        if ($normalizedAutoload !== null) {
            $normalized['autoload'] = $normalizedAutoload;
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
            'schema_version' => '1.2',
            'supported_schema_versions' => self::SUPPORTED_SCHEMA_VERSIONS,
            'slug_regex' => '^[a-z0-9][a-z0-9-]{1,47}$',
            'reserved_slugs' => self::RESERVED_SLUGS,
            'reserved_site_mount_prefixes' => self::RESERVED_SITE_MOUNT_PREFIXES,
            'capabilities' => self::ALLOWED_CAPABILITIES,
            'hooks' => self::ALLOWED_HOOKS,
            'http_methods' => self::ALLOWED_HTTP_METHODS,
            'setting_types' => self::ALLOWED_SETTING_TYPES,
            'route_prefix' => '/_plugins/<slug><path>',
            'site_mount_default' => '/api',
            'mcp_tool_prefix' => 'plugin_<slug_underscored>_<action>',
            'autoload_namespace_root' => PluginAutoloader::NAMESPACE_ROOT,
            'autoload_prefix_pattern' => 'PapiHostPlugin\\<PascalSlug>\\',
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
