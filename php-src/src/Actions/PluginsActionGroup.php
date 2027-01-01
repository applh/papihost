<?php
declare(strict_types=1);

namespace PapiHost\Actions;

use PapiHost\Core\ServiceContainer;

/**
 * Domain action and MCP tool module for the ZIP Plugin Ecosystem
 * (plugins.* / papihost_plugins_*).
 */
final class PluginsActionGroup implements ActionGroupInterface
{
    public function domain(): string
    {
        return 'plugins';
    }

    public function restActionPrefixes(): array
    {
        return ['plugins.'];
    }

    public function mcpToolPrefixes(): array
    {
        return ['papihost_plugins_'];
    }

    public function writeActions(): array
    {
        return [
            'plugins.zip.stage',
            'plugins.zip.fetch_url',
            'plugins.install',
            'plugins.enable',
            'plugins.disable',
            'plugins.settings.set',
            'plugins.rollback',
            'plugins.uninstall',
            'plugins.scope.set',
        ];
    }

    public function rootAdminOnlyTools(): array
    {
        return [
            'papihost_plugins_capabilities',
            'papihost_plugins_list',
            'papihost_plugins_get',
            'papihost_plugins_zip_stage',
            'papihost_plugins_zip_fetch_url',
            'papihost_plugins_zip_inspect',
            'papihost_plugins_install',
            'papihost_plugins_enable',
            'papihost_plugins_disable',
            'papihost_plugins_set_settings',
            'papihost_plugins_rollback',
            'papihost_plugins_uninstall',
            'papihost_plugins_events',
            'papihost_plugins_test',
            'papihost_plugins_set_domain_scope',
            'papihost_plugins_registry_list',
            'papihost_plugins_check_updates',
        ];
    }

    public function memberAllowedTools(): array
    {
        return [
            'papihost_plugins_schema',
            'papihost_plugins_validate',
        ];
    }

    public function dispatchRest(string $action, array $body, ServiceContainer $services): ?array
    {
        return match ($action) {
            'plugins.schema' => $services->plugins()->getSchema(),

            'plugins.capabilities' => $services->plugins()->getCapabilities(),

            'plugins.validate' => $services->plugins()->validateManifest($body),

            'plugins.list' => $services->plugins()->listPlugins([
                'status' => (string) ($body['status'] ?? $_GET['status'] ?? 'all'),
                'search' => (string) ($body['search'] ?? $_GET['search'] ?? ''),
            ]),

            'plugins.get' => $services->plugins()->getPlugin(
                (string) ($body['slug'] ?? $_GET['slug'] ?? '')
            ),

            'plugins.zip.stage' => $services->plugins()->stageZipChunk($body),

            'plugins.zip.fetch_url' => $services->plugins()->fetchZipFromUrl($body),

            'plugins.zip.inspect' => $services->plugins()->inspectZip($body),

            'plugins.install' => $services->plugins()->installPlugin(
                $body,
                (string) ($body['actor'] ?? 'admin')
            ),

            'plugins.enable' => $services->plugins()->enablePlugin(
                (string) ($body['slug'] ?? ''),
                (string) ($body['actor'] ?? 'admin')
            ),

            'plugins.disable' => $services->plugins()->disablePlugin(
                (string) ($body['slug'] ?? ''),
                (string) ($body['actor'] ?? 'admin')
            ),

            'plugins.settings.set' => $services->plugins()->updateSettings(
                (string) ($body['slug'] ?? ''),
                is_array($body['settings'] ?? null) ? $body['settings'] : [],
                (string) ($body['actor'] ?? 'admin')
            ),

            'plugins.rollback' => $services->plugins()->rollbackPlugin(
                (string) ($body['slug'] ?? ''),
                (string) ($body['actor'] ?? 'admin')
            ),

            'plugins.uninstall' => $services->plugins()->uninstallPlugin(
                (string) ($body['slug'] ?? ''),
                (bool) ($body['purge_data'] ?? false),
                (string) ($body['actor'] ?? 'admin')
            ),

            'plugins.events' => $services->plugins()->listEvents([
                'slug' => isset($body['slug']) && is_string($body['slug'])
                    ? (string) $body['slug']
                    : (isset($_GET['slug']) && is_string($_GET['slug']) ? (string) $_GET['slug'] : null),
                'limit' => (int) ($body['limit'] ?? $_GET['limit'] ?? 50),
            ]),

            'plugins.test' => $services->plugins()->testPlugin(
                (string) ($body['slug'] ?? $_GET['slug'] ?? '')
            ),

            'plugins.scope.set' => $services->plugins()->setDomainScope(
                $body,
                (string) ($body['actor'] ?? 'admin')
            ),

            'plugins.registry.list' => $services->plugins()->listRegistry([
                'registry_url' => (string) ($body['registry_url'] ?? $_GET['registry_url'] ?? ''),
                'search' => (string) ($body['search'] ?? $_GET['search'] ?? ''),
                'category' => (string) ($body['category'] ?? $_GET['category'] ?? ''),
                'refresh' => (bool) ($body['refresh'] ?? false),
            ]),

            'plugins.updates.check' => $services->plugins()->checkUpdates([
                'registry_url' => (string) ($body['registry_url'] ?? $_GET['registry_url'] ?? ''),
            ]),

            'plugins.mcp.tools' => [
                'ok' => true,
                'tools' => $services->pluginRuntime()->listActiveMcpTools(),
            ],

            'plugins.mcp.call' => $services->pluginRuntime()->callMcpTool(
                (string) ($body['tool_name'] ?? $body['name'] ?? ''),
                is_array($body['arguments'] ?? null) ? $body['arguments'] : [],
                $services->security()->isReadOnly()
            ),

            default => null,
        };
    }

    public function mapMcpTool(string $toolName, array $args, string $actor): ?array
    {
        return match ($toolName) {
            'papihost_plugins_schema' => ['action' => 'plugins.schema', 'payload' => []],
            'papihost_plugins_capabilities' => ['action' => 'plugins.capabilities', 'payload' => []],
            'papihost_plugins_validate' => ['action' => 'plugins.validate', 'payload' => $args],
            'papihost_plugins_list' => ['action' => 'plugins.list', 'payload' => $args],
            'papihost_plugins_get' => ['action' => 'plugins.get', 'payload' => ['slug' => (string) ($args['slug'] ?? '')]],
            'papihost_plugins_zip_stage' => ['action' => 'plugins.zip.stage', 'payload' => $args],
            'papihost_plugins_zip_fetch_url' => ['action' => 'plugins.zip.fetch_url', 'payload' => $args],
            'papihost_plugins_zip_inspect' => ['action' => 'plugins.zip.inspect', 'payload' => $args],
            'papihost_plugins_install' => [
                'action' => 'plugins.install',
                'payload' => array_merge($args, ['actor' => $actor]),
            ],
            'papihost_plugins_enable' => [
                'action' => 'plugins.enable',
                'payload' => ['slug' => (string) ($args['slug'] ?? ''), 'actor' => $actor],
            ],
            'papihost_plugins_disable' => [
                'action' => 'plugins.disable',
                'payload' => ['slug' => (string) ($args['slug'] ?? ''), 'actor' => $actor],
            ],
            'papihost_plugins_set_settings' => [
                'action' => 'plugins.settings.set',
                'payload' => [
                    'slug' => (string) ($args['slug'] ?? ''),
                    'settings' => is_array($args['settings'] ?? null) ? $args['settings'] : [],
                    'actor' => $actor,
                ],
            ],
            'papihost_plugins_rollback' => [
                'action' => 'plugins.rollback',
                'payload' => ['slug' => (string) ($args['slug'] ?? ''), 'actor' => $actor],
            ],
            'papihost_plugins_uninstall' => [
                'action' => 'plugins.uninstall',
                'payload' => [
                    'slug' => (string) ($args['slug'] ?? ''),
                    'purge_data' => (bool) ($args['purge_data'] ?? false),
                    'actor' => $actor,
                ],
            ],
            'papihost_plugins_events' => ['action' => 'plugins.events', 'payload' => $args],
            'papihost_plugins_test' => ['action' => 'plugins.test', 'payload' => ['slug' => (string) ($args['slug'] ?? '')]],
            'papihost_plugins_set_domain_scope' => [
                'action' => 'plugins.scope.set',
                'payload' => array_merge($args, ['actor' => $actor]),
            ],
            'papihost_plugins_registry_list' => ['action' => 'plugins.registry.list', 'payload' => $args],
            'papihost_plugins_check_updates' => ['action' => 'plugins.updates.check', 'payload' => $args],
            default => null,
        };
    }

    public function mcpToolSpecs(): array
    {
        return [
            ToolSpec::def('papihost_plugins_schema', 'Return the PapiHost Plugin Manifest v1.0 schema metadata, capabilities, supported hook names, and starter plugin.json template.'),
            ToolSpec::def('papihost_plugins_capabilities', '[root_admin only] Inspect plugin runtime limits, safe_mode status, allowed remote ZIP hosts, and static PHP scanner enforcement.'),
            ToolSpec::def('papihost_plugins_validate', 'Validate a candidate plugin.json v1.0 manifest and optionally run the static PHP security scanner on plugin.php source code.', [
                'manifest' => ['type' => 'object', 'description' => 'plugin.json object to validate (provide manifest or manifest_json).'],
                'manifest_json' => ['type' => 'string', 'description' => 'Raw plugin.json string to validate.'],
                'php_code' => ['type' => 'string', 'description' => 'Optional plugin.php source code to scan for restricted PHP primitives.'],
            ]),
            ToolSpec::def('papihost_plugins_list', '[root_admin only] List installed ZIP plugins, versions, enabled state, safe_mode flag, and active plugin-registered MCP tools.', [
                'status' => ['type' => 'string', 'enum' => ['all', 'enabled', 'disabled']],
                'search' => ['type' => 'string', 'description' => 'Optional slug, name, or description filter.'],
            ]),
            ToolSpec::def('papihost_plugins_get', '[root_admin only] Fetch detailed manifest, settings, scan report, and recent lifecycle events for a single installed plugin.', [
                'slug' => ['type' => 'string', 'description' => 'Installed plugin slug.'],
            ], ['slug']),
            ToolSpec::def('papihost_plugins_zip_stage', '[root_admin only] Stage a sequential base64 chunk of a plugin ZIP archive outside public/ (storage/plugins/_staging/) before inspecting or installing.', [
                'upload_id' => ['type' => 'string', 'description' => 'Staged upload ID (pzip_...); omit on chunk_index 0 to allocate a new ID.'],
                'chunk_index' => ['type' => 'integer', 'description' => 'Zero-based chunk index.'],
                'total_chunks' => ['type' => 'integer', 'description' => 'Total chunk count.'],
                'chunk_base64' => ['type' => 'string', 'description' => 'Base64-encoded chunk bytes.'],
                'sha256' => ['type' => 'string', 'description' => 'Optional expected 64-char hex SHA-256 digest verified on the final chunk.'],
            ], ['chunk_index', 'total_chunks', 'chunk_base64']),
            ToolSpec::def('papihost_plugins_zip_fetch_url', '[root_admin only] Safely download a plugin ZIP from a direct HTTPS .zip URL or Git repository (GitHub, GitLab, Bitbucket, Codeberg) into private staging and inspect it, with optional server-side Git credential profile and Ed25519 signature verification.', [
                'url' => ['type' => 'string', 'description' => 'Direct HTTPS .zip URL or Git repository URL.'],
                'ref' => ['type' => 'string', 'description' => 'Optional Git branch, tag, or commit ref override.'],
                'subpath' => ['type' => 'string', 'description' => 'Optional monorepo subfolder containing plugin.json.'],
                'sha256' => ['type' => 'string', 'description' => 'Optional expected 64-char hex SHA-256 checksum.'],
                'credential_id' => ['type' => 'string', 'description' => 'Optional named server-side Git credential profile from plugins.git_credentials (never pass raw tokens).'],
                'signature' => ['type' => 'string', 'description' => 'Optional detached Ed25519 signature (base64 or 128-char hex) verified against plugins.signing.trusted_public_keys.'],
                'signature_key_id' => ['type' => 'string', 'description' => 'Optional trusted public key ID hint for Ed25519 verification.'],
            ], ['url']),
            ToolSpec::def('papihost_plugins_zip_inspect', '[root_admin only] Inspect a staged plugin ZIP archive (manifest validation, file list, SHA-256, Zip Slip checks, and static PHP security scan) without installing.', [
                'upload_id' => ['type' => 'string', 'description' => 'Staged upload ID (pzip_...).'],
                'subpath' => ['type' => 'string', 'description' => 'Optional monorepo subfolder inside the archive.'],
            ], ['upload_id']),
            ToolSpec::def('papihost_plugins_install', '[root_admin only] Install or upgrade a plugin from upload_id, inline zip_base64, direct HTTPS .zip url, or git_url (supports dry_run, activate: false, named Git credential_id, and Ed25519 signature verification).', [
                'upload_id' => ['type' => 'string', 'description' => 'Staged upload ID from papihost_plugins_zip_stage or fetch_url.'],
                'zip_base64' => ['type' => 'string', 'description' => 'Inline base64-encoded plugin ZIP archive.'],
                'url' => ['type' => 'string', 'description' => 'Direct HTTPS .zip URL.'],
                'git_url' => ['type' => 'string', 'description' => 'Git repository URL (GitHub, GitLab, Bitbucket, Codeberg).'],
                'ref' => ['type' => 'string', 'description' => 'Optional Git branch, tag, or commit ref.'],
                'subpath' => ['type' => 'string', 'description' => 'Optional monorepo subfolder containing plugin.json.'],
                'sha256' => ['type' => 'string', 'description' => 'Optional expected 64-char hex SHA-256 checksum.'],
                'credential_id' => ['type' => 'string', 'description' => 'Optional named server-side Git credential profile from plugins.git_credentials.'],
                'signature' => ['type' => 'string', 'description' => 'Optional detached Ed25519 signature (base64 or hex) verified against trusted_public_keys.'],
                'signature_key_id' => ['type' => 'string', 'description' => 'Optional trusted public key ID hint.'],
                'activate' => ['type' => 'boolean', 'description' => 'Enable immediately after install (default false — install disabled first).'],
                'dry_run' => ['type' => 'boolean', 'description' => 'Validate and scan without extracting or modifying SQLite.'],
            ]),
            ToolSpec::def('papihost_plugins_enable', '[root_admin only] Verify boot health and enable an installed plugin so its hooks, routes, and custom MCP tools become active.', [
                'slug' => ['type' => 'string', 'description' => 'Installed plugin slug.'],
            ], ['slug']),
            ToolSpec::def('papihost_plugins_disable', '[root_admin only] Disable an installed plugin immediately without removing its files or stored KV data.', [
                'slug' => ['type' => 'string', 'description' => 'Installed plugin slug.'],
            ], ['slug']),
            ToolSpec::def('papihost_plugins_set_settings', '[root_admin only] Validate and update JSON settings for an installed plugin against its settings_schema.', [
                'slug' => ['type' => 'string', 'description' => 'Installed plugin slug.'],
                'settings' => ['type' => 'object', 'description' => 'Settings key-value object matching the plugin settings_schema.'],
            ], ['slug', 'settings']),
            ToolSpec::def('papihost_plugins_rollback', '[root_admin only] Roll back an upgraded plugin to its previous installed version directory and invalidate OPcache.', [
                'slug' => ['type' => 'string', 'description' => 'Installed plugin slug.'],
            ], ['slug']),
            ToolSpec::def('papihost_plugins_uninstall', '[root_admin only] Remove an installed plugin, its extracted files, and optionally purge its isolated KV store data.', [
                'slug' => ['type' => 'string', 'description' => 'Installed plugin slug.'],
                'purge_data' => ['type' => 'boolean', 'description' => 'Also delete per-plugin KV store records (default false).'],
            ], ['slug']),
            ToolSpec::def('papihost_plugins_events', '[root_admin only] Read recent plugin lifecycle, security, and runtime circuit-breaker audit events from plugins.sqlite.', [
                'slug' => ['type' => 'string', 'description' => 'Optional plugin slug filter.'],
                'limit' => ['type' => 'integer', 'description' => 'Maximum events to return (default 50).'],
            ]),
            ToolSpec::def('papihost_plugins_test', '[root_admin only] Run a non-destructive boot diagnostic test on an installed plugin and list its registered hooks, /_plugins routes, and MCP tools.', [
                'slug' => ['type' => 'string', 'description' => 'Installed plugin slug.'],
            ], ['slug']),
            ToolSpec::def('papihost_plugins_set_domain_scope', '[root_admin only] Configure host-wide vs allowlisted domain scope and/or per-domain enablement and settings overrides for an installed plugin.', [
                'slug' => ['type' => 'string', 'description' => 'Installed plugin slug.'],
                'domain_scope_mode' => ['type' => 'string', 'enum' => ['all', 'allowlist'], 'description' => 'Whether the plugin applies to all hosted domains or only scoped_domains.'],
                'scoped_domains' => ['type' => 'array', 'items' => ['type' => 'string'], 'description' => 'List of hostnames when domain_scope_mode is allowlist.'],
                'domain' => ['type' => 'string', 'description' => 'Optional single domain hostname to create, update, or remove a per-domain override.'],
                'enabled' => ['type' => ['boolean', 'null'], 'description' => 'Per-domain override enablement (true = force enabled, false = force disabled, null = inherit host scope).'],
                'settings' => ['type' => 'object', 'description' => 'Optional per-domain settings override object merged on top of host settings.'],
                'remove' => ['type' => 'boolean', 'description' => 'Set true to remove the per-domain override for the specified domain.'],
            ], ['slug']),
            ToolSpec::def('papihost_plugins_registry_list', '[root_admin only] Fetch and validate static JSON plugin registry feeds (plugins.registries or explicit registry_url), annotated with installed status and SemVer update availability.', [
                'registry_url' => ['type' => 'string', 'description' => 'Optional HTTPS URL to a papihost.plugin_registry/v1 JSON feed (defaults to plugins.registries).'],
                'search' => ['type' => 'string', 'description' => 'Optional slug, name, description, or author search filter.'],
                'category' => ['type' => 'string', 'description' => 'Optional category filter (e.g. security, frontend, seo, observability).'],
                'refresh' => ['type' => 'boolean', 'description' => 'Bypass the 5-minute local registry feed cache.'],
            ]),
            ToolSpec::def('papihost_plugins_check_updates', '[root_admin only] Compare all installed plugins against configured static JSON registry feeds and report available SemVer updates, SHA-256 digests, and signature status.', [
                'registry_url' => ['type' => 'string', 'description' => 'Optional HTTPS registry.json feed URL override.'],
            ]),
        ];
    }
}
