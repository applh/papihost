# PapiHost Plugin System Best Practices

Running third-party or custom PHP code on shared hosting carries real security and availability risks. Follow these operational and plugin-authoring best practices to keep your PapiHost deployments fast, predictable, and secure.

---

## 1. Operational Security Best Practices (Admins)

### Install Disabled First, Inspect, Boot-Test, Then Enable
Never install and immediately activate an unverified archive on a live production host. Follow the four-step lifecycle (supported identically in the Admin Console and MCP `manage-plugin-lifecycle` prompt):
1. **Stage / Fetch** (`plugins.zip.stage` or `plugins.zip.fetch_url`)
2. **Inspect** (`plugins.zip.inspect`) — review the manifest capabilities, file tree, SHA-256 digest, and static PHP scanner findings.
3. **Install Disabled & Boot-Test** (`plugins.install` with `enable: false`, followed by `plugins.test`).
4. **Configure & Enable** (`plugins.settings.set`, then `plugins.enable`).

### Pin Releases, Verify SHA-256 Checksums, and Enforce Ed25519 Signatures
- When installing from GitHub, GitLab, Bitbucket, or Codeberg, **pin an immutable release tag** (e.g., `v1.2.0`) or commit SHA instead of a moving branch like `main`.
- Supply the `sha256` parameter for automated CI/CD or MCP installs so tampered archives are rejected before extraction.
- For production hosts, generate an Ed25519 signing keypair with `php php-src/bin/plugin_sign.php keygen`, store the private key exclusively in CI/CD secrets, register only the 32-byte public key in `config.php` (`plugins.signing.trusted_public_keys`), and set `plugins.signing.require_signature = true`.

### Use Named Server-Side Git Credential Profiles for Private Repositories
- Never paste raw GitHub/GitLab PATs into browser forms, MCP tool arguments, or URLs (`https://token@github.com/...`).
- Define named profiles in `config/config.php` (`plugins.git_credentials`) backed by `getenv('PAPIHOST_GIT_TOKEN')` with strict `allowed_hosts`, and pass only `credential_id` during install.

### Roll Out Safely with Per-Domain Scoping & Canary Overrides
- On multi-domain hosts, install a new plugin with `domain_scope_mode: "allowlist"` targeting a staging or canary domain first (`papihost_plugins_set_domain_scope`).
- Use `plugin_domain_overrides` to customize banners, CSP headers, or redirect rules per domain without duplicating plugin installs.

### Restrict Remote Fetch & Registry Hosts in Production
In `php-src/config/config.php`:
- Set `'allowed_zip_hosts' => ['github.com', 'api.github.com', 'codeload.github.com', 'objects.githubusercontent.com']` (or your own release domain) if you only install from trusted providers.
- Restrict `'allowed_registry_hosts'` to the exact HTTPS origins hosting your curated `registry.json` (`papihost.plugin_registry/v1`) feeds.
- Set `'allow_url_install' => false` on locked-down hosts where only signed direct ZIP uploads should be permitted.
- Keep `'block_high_risk_php' => true` enabled in production.

### Know Your Recovery Switches
- **Version Rollback**: Because every version is extracted into its own immutable folder (`storage/plugins/installed/<slug>/<version>/`), `plugins.rollback` switches back to the previous version in milliseconds without re-uploading.
- **Circuit Breaker**: Keep `max_runtime_errors` at `3`–`5` so a throwing plugin auto-disables itself instead of breaking every page load.
- **Emergency `safe_mode`**: If a plugin causes a subtle issue or memory spike, set `'plugins' => ['safe_mode' => true]` in `config/config.php` (via FTP/SSH or file editor). All plugin execution halts immediately while admin APIs and `/mcp` remain operational.

---

## 2. Plugin Authoring Best Practices (Developers)

### Request Least-Privilege Capabilities
Only declare the capabilities your plugin genuinely uses in `plugin.json`:
- Adding headers? Only `["http_headers", "hooks"]`.
- Injecting HTML banners or analytics tags? Only `["front_site_inject", "hooks"]`.
- Persisting small plugin state? Add `"storage"` and use `$ctx->kvGet()` / `$ctx->kvSet()` instead of writing directly to disk.
- Exposing custom routes? Keep `"public": false` unless anonymous browser visitors genuinely need unauthenticated access (such as a health check or public webhook receiver).

### Write Clean, Side-Effect-Free Entry Files
Your `entry` file (default `plugin.php`) should:
- Declare `declare(strict_types=1);`.
- Return a single closure `return static function (\PapiHost\Plugins\PluginContext $ctx): void { ... };`.
- **Never** call `echo`, `print`, `header()`, `http_response_code()`, `exit`, or `die` at top-level or inside hooks. Always return modified arrays/strings from hook callbacks and return structured response arrays from route handlers.
- Avoid defining global functions or global classes without a unique namespace (e.g., `namespace MyOrg\MyPlugin;`) so two plugins never collide in PHP's shared symbol table.

### Keep Request-Path Hooks Fast
Shared hosting often has strict PHP worker and CPU limits:
- Do **not** perform outbound HTTP calls (`curl_exec`, `file_get_contents('https://...')`) inside `front_site.before_render` or `front_site.html_filter`—that stalls every public visitor request.
- Read configuration via `$ctx->getSetting('key', $default)` (already loaded in memory) and keep KV reads minimal on the hot path.
- Escape all user- or setting-derived strings with `htmlspecialchars($str, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8')` before injecting HTML in `front_site.html_filter`.

### Design Well-Behaved Custom MCP Tools
- Always prefix tool names with `plugin_<slug_underscored>_` (e.g. `plugin_seo_redirects_list`).
- Mark read-only query tools with `'read_only' => true` in both `plugin.json` and `$ctx->registerMcpTool(...)` so they continue working even when a host is placed in `read_only` mode.
- Validate all incoming `$args` explicitly, return deterministic JSON-serializable arrays, and keep payloads concise for LLM context windows.

### Organize Multi-File Plugins with Managed PSR-4 Autoloading (Schema v1.2)
Instead of writing manual `require_once` chains or calling `spl_autoload_register()`, declare `schema_version: "1.2"` and an `autoload.psr-4` block in `plugin.json`:
- Scope every namespace prefix strictly under `PapiHostPlugin\<PascalSlug>\` (e.g. slug `my-shop` -> `"PapiHostPlugin\\MyShop\\": "src/"`).
- For reusable Site Apps that may run two pinned versions simultaneously on different domains, use versioned sub-namespaces (e.g. `PapiHostPlugin\MyShop\V2\`) to prevent class name collisions across versions.
- Keep `src/` strictly outside `site.docroot`, and interact with host storage, mail, HTTP, and caching exclusively through `PapiHost\Plugins\PluginContext` (never import internal `PapiHost\*` core classes or `Reflection*` APIs, which trigger high-severity scanner findings).

### Minimal Reference Entry File

```php
<?php
declare(strict_types=1);

use PapiHost\Plugins\PluginContext;

return static function (PluginContext $ctx): void {
    $ctx->on('http.response_headers', static function (array $headers) use ($ctx): array {
        if ($ctx->getSetting('enabled', true)) {
            $headers['X-Powered-By-Plugin'] = $ctx->slug() . '/' . $ctx->version();
        }
        return $headers;
    });
};
```

---

## 3. Site App (`plugin_site`) Best Practices

Deploying a plugin ZIP directly to a domain combines static hosting speed with PHP APIs and SQLite state. Follow these rules to keep Site Apps fast, isolated, and safe to upgrade on shared hosting:

### Enforce Strict Static/PHP Separation
- Place all static assets (`index.html`, CSS, JS, images, fonts) inside a dedicated subfolder declared in `site.docroot` (for example `"site"` or `"site/dist"`).
- Keep `plugin.json`, `plugin.php` (`entry`), and any helper PHP classes strictly **outside** `site.docroot`. PapiHost rejects archives that contain `.php`, `.phtml`, `.phar`, `.htaccess`, `.env`, or hidden dotfiles inside `site.docroot` (except declarative `.papihost/forms/<id>.json` files).
- Never rely on standard `zip_site` mode to run PHP—`zip_site` is permanently static-only.

### Keep Tier-1 Apache Caching Coherent
- Leave `site.cache_html` set to `false` unless your HTML shell is 100% static and identical for every visitor.
- Put fingerprinted static bundles under `/assets/*` (listed in `site.cacheable_paths`) so Apache serves them at `0 ms` PHP overhead.
- Never attempt to cache authenticated or mutating API responses—PapiHost automatically forces `Cache-Control: no-store` on `site.mount_prefix` (`/api/*`) and dynamic `front_site.not_found` fallback responses.
- Choose a clean `mount_prefix` (default `/api`) that never collides with reserved platform prefixes (`/_forms`, `/_plugins`, `/mcp`, `/workspace`, `/forms-builder`).

### Isolate State Per Domain & Write Idempotent Migrations
- Keep `site.isolated_storage` set to `"per_domain"` (default) so each bound domain receives its own `storage/domains/<host>/data/<slug>.sqlite` database and `__dom:<host>:*` KV namespace. Use `"shared"` only when intentionally sharing a single dataset across multiple domains.
- Handle schema creation and additive `ALTER TABLE` upgrades idempotently inside `plugin.installed` and `plugin.upgraded` hooks (or on first connection). PapiHost automatically writes up to 2 `.sqlite.bak.<timestamp>` snapshots before `plugin.upgraded` fires.
- Pin SemVer versions on staging domains first (`domains.plugin_site.bind` with `plugin_version: "2.0.0"`), verify `/api/*` health and UI behavior, and use `domains.plugin_site.rollback` for instant atomic recovery if an upgrade misbehaves.
- Decide explicitly whether `safe_mode_static_fallback` should be `false` (strict `503` when `safe_mode` or circuit breaker trips—recommended for interactive apps) or `true` (serve static shell while `/api/*` returns `503`—useful for mostly-static marketing sites with small API widgets).
