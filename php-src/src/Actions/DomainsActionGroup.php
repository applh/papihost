<?php
declare(strict_types=1);

namespace PapiHost\Actions;

use PapiHost\Core\ServiceContainer;
use PapiHost\Forms\FormSchemaValidator;

/**
 * Domain action and MCP tool module for Multi-Domain Hosting (single_html,
 * proxy, zip_site, plugin_site) and Domain Forms (domains.*, domains.forms.* /
 * papihost_domains_*, papihost_forms_*).
 */
final class DomainsActionGroup implements ActionGroupInterface
{
    public function domain(): string
    {
        return 'domains';
    }

    public function restActionPrefixes(): array
    {
        return ['domains.'];
    }

    public function mcpToolPrefixes(): array
    {
        return ['papihost_domains_', 'papihost_forms_'];
    }

    public function writeActions(): array
    {
        return [
            'domains.upsert',
            'domains.delete',
            'domains.html.set',
            'domains.cache.purge',
            'domains.zip.stage',
            'domains.zip.fetch_url',
            'domains.zip.publish',
            'domains.zip.docroot',
            'domains.plugin_site.deploy',
            'domains.plugin_site.bind',
            'domains.plugin_site.rollback',
            'domains.forms.upsert',
            'domains.forms.delete',
            'domains.forms.sync',
        ];
    }

    public function rootAdminOnlyTools(): array
    {
        return [
            'papihost_domains_list',
            'papihost_domains_get',
            'papihost_domains_upsert',
            'papihost_domains_delete',
            'papihost_domains_get_html',
            'papihost_domains_set_html',
            'papihost_domains_purge_cache',
            'papihost_domains_test_proxy',
            'papihost_domains_zip_stage',
            'papihost_domains_zip_fetch_url',
            'papihost_domains_zip_inspect',
            'papihost_domains_zip_publish',
            'papihost_domains_zip_set_docroot',
            'papihost_domains_plugin_site_deploy',
            'papihost_domains_plugin_site_bind',
            'papihost_domains_plugin_site_rollback',
            'papihost_forms_capabilities',
            'papihost_forms_list',
            'papihost_forms_get',
            'papihost_forms_upsert',
            'papihost_forms_delete',
            'papihost_forms_sync',
            'papihost_forms_submissions',
        ];
    }

    public function memberAllowedTools(): array
    {
        return [
            'papihost_forms_schema',
            'papihost_forms_validate',
        ];
    }

    public function dispatchRest(string $action, array $body, ServiceContainer $services): ?array
    {
        return match ($action) {
            // --- Multi-Domain Management (Root Admin) ---
            'domains.list' => $services->domains()->listDomains(
                (string) ($body['search'] ?? $_GET['search'] ?? ''),
                (string) ($body['mode'] ?? $_GET['mode'] ?? '')
            ),

            'domains.get' => $services->domains()->getDomain(
                (string) ($body['host'] ?? $_GET['host'] ?? ''),
                (bool) ($body['include_html'] ?? false)
            ),

            'domains.upsert' => $services->domains()->upsertDomain($body),

            'domains.delete' => $services->domains()->deleteDomain(
                (string) ($body['host'] ?? '')
            ),

            'domains.html.get' => $services->domains()->getHtml(
                (string) ($body['host'] ?? $_GET['host'] ?? '')
            ),

            'domains.html.set' => $services->domains()->setHtml(
                (string) ($body['host'] ?? ''),
                (string) ($body['html'] ?? '')
            ),

            'domains.cache.purge' => $services->domains()->purgeCache(
                (string) ($body['host'] ?? '')
            ),

            'domains.test_proxy' => $this->handleTestProxy($body, $services),

            'domains.zip.stage' => $services->domains()->stageZip($body),

            'domains.zip.fetch_url' => $services->domains()->fetchZipFromUrl(
                (string) ($body['url'] ?? ''),
                isset($body['branch']) && is_string($body['branch']) ? (string) $body['branch'] : null,
                isset($body['sha256']) && is_string($body['sha256']) ? (string) $body['sha256'] : null
            ),

            'domains.zip.inspect' => $services->domains()->inspectZip(
                isset($body['upload_id']) && is_string($body['upload_id'])
                    ? (string) $body['upload_id']
                    : (isset($_GET['upload_id']) && is_string($_GET['upload_id']) ? (string) $_GET['upload_id'] : null),
                isset($body['host']) && is_string($body['host'])
                    ? (string) $body['host']
                    : (isset($_GET['host']) && is_string($_GET['host']) ? (string) $_GET['host'] : null),
                isset($body['zip_docroot']) && is_string($body['zip_docroot'])
                    ? (string) $body['zip_docroot']
                    : null
            ),

            'domains.zip.publish' => $services->domains()->publishZip($body),

            'domains.zip.docroot' => $services->domains()->setZipDocroot(
                (string) ($body['host'] ?? ''),
                (string) ($body['zip_docroot'] ?? ''),
                array_key_exists('zip_spa_fallback', $body) ? (bool) $body['zip_spa_fallback'] : null
            ),

            'domains.plugin_site.deploy' => $services->plugins()->deploySiteAppToDomain(
                $body,
                $services->domains(),
                (string) ($body['actor'] ?? 'admin')
            ),

            'domains.plugin_site.bind' => $services->domains()->bindPluginSite(
                $body,
                $services->plugins(),
                (string) ($body['actor'] ?? 'admin')
            ),

            'domains.plugin_site.rollback' => $services->domains()->rollbackPluginSite(
                (string) ($body['host'] ?? ''),
                $services->plugins(),
                (string) ($body['actor'] ?? 'admin')
            ),

            // --- Domain Forms (JSON Schema v1, ZIP/Proxy Sync, Overrides & Submissions) ---
            'domains.forms.schema' => FormSchemaValidator::getSchemaMetadata(),

            'domains.forms.capabilities' => $services->forms()->getCapabilities(),

            'domains.forms.validate' => FormSchemaValidator::validate(
                is_array($body['spec'] ?? null)
                    ? $body['spec']
                    : (string) ($body['spec_json'] ?? $body['json'] ?? '')
            ),

            'domains.forms.list' => $services->forms()->listDomainForms(
                (string) ($body['host'] ?? $_GET['host'] ?? '')
            ),

            'domains.forms.get' => $services->forms()->getDomainForm(
                (string) ($body['host'] ?? $_GET['host'] ?? ''),
                (string) ($body['form_id'] ?? $_GET['form_id'] ?? '')
            ),

            'domains.forms.upsert' => $services->forms()->upsertDomainForm(
                (string) ($body['host'] ?? ''),
                is_array($body['spec'] ?? null)
                    ? $body['spec']
                    : (string) ($body['spec_json'] ?? $body['json'] ?? '')
            ),

            'domains.forms.delete' => $services->forms()->deleteDomainForm(
                (string) ($body['host'] ?? ''),
                (string) ($body['form_id'] ?? ''),
                (bool) ($body['include_synced'] ?? false)
            ),

            'domains.forms.sync' => $services->forms()->syncDomainForms(
                (string) ($body['host'] ?? ''),
                is_array($body['form_ids'] ?? null) ? array_values(array_map('strval', $body['form_ids'])) : []
            ),

            'domains.forms.submissions' => $services->forms()->listSubmissions(
                (string) ($body['host'] ?? $_GET['host'] ?? ''),
                (string) ($body['form_id'] ?? $_GET['form_id'] ?? ''),
                (int) ($body['limit'] ?? $_GET['limit'] ?? 50),
                (int) ($body['offset'] ?? $_GET['offset'] ?? 0)
            ),

            default => null,
        };
    }

    public function mapMcpTool(string $toolName, array $args, string $actor): ?array
    {
        return match ($toolName) {
            'papihost_domains_list' => [
                'action' => 'domains.list',
                'payload' => [
                    'search' => (string) ($args['search'] ?? ''),
                    'mode' => (string) ($args['mode'] ?? ''),
                ],
            ],
            'papihost_domains_get' => [
                'action' => 'domains.get',
                'payload' => [
                    'host' => (string) ($args['host'] ?? ''),
                    'include_html' => (bool) ($args['include_html'] ?? false),
                ],
            ],
            'papihost_domains_upsert' => ['action' => 'domains.upsert', 'payload' => $args],
            'papihost_domains_delete' => [
                'action' => 'domains.delete',
                'payload' => ['host' => (string) ($args['host'] ?? '')],
            ],
            'papihost_domains_get_html' => [
                'action' => 'domains.html.get',
                'payload' => ['host' => (string) ($args['host'] ?? '')],
            ],
            'papihost_domains_set_html' => [
                'action' => 'domains.html.set',
                'payload' => [
                    'host' => (string) ($args['host'] ?? ''),
                    'html' => (string) ($args['html'] ?? ''),
                ],
            ],
            'papihost_domains_purge_cache' => [
                'action' => 'domains.cache.purge',
                'payload' => ['host' => (string) ($args['host'] ?? '')],
            ],
            'papihost_domains_test_proxy' => ['action' => 'domains.test_proxy', 'payload' => $args],
            'papihost_domains_zip_stage' => ['action' => 'domains.zip.stage', 'payload' => $args],
            'papihost_domains_zip_fetch_url' => ['action' => 'domains.zip.fetch_url', 'payload' => $args],
            'papihost_domains_zip_inspect' => ['action' => 'domains.zip.inspect', 'payload' => $args],
            'papihost_domains_zip_publish' => ['action' => 'domains.zip.publish', 'payload' => $args],
            'papihost_domains_zip_set_docroot' => ['action' => 'domains.zip.docroot', 'payload' => $args],
            'papihost_domains_plugin_site_deploy' => [
                'action' => 'domains.plugin_site.deploy',
                'payload' => array_merge($args, ['actor' => $actor]),
            ],
            'papihost_domains_plugin_site_bind' => [
                'action' => 'domains.plugin_site.bind',
                'payload' => array_merge($args, ['actor' => $actor]),
            ],
            'papihost_domains_plugin_site_rollback' => [
                'action' => 'domains.plugin_site.rollback',
                'payload' => ['host' => (string) ($args['host'] ?? ''), 'actor' => $actor],
            ],
            'papihost_forms_schema' => ['action' => 'domains.forms.schema', 'payload' => []],
            'papihost_forms_capabilities' => ['action' => 'domains.forms.capabilities', 'payload' => []],
            'papihost_forms_validate' => ['action' => 'domains.forms.validate', 'payload' => $args],
            'papihost_forms_list' => ['action' => 'domains.forms.list', 'payload' => ['host' => (string) ($args['host'] ?? '')]],
            'papihost_forms_get' => [
                'action' => 'domains.forms.get',
                'payload' => [
                    'host' => (string) ($args['host'] ?? ''),
                    'form_id' => (string) ($args['form_id'] ?? ''),
                ],
            ],
            'papihost_forms_upsert' => ['action' => 'domains.forms.upsert', 'payload' => $args],
            'papihost_forms_delete' => ['action' => 'domains.forms.delete', 'payload' => $args],
            'papihost_forms_sync' => ['action' => 'domains.forms.sync', 'payload' => $args],
            'papihost_forms_submissions' => ['action' => 'domains.forms.submissions', 'payload' => $args],
            default => null,
        };
    }

    public function mcpToolSpecs(): array
    {
        return [
            ToolSpec::def('papihost_domains_list', '[root_admin only] List dynamically managed multi-domain configurations served by this shared document root.', [
                'search' => ['type' => 'string', 'description' => 'Optional hostname, alias, docroot, plugin slug, source URL, or target URL filter.'],
                'mode' => ['type' => 'string', 'enum' => ['single_html', 'proxy', 'zip_site', 'plugin_site', '']],
            ]),
            ToolSpec::def('papihost_domains_get', '[root_admin only] Fetch configuration details (and optional HTML body) for a managed domain.', [
                'host' => ['type' => 'string', 'description' => 'Primary domain hostname (e.g. launch.example.com).'],
                'include_html' => ['type' => 'boolean', 'description' => 'Include raw HTML content when in single_html mode.'],
            ], ['host']),
            ToolSpec::def('papihost_domains_upsert', '[root_admin only] Create or update a managed domain in single_html, proxy, zip_site, or plugin_site mode, compile OPcache registry, and purge stale cache.', [
                'host' => ['type' => 'string', 'description' => 'Primary domain hostname.'],
                'mode' => ['type' => 'string', 'enum' => ['single_html', 'proxy', 'zip_site', 'plugin_site']],
                'enabled' => ['type' => 'boolean'],
                'aliases' => ['type' => 'array', 'items' => ['type' => 'string']],
                'canonical_redirect' => ['type' => 'boolean', 'description' => 'Redirect alias hostnames to primary host with 301.'],
                'cache_public' => ['type' => 'boolean'],
                'cache_ttl_sec' => ['type' => 'integer'],
                'seo_allow_bots' => ['type' => 'boolean'],
                'html' => ['type' => 'string', 'description' => 'Optional Single-HTML body to publish immediately in single_html mode.'],
                'proxy_target_url' => ['type' => 'string', 'description' => 'Validated https:// or http:// origin URL for proxy mode.'],
                'proxy_path_mode' => ['type' => 'string', 'enum' => ['passthrough', 'root_only']],
                'proxy_rewrite_redirects' => ['type' => 'boolean'],
                'proxy_timeout_sec' => ['type' => 'integer'],
                'proxy_max_bytes' => ['type' => 'integer'],
                'zip_spa_fallback' => ['type' => 'boolean', 'description' => 'Fallback extensionless 404 routes to <zip_docroot>/index.html in zip_site or plugin_site mode.'],
                'plugin_slug' => ['type' => 'string', 'description' => 'Installed Site App plugin slug (required in plugin_site mode).'],
                'plugin_version' => ['type' => 'string', 'description' => 'Pinned semantic version of the Site App plugin.'],
                'plugin_mount_prefix' => ['type' => 'string', 'description' => 'Clean domain API mount prefix (default /api).'],
                'plugin_dynamic_fallback' => ['type' => 'boolean', 'description' => 'Dispatch unmatched static paths to plugin front_site.not_found SSR handler.'],
                'plugin_cache_html' => ['type' => 'boolean', 'description' => 'Allow Tier-1 Apache caching of HTML pages (default false for dynamic Site Apps).'],
                'plugin_isolated_storage' => ['type' => 'string', 'enum' => ['per_domain', 'shared']],
                'plugin_safe_mode_static_fallback' => ['type' => 'boolean', 'description' => 'Serve static assets if plugins.safe_mode is active (default false -> 503).'],
                'notes' => ['type' => 'string'],
            ], ['host', 'mode']),
            ToolSpec::def('papihost_domains_delete', '[root_admin only] Delete a managed domain, remove its stored HTML and site.zip archive, purge its public cache, and recompile DomainRegistry.', [
                'host' => ['type' => 'string', 'description' => 'Primary domain hostname to remove.'],
            ], ['host']),
            ToolSpec::def('papihost_domains_get_html', '[root_admin only] Read the stored Single-HTML document for a managed domain.', [
                'host' => ['type' => 'string'],
            ], ['host']),
            ToolSpec::def('papihost_domains_set_html', '[root_admin only] Atomically update the Single-HTML document for a managed domain and purge cached files.', [
                'host' => ['type' => 'string'],
                'html' => ['type' => 'string'],
            ], ['host', 'html']),
            ToolSpec::def('papihost_domains_purge_cache', '[root_admin only] Purge cached public files for a specific managed domain (or all managed domains if host is omitted).', [
                'host' => ['type' => 'string', 'description' => 'Optional hostname; omit to purge all managed domains.'],
            ]),
            ToolSpec::def('papihost_domains_test_proxy', '[root_admin only] Run a safe outbound diagnostic probe against an upstream proxy URL (validating DNS, IP safety, status, and latency).', [
                'proxy_target_url' => ['type' => 'string', 'description' => 'Upstream http/https URL to probe.'],
                'host' => ['type' => 'string', 'description' => 'Optional existing proxy hostname to probe.'],
                'timeout_sec' => ['type' => 'integer', 'description' => 'Timeout in seconds (1-15).'],
            ]),
            ToolSpec::def('papihost_domains_zip_stage', '[root_admin only] Stage a sequential base64 chunk of a site ZIP archive outside public/ for inspection and publishing to a zip_site domain.', [
                'upload_id' => ['type' => 'string', 'description' => 'Staged upload ID (dzip_...); omit on chunk_index 0 to allocate a new ID.'],
                'chunk_index' => ['type' => 'integer', 'description' => 'Zero-based sequential chunk index.'],
                'total_chunks' => ['type' => 'integer', 'description' => 'Total number of chunks (1-200).'],
                'chunk_base64' => ['type' => 'string', 'description' => 'Base64-encoded chunk bytes.'],
                'sha256' => ['type' => 'string', 'description' => 'Optional expected 64-char hex SHA-256 checksum verified on the final chunk.'],
            ], ['chunk_index', 'total_chunks', 'chunk_base64']),
            ToolSpec::def('papihost_domains_zip_fetch_url', '[root_admin only] Safely download a site ZIP archive from a GitHub repository URL (repo, /tree/<branch>[/<folder>], or release ZIP) or any public HTTPS .zip URL into private staging and inspect its folder tree.', [
                'url' => ['type' => 'string', 'description' => 'Public HTTPS GitHub repository URL or direct .zip URL.'],
                'branch' => ['type' => 'string', 'description' => 'Optional GitHub branch, tag, or commit ref override.'],
                'sha256' => ['type' => 'string', 'description' => 'Optional expected 64-char hex SHA-256 digest of the downloaded archive.'],
            ], ['url']),
            ToolSpec::def('papihost_domains_zip_inspect', '[root_admin only] Inspect folders, candidate index.html document roots, file counts, and static-only security warnings inside a staged upload_id or already-published zip_site domain.', [
                'upload_id' => ['type' => 'string', 'description' => 'Completed staged upload ID (dzip_...).'],
                'host' => ['type' => 'string', 'description' => 'Existing zip_site hostname to inspect its published site.zip archive.'],
                'zip_docroot' => ['type' => 'string', 'description' => 'Optional relative folder inside the archive to inspect specifically.'],
            ]),
            ToolSpec::def('papihost_domains_zip_publish', '[root_admin only] Validate a selected folder as zip_docroot, atomically publish a staged ZIP archive to storage/domains/<host>/site.zip, update SQLite, purge public cache, and recompile OPcache DomainRegistry.', [
                'host' => ['type' => 'string', 'description' => 'Primary domain hostname (e.g. site.example.com).'],
                'upload_id' => ['type' => 'string', 'description' => 'Completed staged upload ID (dzip_...) returned by stage or fetch_url.'],
                'zip_docroot' => ['type' => 'string', 'description' => 'Relative folder inside the ZIP to serve as document root (empty string for archive root).'],
                'zip_spa_fallback' => ['type' => 'boolean', 'description' => 'Serve <zip_docroot>/index.html on extensionless 404 routes for SPAs.'],
                'enabled' => ['type' => 'boolean'],
                'aliases' => ['type' => 'array', 'items' => ['type' => 'string']],
                'canonical_redirect' => ['type' => 'boolean'],
                'cache_public' => ['type' => 'boolean'],
                'cache_ttl_sec' => ['type' => 'integer'],
                'seo_allow_bots' => ['type' => 'boolean'],
                'notes' => ['type' => 'string'],
            ], ['host', 'upload_id']),
            ToolSpec::def('papihost_domains_zip_set_docroot', '[root_admin only] Instantly switch the active zip_docroot folder (and/or zip_spa_fallback) on an existing zip_site domain without re-uploading site.zip, purging caches and recompiling DomainRegistry.', [
                'host' => ['type' => 'string', 'description' => 'Existing zip_site domain hostname.'],
                'zip_docroot' => ['type' => 'string', 'description' => 'New relative folder inside site.zip to serve as document root (empty string for archive root).'],
                'zip_spa_fallback' => ['type' => 'boolean', 'description' => 'Optional SPA fallback toggle update.'],
            ], ['host', 'zip_docroot']),
            ToolSpec::def('papihost_domains_plugin_site_deploy', '[root_admin only] Deploy a Site App plugin ZIP (upload_id, zip_base64, url, or git_url) directly to a managed domain in plugin_site mode with static-first ZIP serving, clean /api/* mount, per-domain SQLite isolation, and pre-upgrade snapshots.', [
                'host' => ['type' => 'string', 'description' => 'Primary domain hostname (e.g. app.example.com).'],
                'upload_id' => ['type' => 'string', 'description' => 'Staged plugin upload_id (pzip_...).'],
                'zip_base64' => ['type' => 'string', 'description' => 'Inline base64 Site App ZIP payload.'],
                'url' => ['type' => 'string', 'description' => 'Direct HTTPS .zip URL.'],
                'git_url' => ['type' => 'string', 'description' => 'Git repository URL (GitHub/GitLab/Bitbucket/Codeberg).'],
                'ref' => ['type' => 'string', 'description' => 'Optional Git branch or tag.'],
                'subpath' => ['type' => 'string', 'description' => 'Optional monorepo subfolder containing plugin.json.'],
                'sha256' => ['type' => 'string', 'description' => 'Optional expected 64-char hex SHA-256 digest.'],
                'signature' => ['type' => 'string', 'description' => 'Optional detached Ed25519 signature.'],
                'signature_key_id' => ['type' => 'string', 'description' => 'Optional trusted key ID hint.'],
                'activate' => ['type' => 'boolean', 'description' => 'Enable the installed plugin immediately (default true).'],
                'dry_run' => ['type' => 'boolean', 'description' => 'Inspect manifest, site.docroot, and PHP security scan without writing.'],
                'plugin_mount_prefix' => ['type' => 'string', 'description' => 'Optional override for manifest site.mount_prefix (default /api).'],
                'plugin_dynamic_fallback' => ['type' => 'boolean', 'description' => 'Optional override for manifest site.dynamic_fallback.'],
                'plugin_cache_html' => ['type' => 'boolean', 'description' => 'Optional override for manifest site.cache_html.'],
                'plugin_isolated_storage' => ['type' => 'string', 'enum' => ['per_domain', 'shared']],
                'plugin_safe_mode_static_fallback' => ['type' => 'boolean'],
                'aliases' => ['type' => 'array', 'items' => ['type' => 'string']],
                'canonical_redirect' => ['type' => 'boolean'],
                'cache_public' => ['type' => 'boolean'],
                'cache_ttl_sec' => ['type' => 'integer'],
                'seo_allow_bots' => ['type' => 'boolean'],
                'notes' => ['type' => 'string'],
            ], ['host']),
            ToolSpec::def('papihost_domains_plugin_site_bind', '[root_admin only] Bind a managed domain in plugin_site mode to an already-installed Site App plugin (and optional pinned semantic version) with isolated per-domain storage and pre-upgrade SQLite snapshots.', [
                'host' => ['type' => 'string', 'description' => 'Primary domain hostname.'],
                'plugin_slug' => ['type' => 'string', 'description' => 'Installed Site App plugin slug.'],
                'plugin_version' => ['type' => 'string', 'description' => 'Optional pinned semantic version (defaults to active_version).'],
                'plugin_mount_prefix' => ['type' => 'string'],
                'plugin_dynamic_fallback' => ['type' => 'boolean'],
                'plugin_cache_html' => ['type' => 'boolean'],
                'plugin_isolated_storage' => ['type' => 'string', 'enum' => ['per_domain', 'shared']],
                'plugin_safe_mode_static_fallback' => ['type' => 'boolean'],
                'zip_spa_fallback' => ['type' => 'boolean'],
                'enabled' => ['type' => 'boolean'],
                'aliases' => ['type' => 'array', 'items' => ['type' => 'string']],
                'canonical_redirect' => ['type' => 'boolean'],
                'cache_public' => ['type' => 'boolean'],
                'cache_ttl_sec' => ['type' => 'integer'],
                'seo_allow_bots' => ['type' => 'boolean'],
                'notes' => ['type' => 'string'],
            ], ['host', 'plugin_slug']),
            ToolSpec::def('papihost_domains_plugin_site_rollback', '[root_admin only] Atomically roll back a plugin_site domain to its previously pinned plugin version, purge public caches, and recompile DomainRegistry.', [
                'host' => ['type' => 'string', 'description' => 'Existing plugin_site domain hostname.'],
            ], ['host']),
            ToolSpec::def('papihost_forms_schema', 'Return the PapiHost Domain Form JSON Schema v1.0 metadata, supported field types, operators, action types, ZIP/proxy file path conventions, and a starter template.'),
            ToolSpec::def('papihost_forms_capabilities', '[root_admin only] Inspect configured email_aliases, webhook_aliases, rate-limit caps, and Form Builder mount path on this PHP host (never exposes raw recipient addresses or secrets).'),
            ToolSpec::def('papihost_forms_validate', 'Validate a candidate PapiHost Domain Form JSON v1.0 specification and return normalized JSON, stripped public projection, or detailed schema errors.', [
                'spec' => ['type' => 'object', 'description' => 'Form JSON object to validate (provide either spec or spec_json).'],
                'spec_json' => ['type' => 'string', 'description' => 'Raw JSON string to validate.'],
            ]),
            ToolSpec::def('papihost_forms_list', '[root_admin only] List all active forms for a managed domain across admin overrides, .papihost/forms/*.json inside site.zip, and synced proxy forms, including submission counts.', [
                'host' => ['type' => 'string', 'description' => 'Managed domain hostname.'],
            ], ['host']),
            ToolSpec::def('papihost_forms_get', '[root_admin only] Fetch a single domain form definition, its resolution source, public projection, and <papihost-form> HTML embed snippet.', [
                'host' => ['type' => 'string', 'description' => 'Managed domain hostname.'],
                'form_id' => ['type' => 'string', 'description' => 'Form slug identifier (e.g. contact).'],
            ], ['host', 'form_id']),
            ToolSpec::def('papihost_forms_upsert', '[root_admin only] Validate and atomically attach or override a Domain Form JSON specification on a managed domain (zip_site, proxy, or single_html) and purge stale public cache.', [
                'host' => ['type' => 'string', 'description' => 'Managed domain hostname.'],
                'spec' => ['type' => 'object', 'description' => 'Validated Domain Form JSON v1.0 object.'],
                'spec_json' => ['type' => 'string', 'description' => 'Alternative raw JSON string.'],
            ], ['host']),
            ToolSpec::def('papihost_forms_delete', '[root_admin only] Delete a stored form override (and optionally synced proxy form cache) from a managed domain.', [
                'host' => ['type' => 'string', 'description' => 'Managed domain hostname.'],
                'form_id' => ['type' => 'string', 'description' => 'Form slug identifier to remove.'],
                'include_synced' => ['type' => 'boolean', 'description' => 'Also remove synced proxy form cache (default false).'],
            ], ['host', 'form_id']),
            ToolSpec::def('papihost_forms_sync', '[root_admin only] Discover and validate .papihost/forms/*.json from site.zip (for zip_site) or fetch safely via ProxySecurityGuard from the upstream origin (for proxy domains).', [
                'host' => ['type' => 'string', 'description' => 'Managed domain hostname.'],
                'form_ids' => ['type' => 'array', 'items' => ['type' => 'string'], 'description' => 'Optional explicit form IDs to sync from a proxy origin if /.papihost/forms/index.json is absent.'],
            ], ['host']),
            ToolSpec::def('papihost_forms_submissions', '[root_admin only] Read paginated form submissions stored in a domain\'s isolated per-domain SQLite database (storage/domains/<host>/forms.sqlite).', [
                'host' => ['type' => 'string', 'description' => 'Managed domain hostname.'],
                'form_id' => ['type' => 'string', 'description' => 'Optional form_id filter.'],
                'limit' => ['type' => 'integer', 'description' => 'Maximum submissions to return (1-200, default 50).'],
                'offset' => ['type' => 'integer', 'description' => 'Pagination offset (default 0).'],
            ], ['host']),
        ];
    }

    /**
     * @param array<string, mixed> $body
     * @return array<string, mixed>
     */
    private function handleTestProxy(array $body, ServiceContainer $services): array
    {
        $dm = $services->domains();
        $targetUrl = trim((string) ($body['proxy_target_url'] ?? $body['url'] ?? ''));
        $host = trim((string) ($body['host'] ?? ''));
        if ($targetUrl === '' && $host !== '') {
            $existing = $dm->getDomain($host, false);
            $targetUrl = trim((string) ($existing['domain']['proxy_target_url'] ?? ''));
        }
        if ($targetUrl === '') {
            throw new \InvalidArgumentException('proxy_target_url (or a registered proxy host) is required.');
        }

        $blocked = array_keys($dm->registry()->all());
        if ($host !== '') {
            $blocked[] = strtolower($host);
        }
        $timeout = max(1, min(15, (int) ($body['timeout_sec'] ?? 8)));
        return $services->reverseProxy()->probeUpstream($targetUrl, $blocked, $timeout);
    }
}
