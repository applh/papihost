# PapiHost PHP ZIP Plugin System

PapiHost includes a native, zero-dependency **ZIP-based PHP plugin system** engineered for standard PHP 8.1+ shared hosting (cPanel, Plesk, IONOS, Hostinger, o2switch, OVH) with strict **DocumentRoot isolation**, static PHP security scanning, SSRF-hardened remote fetching, isolated SQLite state, and full **MCP (Model Context Protocol)** management.

---

## Core Capabilities

- **Three Safe Installation Channels**
  1. **Direct ZIP File Upload** — upload a `.zip` archive directly from the Admin Console (`Plugins -> Install Plugin`) or via chunked base64 staging (`plugins.zip.stage` -> `plugins.install`).
  2. **Direct HTTPS `.zip` URL** — fetch a signed release archive from any public HTTPS URL (with optional SHA-256 verification and `allowed_zip_hosts` allowlisting).
  3. **Git Repository URL** — install directly from **GitHub**, **GitLab**, **Bitbucket**, or **Codeberg** repositories, with automatic archive URL resolution, branch/tag pinning, and monorepo subfolder (`subpath`) support.
- **Ed25519 Dual-Mode Archive Signing** — optional or strictly enforced (`signing.require_signature = true`) detached Ed25519 signature verification via PHP `ext-sodium` and the `php-src/bin/plugin_sign.php` CLI helper (`keygen`, `sign`, `verify`).
- **Named Server-Side Git Credential Profiles** — pull private GitHub, GitLab, Bitbucket, or Codeberg repositories by referencing a server-only `credential_id` from `config.php` (`plugins.git_credentials`). Raw tokens are never sent through browser payloads, MCP calls, or logs, and authorization headers are automatically stripped if redirects leave `allowed_hosts`.
- **Per-Domain Scoping & Settings Overrides** — install once host-wide, then restrict execution to an explicit domain allowlist (`domain_scope_mode: allowlist`) or configure per-domain enable/disable toggles and merged settings overrides (`plugin_domain_overrides`).
- **Static JSON Registry & SemVer Update Checker** — host a simple `papihost.plugin_registry/v1` `registry.json` file (or consume the built-in `GET /api/plugins/registry` catalog) for curated discovery, SHA-256/signature pinning, and SemVer update checks.
- **Zero-Exposure Storage & 1-Inode Site Apps** — installed plugins are extracted to `storage/plugins/installed/<slug>/<version>/`, completely outside `public/`. Site App plugins (`schema_version: "1.1"`, `site` block) pack their validated `site.docroot` static folder into an immutable 1-inode `site.zip` while mounting domain APIs cleanly at `/api/*` with per-domain SQLite/KV isolation.
- **Manifest v1.0 / v1.1 & Static PHP Scanner** — every archive is validated against [`PLUGIN_MANIFEST_V1.json`](./PLUGIN_MANIFEST_V1.json) and scanned with PHP's native `token_get_all()` lexer before activation.
- **Fault-Isolated Runtime** — hooks, HTTP routes (`/_plugins/<slug>/*`), Site App domain mounts (`/api/*`), and custom MCP tools (`plugin_<slug>_*`) run inside `Throwable` boundaries with an automatic **circuit breaker** and a single-flag **`safe_mode`** kill switch.
- **Full MCP Ecosystem Control** — manage the entire plugin lifecycle (stage, fetch, inspect, install, test, configure, scope per domain, deploy/bind/rollback Site App domains, enable, disable, rollback, uninstall, browse registries, check updates, audit) AND invoke active plugin-registered MCP tools directly over `/mcp` or `/api/mcp`.

---

## Quickstart: Testing with the Built-In Example Plugins (19 Total — 4 Site Apps + 15 Host/Domain Plugins)

PapiHost ships with 19 real, schema-validated, security-clean PHP 8.1+ example plugins downloadable directly from the Admin Console (**Plugins -> Example Plugins** and **Plugins -> Ecosystem Stacks**) or via HTTP API — including **4 full-stack Site Apps (`plugin_site`, Manifest v1.1)**:

| Plugin Slug | Capabilities | What It Demonstrates | Download Endpoint |
| --- | --- | --- | --- |
| `site-app-starter` *(Site App v1.1)* | `site_app`, `http_routes`, `hooks`, `storage`, `storage_sqlite`, `mcp_tools` | Reference domain Site App ZIP (`site/` static UI + `/api/items` per-domain SQLite CRUD + `/note/<id>` dynamic SSR fallback + `plugin.upgraded` schema hook + read/write MCP tools). | `GET /api/plugins/examples/site-app-starter/zip` |
| `status-portal-site` *(Site App v1.1)* | `site_app`, `http_routes`, `hooks`, `storage`, `storage_sqlite`, `mcp_tools` | Public uptime & incident portal combining `/api/status` SQLite API, `/incident/<id>` SSR, `seo.sitemap_urls` publishing, `site/.papihost/forms/subscribe.json` -> Core `/_forms/subscribe` -> `form.submitted` sync, and graceful `safe_mode_static_fallback: true`. | `GET /api/plugins/examples/status-portal-site/zip` |
| `docs-kb-site` *(Site App v1.1)* | `site_app`, `http_routes`, `hooks`, `storage`, `storage_sqlite`, `mcp_tools` | Multi-brand Docs & KB Site App showcasing opt-in `cache_html: true` on static docs, `/api/search` & `/api/feedback` votes, `/docs/<slug>` SSR, 1-to-many domain version pinning, and `doc-request` Core Form bridge. | `GET /api/plugins/examples/docs-kb-site/zip` |
| `client-portal-site` *(Site App v1.1)* | `site_app`, `http_routes`, `hooks`, `storage`, `storage_sqlite`, `mcp_tools` | Authenticated SPA Client Portal demonstrating a custom `mount_prefix: "/app-api"`, `spa_fallback: true`, strict Safe Mode 503 fail-closed protection, and Core `/_forms/project-brief` -> SQLite sync. | `GET /api/plugins/examples/client-portal-site/zip` |
| `security-headers` | `http_headers`, `hooks`, `mcp_tools` | Adds hardened HSTS, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, and optional CSP via `http.response_headers`, plus read-only MCP tool `plugin_security_headers_preview`. | `GET /api/plugins/examples/security-headers/zip` |
| `maintenance-banner` | `front_site_inject`, `hooks`, `mcp_tools` | Injects an XSS-escaped announcement bar via `front_site.html_filter` and exposes read-only MCP tool `plugin_maintenance_banner_status`. | `GET /api/plugins/examples/maintenance-banner/zip` |
| `seo-redirects` | `http_routes`, `hooks`, `storage`, `mcp_tools` | Evaluates 301/302 redirect rules in `front_site.before_render`, persists rules in isolated KV storage, serves `GET /_plugins/seo-redirects/rules` (admin-protected), and registers MCP tools `plugin_seo_redirects_list` & `plugin_seo_redirects_upsert`. | `GET /api/plugins/examples/seo-redirects/zip` |
| `webhook-audit` | `http_routes`, `hooks`, `storage`, `mcp_tools` | Captures lifecycle/domain/form events into isolated KV storage, exposes admin-protected `GET /_plugins/webhook-audit/recent`, and registers read-only MCP tool `plugin_webhook_audit_tail`. | `GET /api/plugins/examples/webhook-audit/zip` |

*(Plus 11 scaling-suite plugins for analytics, consent, i18n, sitemaps, search, CMS collections, auth gate, commerce bridge, cache warmer, comments, and forms attachments. See [`ECOSYSTEM_SHOWCASES.md`](./ECOSYSTEM_SHOWCASES.md) or `GET /api/ecosystems` for 5 complete combined blueprints.)*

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

You can also explicitly supply `git_ref` (branch/tag/commit), `subpath` (subdirectory containing `plugin.json`), and `credential_id` (a named server-side token profile configured in `config/config.php` for private repositories).

### 4. Ed25519 Detached Archive Signing (`php-src/bin/plugin_sign.php`)
Sign release `.zip` archives offline with PHP `ext-sodium` and add only the public key to `config/config.php`:

```bash
php php-src/bin/plugin_sign.php keygen
php php-src/bin/plugin_sign.php sign dist/my-plugin-1.0.0.zip <PRIVATE_KEY_BASE64>
php php-src/bin/plugin_sign.php verify dist/my-plugin-1.0.0.zip <SIGNATURE_BASE64> <PUBLIC_KEY_BASE64>
```

Pass `signature` and optional `signature_key_id` when calling `plugins.install` (or in your `registry.json` entry).

### 5. Static JSON Plugin Registry (`papihost.plugin_registry/v1`)
The Control Plane exposes a live built-in catalog at `GET /api/plugins/registry` (and MCP resource `papihost://plugins/registry`). Teams can publish their own static `registry.json` on GitHub Pages, raw GitHub, or any allowlisted HTTPS host and check for SemVer upgrades via `papihost_plugins_registry_list` and `papihost_plugins_check_updates`.

### 6. Deploying a Site App ZIP to a Domain (`plugin_site` Mode)
- **1-to-1 Bespoke Deploy**: In **Domains -> Add / Edit Domain -> Plugin Site -> Deploy ZIP / URL** (or via `papihost_domains_plugin_site_deploy`), upload a Site App `.zip` (or supply an HTTPS `.zip` / Git repo URL). PapiHost validates manifest v1.1, enforces strict static/PHP separation, runs the PHP security scanner, packs `site.docroot` into `site.zip` (1 inode), installs the plugin, and binds the domain with isolated per-domain SQLite/KV storage.
- **1-to-Many Reusable App Binding**: Install a Site App plugin once, then bind it to multiple domains via **Domains -> Plugin Site -> Bind Existing App** (or the inline **Bind to Domain** action in **Plugins -> Installed** / `papihost_domains_plugin_site_bind`) with independent SemVer `plugin_version` pins and isolated per-domain data.
- **Atomic Domain Rollback**: Use `papihost_domains_plugin_site_rollback` (or the **Rollback** action on any `plugin_site` domain row) to revert a domain to `plugin_previous_version` and purge its public cache in one step.

---

## MCP Ecosystem Tools

All plugin lifecycle tools are available on both the **Direct PHP MCP server (`/mcp`)** (19 plugin tools + 3 `plugin_site` domain tools + dynamic `plugin_<slug>_*` tools) and the **Control Plane MCP proxy (`/api/mcp`)**.

| Tool | Scope | Purpose |
| --- | --- | --- |
| `papihost_plugins_schema` | `member` / `admin` / `root_admin` | Return Plugin Manifest Schema v1.0 / v1.1, supported capabilities, hooks, reserved mount prefixes, and starter template. |
| `papihost_plugins_validate` | `member` / `admin` / `root_admin` | Validate a candidate `plugin.json` manifest (and optional PHP source) without installing. |
| `papihost_plugins_capabilities` | `root_admin` | Inspect host plugin limits, `safe_mode`, signing policy, credential profile IDs, registries, and circuit-breaker config. |
| `papihost_plugins_list` | `root_admin` | List installed plugins, versions, enabled state, signature verification status, domain scopes, and capabilities. |
| `papihost_plugins_get` | `root_admin` | Inspect full metadata, settings, per-domain overrides, routes, hooks, MCP tools, and previous installed versions for one slug. |
| `papihost_plugins_zip_stage` | `root_admin` | Stage sequential base64 chunks of a plugin `.zip` archive in private staging storage. |
| `papihost_plugins_zip_fetch_url` | `root_admin` | SSRF-safe download of a plugin `.zip` from a direct HTTPS URL or Git repo (with optional `credential_id`) into private staging. |
| `papihost_plugins_zip_inspect` | `root_admin` | Validate manifest, file list, Site App static/PHP separation, SHA-256, and static PHP security scan report on a staged archive. |
| `papihost_plugins_install` | `root_admin` | Atomically extract and register a staged, inline base64, or remote URL/Git plugin with optional Ed25519 `signature` & `credential_id` (defaults to disabled). |
| `papihost_plugins_test` | `root_admin` | Boot-test an installed plugin in isolation and report registered hooks, routes, and MCP tools. |
| `papihost_plugins_enable` | `root_admin` | Enable an installed plugin (runs boot verification first and triggers `plugin.enabled`). |
| `papihost_plugins_disable` | `root_admin` | Disable an active plugin immediately (preserves settings and KV data). |
| `papihost_plugins_set_settings` | `root_admin` | Validate and persist typed plugin configuration settings. |
| `papihost_plugins_set_domain_scope` | `root_admin` | Configure `all` vs `allowlist` domain scoping and per-domain enable/disable or settings overrides. |
| `papihost_plugins_rollback` | `root_admin` | Switch an installed plugin back to a previously extracted version directory. |
| `papihost_plugins_uninstall` | `root_admin` | Remove plugin files and registry entry (optionally purging isolated KV storage). |
| `papihost_plugins_events` | `root_admin` | Read paginated audit and runtime error events from `plugins.sqlite`. |
| `papihost_plugins_registry_list` | `root_admin` | Fetch and validate plugins from configured static JSON `registry.json` feeds (`papihost.plugin_registry/v1`). |
| `papihost_plugins_check_updates` | `root_admin` | Compare installed plugin versions against configured registries and report available SemVer updates. |
| `papihost_domains_plugin_site_deploy` | `root_admin` | Deploy a Site App plugin ZIP (staged upload, base64, HTTPS URL, or Git repo) directly to a managed domain in `plugin_site` mode. |
| `papihost_domains_plugin_site_bind` | `root_admin` | Bind an already-installed Site App plugin (and optional pinned SemVer version) to a managed domain with isolated per-domain storage. |
| `papihost_domains_plugin_site_rollback` | `root_admin` | Atomically roll back a `plugin_site` domain to its previously pinned plugin version and purge its public cache. |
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
    'max_uncompressed_mb' => 50,        // Zip-bomb uncompressed extraction cap
    'max_files' => 1500,                // Maximum file entries inside a plugin ZIP
    'allow_url_install' => true,        // Allow HTTPS .zip URL & Git repository installs
    'allowed_zip_hosts' => [
        'github.com', 'api.github.com', 'codeload.github.com',
        'objects.githubusercontent.com', 'release-assets.githubusercontent.com',
        'gitlab.com', 'bitbucket.org', 'codeberg.org',
    ],
    'block_high_risk_php' => true,      // Reject eval/exec/shell_exec/system/passthru/proc_open/etc.
    'max_runtime_errors' => 5,          // Circuit breaker threshold before auto-disabling a faulty plugin
    'signing' => [
        'require_signature' => false,   // Set true in production to block unsigned ZIP archives
        'trusted_public_keys' => [
            // 'org-release-2026' => 'BASE64_OR_HEX_32_BYTE_ED25519_PUBLIC_KEY',
        ],
    ],
    'git_credentials' => [
        // 'github-private' => [
        //     'type' => 'bearer',      // bearer | github_token | gitlab_token | basic
        //     'token' => getenv('PAPIHOST_GIT_TOKEN') ?: '',
        //     'allowed_hosts' => ['github.com', 'api.github.com', 'codeload.github.com'],
        // ],
    ],
    'registries' => [],                 // Optional allowlisted HTTPS registry.json URLs
    'allowed_registry_hosts' => ['github.com', 'raw.githubusercontent.com', 'gitlab.com', 'codeberg.org'],
],
```

---

## Running the PHP Test Suite

On any host or container with PHP 8.1+ and `pdo_sqlite` + `zip`:

```bash
php php-src/tests/plugins_test.php
php php-src/tests/plugin_site_test.php
```

---

## Further Reading

- [`ECOSYSTEM_SHOWCASES.md`](./ECOSYSTEM_SHOWCASES.md) — 5 complete Ecosystem Stack Blueprints combining Core Framework primitives, Companion Plugins, and Site Apps (`plugin_site` & `zip_site`).
- [`SITE_APP_IMPLEMENTATION_PLAN.md`](./SITE_APP_IMPLEMENTATION_PLAN.md) — Approved Site App (`plugin_site`) architecture decisions, storage layout, request lifecycle, and implementation checklist.
- [`ARCHITECTURE.md`](./ARCHITECTURE.md) — Storage layout, SQLite schema, hook/route/Site App/MCP execution flow, and security architecture.
- [`PLUGIN_MANIFEST_V1.json`](./PLUGIN_MANIFEST_V1.json) — Formal JSON Schema for `plugin.json` (v1.0 & v1.1 Site App).
- [`BEST_PRACTICES.md`](./BEST_PRACTICES.md) — Security hardening, Site App design rules, rollout strategy, and PHP 8.1+ plugin authoring guide.
- [`../scaling-use-cases/README.md`](../scaling-use-cases/README.md) — Website & WebApp scaling use cases (1 -> 10 -> 100 -> 1,000+ pages) and current project gap review.
- [`../scaling-use-cases/PLUGIN_BLUEPRINTS.md`](../scaling-use-cases/PLUGIN_BLUEPRINTS.md) — Validated Manifest specifications for the 11 scaling plugins and 6 core runtime upgrades.
- [`../scaling-use-cases/AGILE_IMPLEMENTATION_PLAN.md`](../scaling-use-cases/AGILE_IMPLEMENTATION_PLAN.md) — 5-sprint, 15-step agile roadmap and copy-ready Google AI Studio prompts.

