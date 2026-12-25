# PapiHost PHP ZIP Plugin System

PapiHost includes a native, zero-dependency **ZIP-based PHP plugin system** engineered for standard PHP 8.1+ shared hosting (cPanel, Plesk, IONOS, Hostinger, o2switch, OVH) with strict **DocumentRoot isolation**, static PHP security scanning, SSRF-hardened remote fetching, isolated SQLite state, and full **MCP (Model Context Protocol)** management.

---

## Core Capabilities

- **Three Safe Installation Channels**
  1. **Direct ZIP File Upload** — upload a `.zip` archive directly from the Admin Console (`Plugins -> Install Plugin`) or via chunked base64 staging (`plugins.zip.stage` -> `plugins.install`).
  2. **Direct HTTPS `.zip` URL** — fetch a signed release archive from any public HTTPS URL (with optional SHA-256 verification and `allowed_zip_hosts` allowlisting).
  3. **Git Repository URL** — install directly from **GitHub**, **GitLab**, **Bitbucket**, or **Codeberg** repositories, with automatic archive URL resolution, branch/tag pinning, and monorepo subfolder (`subpath`) support.
- **Zero-Exposure Storage** — installed plugins are extracted to `storage/plugins/installed/<slug>/<version>/`, completely outside `public/`, and are never directly web-executable.
- **Manifest v1.0 & Static PHP Scanner** — every archive is validated against [`PLUGIN_MANIFEST_V1.json`](./PLUGIN_MANIFEST_V1.json) and scanned with PHP's native `token_get_all()` lexer before activation.
- **Fault-Isolated Runtime** — hooks, HTTP routes (`/_plugins/<slug>/*`), and custom MCP tools (`plugin_<slug>_*`) run inside `Throwable` boundaries with an automatic **circuit breaker** and a single-flag **`safe_mode`** kill switch.
- **Full MCP Ecosystem Control** — manage the entire plugin lifecycle (stage, fetch, inspect, install, test, configure, enable, disable, rollback, uninstall, audit) AND invoke active plugin-registered MCP tools directly over `/mcp` or `/api/mcp`.

---

## Quickstart: Testing with the 4 Built-In Example Plugins

PapiHost ships with four real, schema-validated, security-clean PHP 8.1+ example plugins downloadable directly from the Admin Console (`Plugins -> Example Plugins`) or via HTTP API:

| Plugin Slug | Capabilities | What It Demonstrates | Download Endpoint |
| --- | --- | --- | --- |
| `security-headers` | `http_headers`, `hooks`, `mcp_tools` | Adds hardened HSTS, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, and optional CSP via `http.response_headers`, plus read-only MCP tool `plugin_security_headers_preview`. | `GET /api/plugins/examples/security-headers/zip` |
| `maintenance-banner` | `front_site_inject`, `hooks`, `mcp_tools` | Injects an XSS-escaped announcement bar via `front_site.html_filter` and exposes read-only MCP tool `plugin_maintenance_banner_status`. | `GET /api/plugins/examples/maintenance-banner/zip` |
| `seo-redirects` | `http_routes`, `hooks`, `storage`, `mcp_tools` | Evaluates 301/302 redirect rules in `front_site.before_render`, persists rules in isolated KV storage, serves `GET /_plugins/seo-redirects/rules` (admin-protected), and registers MCP tools `plugin_seo_redirects_list` & `plugin_seo_redirects_upsert`. | `GET /api/plugins/examples/seo-redirects/zip` |
| `webhook-audit` | `http_routes`, `hooks`, `storage`, `mcp_tools` | Captures 6 lifecycle/domain/form events into isolated KV storage, exposes admin-protected `GET /_plugins/webhook-audit/recent`, and registers read-only MCP tool `plugin_webhook_audit_tail`. | `GET /api/plugins/examples/webhook-audit/zip` |

List all examples programmatically:

```bash
curl -s http://localhost:3000/api/plugins/examples | jq '.examples[].slug'
```

---

## Installation Workflows

### 1. Direct ZIP Upload (Admin Console or MCP)
1. Prepare a `.zip` archive containing `plugin.json` and your entry PHP file (default `plugin.php`) at the archive root (or inside a single top-level folder, which PapiHost strips automatically).
2. In the Console, open **Plugins -> Install Plugin -> Direct ZIP Upload**, drop the `.zip` file to run instant client-side manifest + PHP scanner pre-flight checks, then click **Upload & Install**.
3. Via MCP or signed REST API, upload chunks with `plugins.zip.stage`, inspect with `plugins.zip.inspect`, and install with `plugins.install`.

### 2. Direct HTTPS `.zip` URL
Pass a public `https://` archive URL and an optional 64-character hex `sha256` checksum:

```json
{
  "url": "https://downloads.example.com/releases/security-headers-1.0.0.zip",
  "sha256": "optional-64-char-hex-sha256"
}
```

### 3. Git Repository URL (GitHub, GitLab, Bitbucket, Codeberg)
PapiHost automatically converts repository, branch, tag, and monorepo subdirectory URLs into verified archive downloads:

| Git Host | Supported Input Formats |
| --- | --- |
| **GitHub** | `https://github.com/org/repo`, `https://github.com/org/repo/tree/v1.2.0`, `https://github.com/org/repo/tree/main/plugins/my-plugin` |
| **GitLab** | `https://gitlab.com/org/repo`, `https://gitlab.com/org/repo/-/tree/v1.2.0/plugins/my-plugin` |
| **Bitbucket** | `https://bitbucket.org/org/repo`, `https://bitbucket.org/org/repo/src/main/plugins/my-plugin` |
| **Codeberg** | `https://codeberg.org/org/repo`, `https://codeberg.org/org/repo/src/branch/main/plugins/my-plugin` |

You can also explicitly supply `git_ref` (branch/tag/commit) and `subpath` (subdirectory containing `plugin.json`).

---

## MCP Ecosystem Tools

All plugin lifecycle tools are available on both the **Direct PHP MCP server (`/mcp`)** (16 tools + dynamic `plugin_<slug>_*` tools) and the **Control Plane MCP proxy (`/api/mcp`)** (18 tools including explicit `papihost_plugins_mcp_tools` and `papihost_plugins_mcp_call`).

| Tool | Scope | Purpose |
| --- | --- | --- |
| `papihost_plugins_schema` | `member` / `admin` / `root_admin` | Return Plugin Manifest Schema v1.0, supported capabilities, hooks, and starter template. |
| `papihost_plugins_validate` | `member` / `admin` / `root_admin` | Validate a candidate `plugin.json` manifest (and optional PHP source) without installing. |
| `papihost_plugins_capabilities` | `root_admin` | Inspect host plugin limits, `safe_mode`, `allow_url_install`, `allowed_zip_hosts`, and circuit-breaker config. |
| `papihost_plugins_list` | `root_admin` | List installed plugins, versions, enabled state, error counters, and declared capabilities. |
| `papihost_plugins_get` | `root_admin` | Inspect full metadata, settings, routes, hooks, MCP tools, and previous installed versions for one slug. |
| `papihost_plugins_zip_stage` | `root_admin` | Stage sequential base64 chunks of a plugin `.zip` archive in private staging storage. |
| `papihost_plugins_zip_fetch_url` | `root_admin` | SSRF-safe download of a plugin `.zip` from a direct HTTPS URL or Git repo into private staging. |
| `papihost_plugins_zip_inspect` | `root_admin` | Validate manifest, file list, SHA-256, and static PHP security scan report on a staged archive. |
| `papihost_plugins_install` | `root_admin` | Atomically extract and register a staged, inline base64, or remote URL/Git plugin (defaults to disabled). |
| `papihost_plugins_test` | `root_admin` | Boot-test an installed plugin in isolation and report registered hooks, routes, and MCP tools. |
| `papihost_plugins_enable` | `root_admin` | Enable an installed plugin (runs boot verification first and triggers `plugin.enabled`). |
| `papihost_plugins_disable` | `root_admin` | Disable an active plugin immediately (preserves settings and KV data). |
| `papihost_plugins_set_settings` | `root_admin` | Validate and persist typed plugin configuration settings. |
| `papihost_plugins_rollback` | `root_admin` | Switch an installed plugin back to a previously extracted version directory. |
| `papihost_plugins_uninstall` | `root_admin` | Remove plugin files and registry entry (optionally purging isolated KV storage). |
| `papihost_plugins_events` | `root_admin` | Read paginated audit and runtime error events from `plugins.sqlite`. |
| `plugin_<slug>_*` (dynamic) | `root_admin` | Custom MCP tools registered by enabled plugins declaring the `mcp_tools` capability. |

---

## Configuration (`php-src/config/config.php`)

```php
'plugins' => [
    'enabled' => true,
    'safe_mode' => false,               // Emergency kill-switch: disables execution of all plugins immediately
    'storage_dir' => __DIR__ . '/../storage/plugins',
    'sqlite_path' => __DIR__ . '/../storage/data/plugins.sqlite',
    'max_zip_mb' => 15,                 // Max compressed upload/download archive size
    'max_uncompressed_mb' => 40,        // Zip-bomb uncompressed extraction cap
    'max_files' => 400,                 // Maximum file entries inside a plugin ZIP
    'allow_url_install' => true,        // Allow HTTPS .zip URL & Git repository installs
    'allowed_zip_hosts' => [],          // Empty = any public HTTPS host (SSRF-filtered); or explicit allowlist
    'block_high_risk_php' => true,      // Reject eval/exec/shell_exec/system/passthru/proc_open/etc.
    'max_runtime_errors' => 5,          // Circuit breaker threshold before auto-disabling a faulty plugin
],
```

---

## Running the PHP Test Suite

On any host or container with PHP 8.1+ and `pdo_sqlite` + `zip`:

```bash
php php-src/tests/plugins_test.php
```

---

## Further Reading

- [`ARCHITECTURE.md`](./ARCHITECTURE.md) — Storage layout, SQLite schema, hook/route/MCP execution flow, and security architecture.
- [`PLUGIN_MANIFEST_V1.json`](./PLUGIN_MANIFEST_V1.json) — Formal JSON Schema for `plugin.json`.
- [`BEST_PRACTICES.md`](./BEST_PRACTICES.md) — Security hardening, rollout strategy, and PHP 8.1+ plugin authoring guide.
