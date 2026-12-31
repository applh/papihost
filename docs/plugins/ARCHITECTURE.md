# PapiHost Plugin System Architecture

This document describes the internal architecture of the PapiHost PHP ZIP plugin engine (`php-src/src/Plugins/`), its integration with `FrontController` and `McpServer`, and its defense-in-depth security layers.

---

## 1. Module Architecture (`php-src/src/Plugins/`)

| Class | Responsibility |
| --- | --- |
| `PluginManifestValidator` | Static-only validator (`private __construct()`) checking `plugin.json` against Schema v1.0 / v1.1 / v1.2 (including optional `site` block, `site_app` capability, and `autoload.psr-4` slug-scoped mappings), normalizing slugs/semver/capabilities/hooks/settings_schema/routes/mcp_tools, and validating typed settings payloads. |
| `PluginAutoloader` | Managed zero-Composer PSR-4 autoloader for installed plugins. Enforces strict slug-scoped namespaces (`PapiHostPlugin\<PascalSlug>\` and optional versioned sub-namespaces like `V2\`), directory confinement via `realpath()` inside each plugin's immutable version folder, cross-plugin/version conflict detection, and clean `reset()` teardown. |
| `PluginSecurityScanner` | Static-only PHP `token_get_all()` lexer inspecting `.php` files before extraction/activation: blocks critical execution primitives (`eval`, `exec`, `shell_exec`, `system`, `passthru`, `proc_open`, `popen`, `pcntl_exec`, backticks, `create_function`, `dl`, `putenv`), flags high-risk bypasses (`unserialize`, `assert`, `call_user_func*`, dynamic variable/array calls, `Reflection*` APIs, and direct references to internal `PapiHost\*` symbols outside `PluginContext`), and warns on `curl_init`, `fsockopen`, and manual `spl_autoload_register`. |
| `PluginArchiveService` | Handles chunked base64 staging (`pzip_*`), SSRF-hardened IP-pinned HTTPS downloads via `ProxySecurityGuard::resolveAndValidatePublicIps()` + `CURLOPT_RESOLVE`, named server-side Git credential profiles (`plugins.git_credentials` with cross-host redirect header stripping), Git repository URL resolution (GitHub, GitLab, Bitbucket, Codeberg + `git_ref` + `subpath`), SHA-256 verification, Zip Slip / symlink / Zip Bomb protection, strict `site.docroot` static/PHP separation enforcement, immutable `site.zip` packing (1 inode), and atomic extraction. |
| `PluginSignatureVerifier` | Dual-mode Ed25519 detached archive signature verifier using PHP `ext-sodium` (`sodium_crypto_sign_verify_detached`). Permits unsigned archives when `require_signature=false` while rejecting invalid signatures; enforces valid signatures from `trusted_public_keys` when `require_signature=true`. |
| `PluginRegistryService` | Fetches and validates static JSON `papihost.plugin_registry/v1` feeds over SSRF-hardened IP-pinned HTTPS (`ProxySecurityGuard::resolveAndValidatePublicIps()`, 1 MB size cap, 5-minute disk cache) and compares latest versions against `PluginStore` via `version_compare()` for SemVer update checks. |
| `PluginStore` | SQLite persistence layer (`storage/data/plugins.sqlite`) using `Core\SqliteConnectionFactory::ensureColumns()` and `Cache\SafePath::sanitizeHost()` to store installed plugin metadata, signature status, domain scoping (`domain_scope_mode`, `scoped_domains_json`), per-domain overrides (`plugin_domain_overrides`), settings, version history, audit/error events, and isolated per-plugin / per-domain (`__dom:<host>:*`) key-value storage. |
| `PluginContext` | Scoped runtime context injected into each plugin's entry callable. Delegates SQLite opening to `Core\SqliteConnectionFactory::open()`, outbound HTTP to `Core\HardenedHttpClient::send()`, and public cache purges to `Cache\CacheConfig::fromArray()` + `PublicPageCache` with lazily cached per-context service handles. |
| `PluginRuntime` | Lazy-boots enabled plugins (including pinned version instances for `plugin_site` domains) in isolated `Throwable` wrappers, registers each plugin's `autoload.psr-4` roots via `PluginAutoloader` prior to loading `entry`, dispatches request hooks (including `front_site.after_render`), lifecycle hooks (including `domain.published`), `/_plugins/<slug>/*` routes, and `plugin_site` clean `/api/*` mounts, exposes active `plugin_<slug>_*` MCP tools, and enforces the error circuit breaker and `safe_mode` kill switch. |
| `PluginManager` | High-level orchestration service wired into `ServiceContainer` and `Application` for all `plugins.*` actions plus Site App upgrade snapshots (`plugin.upgraded` + `.sqlite.bak.<timestamp>`) and domain binding coordination. |

---

## 2. Filesystem Isolation Layout

All plugin files and runtime state reside **outside** `public/` and are automatically registered in `Security::getProtectedInternalPaths()` so file-manager tools cannot overwrite or tamper with installed plugins:

```text
php-src/
├── public/                                 # DocumentRoot (unchanged — zero plugin PHP files here)
│   └── cache/public/<host>/                # Tier-1 static cache (assets + opt-in HTML; never /api/*)
└── storage/
    ├── data/
    │   ├── plugins.sqlite                  # SQLite registry, audit events & domain-scoped KV store
    │   └── domains.sqlite                  # Managed domains including plugin_site bindings & pins
    ├── domains/
    │   └── <host>/
    │       └── data/
    │           ├── <slug>.sqlite           # Per-domain isolated SQLite (PRAGMA journal_mode = DELETE)
    │           └── <slug>.sqlite.bak.<ts>  # Pre-upgrade automatic snapshots (retain last 2)
    └── plugins/
        ├── staging/
        │   └── pzip_<id>/                  # Temporary chunked or remote-fetched ZIP staging
        │       ├── archive.zip
        │       └── meta.json
        ├── data/
        │   └── <slug>.sqlite               # Shared SQLite (only when isolated_storage = "shared")
        └── installed/
            └── <slug>/
                ├── 1.0.0/                  # Immutable versioned extraction (enables per-domain pinning & rollback)
                │   ├── plugin.json
                │   ├── plugin.php          # PHP code strictly outside site.docroot
                │   └── site.zip            # Optional immutable 1-inode static asset bundle (Site Apps)
                └── 1.1.0/
                    ├── plugin.json
                    ├── plugin.php
                    └── site.zip
```

---

## 3. SQLite Schema (`storage/data/plugins.sqlite`)

`PluginStore` initializes four tables in WAL mode with `busy_timeout = 5000` (with safe additive `PRAGMA table_info` / `ALTER TABLE` migrations for existing installations):

1. **`plugins`** — Primary registry keyed by `slug`:
   - `slug`, `name`, `version`, `previous_version`, `enabled`, `install_path`, `source_type` (`upload` | `url` | `git` | `staged`), `source_url`, `source_ref`, `subpath`, `sha256`, `signature_status`, `signature_key_id`, `domain_scope_mode` (`all` | `allowlist`), `scoped_domains_json`, `manifest_json`, `settings_json`, `error_count`, `last_error`, `installed_at`, `updated_at`.
2. **`plugin_domain_overrides`** — Per-domain activation & settings overrides keyed by `(slug, domain)`:
   - `slug`, `domain`, `enabled` (`NULL` inherit | `1` force enable | `0` force disable), `settings_json`, `updated_at`.
3. **`plugin_events`** — Append-only audit & runtime diagnostic trail:
   - `id`, `slug`, `event_type` (`installed`, `enabled`, `disabled`, `settings_updated`, `scope_updated`, `rollback`, `uninstalled`, `runtime_error`, `circuit_breaker_tripped`, `plugin_log`), `level` (`info` | `warning` | `error`), `message`, `context_json`, `created_at`.
4. **`plugin_kv`** — Isolated key-value store scoped by `(slug, kv_key)`:
   - Accessible only when a plugin declares the `storage` capability.
   - Enforces per-value size caps and prevents cross-plugin reads/writes.

---

## 4. Request & Hook Lifecycle

```text
Incoming HTTP Request -> public/index.php -> FrontController::handle()
  │
  ├─ Route: /_plugins/<slug>/<subpath>
  │    ├─ Match registered route in PluginRuntime
  │    ├─ If route.public === false -> require signed Admin API or MCP root_admin auth
  │    ├─ Run handler inside Throwable guard (circuit breaker enabled)
  │    └─ Emit JSON / HTML / text response
  │
  ├─ Mode: plugin_site (non-management managed domain)
  │    ├─ 1. Safe-mode / circuit breaker guard -> 503 no-store (or static-only fallback if enabled)
  │    ├─ 2. Clean API mount (<mount_prefix>, default /api/*) -> pinned plugin version, Cache-Control: no-store
  │    ├─ 3. Static-first lookup in installed/<slug>/<pinned_version>/site.zip @ site.docroot
  │    │       -> writes static assets (and opt-in HTML if cache_html=true) to PublicPageCache
  │    ├─ 4. Opt-in dynamic fallback (dynamic_fallback=true) -> front_site.not_found on pinned plugin (no-store)
  │    └─ 5. Response filters (http.response_headers, front_site.html_filter, front_site.after_render)
  │
  └─ Managed Front-Site Response (single_html, zip_site, landing page)
       ├─ 1. Hook: front_site.before_render (can return short-circuit redirect/response)
       ├─ 2. Render response body & headers
       ├─ 3. Hook: http.response_headers (filter/append safe headers)
       ├─ 4. Hook: front_site.html_filter (transform HTML body, e.g. banners/meta)
       └─ 5. Hook: front_site.after_render (non-blocking post-render notification)
```

### Supported Hooks
- `http.response_headers` (requires capability `http_headers` or `hooks`)
- `front_site.before_render`, `front_site.after_render`, `front_site.not_found` (requires `hooks`)
- `front_site.html_filter` (requires `front_site_inject` or `hooks`)
- `seo.sitemap_urls`, `seo.robots_txt`, `cron.tick`
- `plugin.installed`, `plugin.upgraded`, `plugin.enabled`, `plugin.disabled`, `plugin.uninstalled`, `plugin.settings_updated`
- `domain.published`, `form.before_submit`, `form.submitted`

---

## 4.5 Managed PSR-4 Autoloading (Schema v1.2)

Multi-file plugins and Site Apps can declare an optional `autoload.psr-4` mapping in `plugin.json` (`schema_version: "1.2"`):

```json
{
  "schema_version": "1.2",
  "slug": "catalog-app",
  "entry": "plugin.php",
  "autoload": {
    "psr-4": {
      "PapiHostPlugin\\CatalogApp\\": "src/"
    }
  }
}
```

- **Strict Slug Namespace Scoping**: Every declared prefix must reside under `PapiHostPlugin\<PascalSlug>\` (for example `catalog-app` -> `PapiHostPlugin\CatalogApp\`). Sub-namespaces (such as `PapiHostPlugin\CatalogApp\V2\`) are allowed and recommended when pinning multiple versions of a reusable Site App across different domains in the same host.
- **Directory Confinement & Static Separation**: `PluginAutoloader` resolves every directory and class file via `realpath()` strictly inside `storage/plugins/installed/<slug>/<version>/`, rejects symlinks and path traversal, and `PluginManifestValidator` blocks any overlap between `autoload.psr-4` directories and `site.docroot`.
- **Single Managed SPL Handler**: `PluginRuntime` registers mappings before requiring `entry` and cleanly unregisters everything on `PluginRuntime::reset()`. Plugins should never call `spl_autoload_register()` manually.

---

## 4.6 Site Apps (`plugin_site` Mode — Hybrid 1-to-1 & 1-to-Many)

A plugin ZIP declaring `schema_version: "1.1"` (or `"1.2"` with PSR-4 autoloading), capability `"site_app"`, and a `site` block can serve as a complete domain application:

- **Hybrid Ownership**: Every version is stored once under `storage/plugins/installed/<slug>/<version>/`. A bespoke app can be deployed straight to a domain (`domains.plugin_site.deploy`), or a reusable app can be bound across multiple domains (`domains.plugin_site.bind`) with independent `plugin_version` pins (e.g., `staging.example.com` on `2.0.0`, `prod.example.com` on `1.0.0`).
- **Strict Static/PHP Separation & 1-Inode `site.zip`**: `PluginArchiveService` verifies that `entry` and all `.php`/executable/config files stay outside `site.docroot` (allowing declarative `.papihost/forms/*.json`), and packs only the clean `site.docroot` subtree into `site.zip` (1 inode) for lazy `ZipSiteHandler` reads.
- **Per-Domain Storage Isolation**: With `isolated_storage: "per_domain"` (default), `PluginContext::getSqlite()` opens `storage/domains/<host>/data/<slug>.sqlite` (`PRAGMA journal_mode = DELETE`), and `kvGet`/`kvSet`/`kvList` automatically namespace keys under `__dom:<host>:`.
- **Upgrades, Snapshots & Atomic Rollback**: Upgrading a bound plugin preserves domain data, creates up to 2 automatic `.sqlite.bak.<timestamp>` snapshots before running `plugin.upgraded`, emits `domain.published` when domains are published/bound, and records `plugin_previous_version` so `domains.plugin_site.rollback` reverts a domain atomically and purges its Tier-1 cache.
- **Zero Impact on `zip_site`**: Standard `zip_site` archives remain strictly static-only and never load or execute `plugin.json` or `.php` files.

---

## 5. Dynamic MCP Tool Discovery (`plugin_<slug>_*`)

When an enabled plugin declares capability `mcp_tools` and registers tools via `$ctx->registerMcpTool(...)`:

1. Tool names are strictly enforced to start with `plugin_<slug_underscored>_` (e.g., slug `seo-redirects` -> `plugin_seo_redirects_list`). This guarantees zero collision with core `papihost_*` tools or other plugins.
2. On `McpServer::handleToolsList()`, if the caller has `root_admin` tier and `plugins.enabled && !plugins.safe_mode`, `PluginRuntime::getMcpToolDefinitions()` merges all active plugin tools into the advertised MCP tool catalog.
3. On `McpServer::handleToolCall()`, any call starting with `plugin_` is verified for `root_admin` tier, checked against `read_only` mode (respecting each tool's `read_only` flag), and dispatched to `PluginRuntime::callMcpTool()`.
4. On the Control Plane MCP proxy (`/api/mcp`), admins can also inspect and call dynamic plugin tools via `papihost_plugins_mcp_tools` and `papihost_plugins_mcp_call`.

---

## 6. Security & Reliability Controls

- **Ed25519 Signature Verification**: When `signature` is provided (or when `plugins.signing.require_signature = true`), `PluginSignatureVerifier` verifies the raw ZIP bytes against `trusted_public_keys` before extraction.
- **Host-Bound Private Git Credentials**: Named profiles in `plugins.git_credentials` attach authorization headers only when the target host matches `allowed_hosts`, automatically stripping credentials on cross-host redirects and never exposing tokens in capabilities or audit logs.
- **SSRF Defense**: Remote `.zip` URL, Git repository, and `registry.json` fetches validate scheme (`https` only), resolve DNS via `ProxySecurityGuard`, block loopback/RFC1918/link-local/CGNAT/ULA ranges, pin the verified IP using `CURLOPT_RESOLVE` (preventing DNS rebinding), and re-validate every HTTP redirect hop.
- **Archive Integrity**: Rejects Zip Slip (`..`, leading `/`, Windows drive paths, null bytes), symbolic links (POSIX mode `0120000`), excessive entry counts (`max_files`), compressed size (`max_zip_mb`), and uncompressed size (`max_uncompressed_mb`) before writing files to disk.
- **Static PHP Audit**: Tokenizes every `.php` file in the archive. High-severity findings block installation by default (`block_high_risk_php: true`).
- **Circuit Breaker**: Every hook, route, and MCP tool execution catches `Throwable`. If a plugin reaches `max_runtime_errors` (default `5`), `PluginRuntime` automatically disables the plugin in SQLite and records a `circuit_breaker_tripped` audit event so the host remains healthy.
- **Safe Mode Kill-Switch**: Setting `'plugins' => ['safe_mode' => true]` in `config/config.php` immediately stops all plugin execution on the next request while keeping the admin API and `/mcp` management tools online for inspection or rollback.
