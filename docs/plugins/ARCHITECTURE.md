# PapiHost Plugin System Architecture

This document describes the internal architecture of the PapiHost PHP ZIP plugin engine (`php-src/src/Plugins/`), its integration with `FrontController` and `McpServer`, and its defense-in-depth security layers.

---

## 1. Module Architecture (`php-src/src/Plugins/`)

| Class | Responsibility |
| --- | --- |
| `PluginManifestValidator` | Validates `plugin.json` against Schema v1.0, normalizes slugs/semver/capabilities/hooks/settings_schema/routes/mcp_tools, and validates typed settings payloads. |
| `PluginSecurityScanner` | Uses PHP's `token_get_all()` tokenizer (not naive regex) to inspect `.php` files inside an archive, catching dangerous execution primitives (`eval`, `exec`, `shell_exec`, `system`, `passthru`, `proc_open`, `popen`, `pcntl_exec`, backtick operator, dynamic variable function execution, `create_function`, `unserialize`, etc.) while avoiding false positives inside comments and string literals. |
| `PluginArchiveService` | Handles chunked base64 staging (`pzip_*`), SSRF-hardened IP-pinned HTTPS downloads via `ProxySecurityGuard` + `CURLOPT_RESOLVE`, named server-side Git credential profiles (`plugins.git_credentials` with cross-host redirect header stripping), Git repository URL resolution (GitHub, GitLab, Bitbucket, Codeberg + `git_ref` + `subpath`), SHA-256 verification, Zip Slip / symlink / Zip Bomb protection, and atomic extraction. |
| `PluginSignatureVerifier` | Dual-mode Ed25519 detached archive signature verifier using PHP `ext-sodium` (`sodium_crypto_sign_verify_detached`). Permits unsigned archives when `require_signature=false` while rejecting invalid signatures; enforces valid signatures from `trusted_public_keys` when `require_signature=true`. |
| `PluginRegistryService` | Fetches and validates static JSON `papihost.plugin_registry/v1` feeds over SSRF-hardened IP-pinned HTTPS (1 MB size cap, 5-minute disk cache) and compares latest versions against `PluginStore` via `version_compare()` for SemVer update checks. |
| `PluginStore` | SQLite WAL persistence layer (`storage/data/plugins.sqlite`) storing installed plugin metadata, signature status, domain scoping (`domain_scope_mode`, `scoped_domains_json`), per-domain overrides (`plugin_domain_overrides`), settings, version history, audit/error events, and isolated per-plugin key-value storage. |
| `PluginContext` | Scoped runtime context injected into each plugin's entry callable. Provides read-only access to plugin metadata/settings, per-domain merged settings (`currentDomain()`, `forDomain()`), capability-gated hook/route/MCP registration, scoped KV storage (`kvGet`, `kvSet`, `kvDelete`, `kvList`), and structured logging. |
| `PluginRuntime` | Lazy-boots enabled plugins in isolated `Throwable` wrappers, evaluates per-domain scope & merged settings on every request-path hook and `/_plugins/<slug>/*` route, exposes active `plugin_<slug>_*` MCP tools, and enforces the error circuit breaker and `safe_mode` kill switch. |
| `PluginManager` | High-level orchestration service wired into `ServiceContainer` and `Application` for all 21 `plugins.*` API and MCP actions. |

---

## 2. Filesystem Isolation Layout

All plugin files and runtime state reside **outside** `public/` and are automatically registered in `Security::getProtectedInternalPaths()` so file-manager tools cannot overwrite or tamper with installed plugins:

```text
php-src/
├── public/                                 # DocumentRoot (unchanged — zero plugin PHP files here)
└── storage/
    ├── data/
    │   └── plugins.sqlite                  # SQLite registry, audit events & isolated per-plugin KV store
    └── plugins/
        ├── staging/
        │   └── pzip_<id>/                  # Temporary chunked or remote-fetched ZIP staging
        │       ├── archive.zip
        │       └── meta.json
        └── installed/
            └── <slug>/
                ├── 1.0.0/                  # Immutable versioned extraction (enables instant rollback)
                │   ├── plugin.json
                │   └── plugin.php
                └── 1.1.0/
                    ├── plugin.json
                    └── plugin.php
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
  └─ Managed Front-Site Response (single_html, zip_site, landing page)
       ├─ 1. Hook: front_site.before_render (can return short-circuit redirect/response)
       ├─ 2. Render response body & headers
       ├─ 3. Hook: http.response_headers (filter/append safe headers)
       ├─ 4. Hook: front_site.html_filter (transform HTML body, e.g. banners/meta)
       └─ 5. Hook: front_site.after_render (non-blocking post-render notification)
```

### Supported Hooks
- `http.response_headers` (requires capability `http_headers` or `hooks`)
- `front_site.before_render` (requires `hooks`)
- `front_site.after_render` (requires `hooks`)
- `front_site.html_filter` (requires `front_site_inject` or `hooks`)
- `plugin.installed`, `plugin.enabled`, `plugin.disabled`, `plugin.uninstalled`, `plugin.settings_updated`
- `domain.published`, `form.submitted`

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
