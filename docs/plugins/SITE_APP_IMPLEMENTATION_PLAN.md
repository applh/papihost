# Site App (`plugin_site`) Implementation Plan

> Deploying a Plugin ZIP as a Domain Site ZIP in **PapiHost** — combining 1-inode static ZIP hosting with domain-scoped PHP APIs, optional dynamic SSR fallback, and per-domain isolated storage.

---

## 1. Approved Architecture Decisions

| # | Decision Area | Approved Strategy | Rationale |
|---|---|---|---|
| **1C** | Ownership & Domain Binding | **Unified Hybrid (1-to-1 + 1-to-Many)** | Immutable versioned plugins live in `storage/plugins/installed/<slug>/<version>/`. A single Site App ZIP can be deployed straight to a domain (1-to-1 bespoke app) OR bound across multiple domains as `mode: "plugin_site"` with per-domain version pinning (`plugin_version`) and isolated data (1-to-many SaaS / multi-tenant). |
| **2A** | Trust Boundary | **`root_admin` Only** | Deploying arbitrary PHP Site App ZIPs uses the exact same `root_admin` gate, `PluginSecurityScanner`, inspect-before-enable flow, and optional/enforced Ed25519 signature verification as standard plugins. Standard `zip_site` NEVER executes PHP. Schema fields leave a clean Phase 2 seam for Ed25519-signed registry installs by trusted members. |
| **3B** | Routing, Docroot & Caching | **Static-First + Clean `/api/*` Mount + Opt-In Dynamic Fallback** | Static files live strictly inside a declared `site.docroot` folder (e.g., `site/` or `dist/`) and are served lazily from `site.zip` (1 inode). PHP entrypoints (`entry`, `plugin.json`, `src/`) MUST stay outside `site.docroot`. On `plugin_site` domains (never on `management_hosts`), requests to `mount_prefix` (default `/api`) dispatch cleanly to the bound plugin, while unmatched static paths can opt into `dynamic_fallback`. Tier-1 Apache cache only caches static assets and opt-in static HTML (`cache_html`), never dynamic API or SSR responses. |
| **4B** | Storage, Upgrades & Rollback | **Per-Domain Isolated Storage + Persistent Upgrades + Pre-Upgrade SQLite Snapshot** | When `isolated_storage` is `"per_domain"` (default for `plugin_site`), `PluginContext::getSqlite()` opens `storage/domains/<host>/data/<slug>.sqlite` (`PRAGMA journal_mode = DELETE`) and KV keys are automatically scoped per domain. Upgrades preserve data, create up to 2 automatic pre-upgrade `.sqlite.bak.<timestamp>` snapshots, emit `plugin.upgraded`, and support atomic version rollback (`plugin_previous_version`). Safe mode / circuit breaker degrades gracefully to `503` (or static-only fallback if enabled) without affecting other domains or `management_hosts`. |

---

## 2. Manifest Schema v1.1 (`site` Block)

`schema_version` accepts `"1.0"` or `"1.1"`. Both versions may include the optional `site` object, the `"site_app"` capability, and the `"plugin.upgraded"` lifecycle hook:

```json
{
  "schema_version": "1.1",
  "slug": "site-app-starter",
  "name": "Site App Starter",
  "version": "1.0.0",
  "entry": "plugin.php",
  "capabilities": ["site_app", "http_routes", "hooks", "storage", "storage_sqlite", "mcp_tools"],
  "hooks": ["plugin.installed", "plugin.upgraded", "front_site.not_found"],
  "site": {
    "docroot": "site",
    "spa_fallback": false,
    "mount_prefix": "/api",
    "dynamic_fallback": true,
    "cache_html": false,
    "cacheable_paths": ["/assets/*"],
    "dynamic_paths": ["/api/*", "/note/*"],
    "isolated_storage": "per_domain",
    "safe_mode_static_fallback": false
  }
}
```

### Strict Manifest & Archive Security Invariants
1. `site.docroot` must be a safe, relative, non-empty folder path (`^[a-zA-Z0-9._/-]+$`, no `..`, no leading/trailing `/`, no hidden dot-segments, no `__MACOSX`).
2. `entry` MUST NOT reside inside `site.docroot` (prevents serving PHP source as a static asset).
3. `site.docroot` inside the ZIP MUST contain at least 1 static asset and ZERO executable/server config files (`.php`, `.phtml`, `.phar`, `.htaccess`, `.env`, `.user.ini`, `.cgi`, `.pl`, `.py`, `.sh`). Declarative `.papihost/forms/<id>.json` form manifests remain permitted.
4. `site.mount_prefix` must be a safe path prefix starting with `/` (e.g., `/api`, `/app-api`) and CANNOT collide with reserved platform prefixes (`/_forms`, `/_plugins`, `/mcp`, `/workspace`, `/forms-builder`).
5. Standard `zip_site` archives remain strictly static-only and never load or execute `plugin.json` or `.php` files.

---

## 3. On-Disk Storage Layout (IONOS Shared Hosting Friendly)

```text
storage/
  data/
    plugins.sqlite                       # Registry, overrides, KV store (domain-scoped keys: __dom:<host>:<key>)
    domains.sqlite                       # Managed domains + plugin_site columns
  plugins/
    installed/
      <slug>/
        <version>/
          plugin.json                    # Immutable plugin manifest
          plugin.php                     # Extracted PHP code (outside public/)
          site.zip                       # Immutable static bundle (1 inode; lazy ZipArchive reads)
    data/
      <slug>.sqlite                      # Shared storage (only when isolated_storage = "shared")
  domains/
    <host>/
      data/
        <slug>.sqlite                    # Per-domain isolated SQLite (PRAGMA journal_mode = DELETE)
        <slug>.sqlite.bak.<timestamp>    # Automatic pre-upgrade snapshots (retain last 2)
config/
  domains.cache.php                      # Compiled OPcache DomainRegistry (includes plugin_site metadata)
public/
  cache/public/
    <host>/...                           # Tier-1 static asset cache (never caches /api/* or dynamic HTML)
```

---

## 4. Request Lifecycle for `mode = "plugin_site"`

1. **Management Host Guard**: If the host is in `management_hosts`, `/api/*` and `/mcp` remain owned by PapiHost Control Plane. Plugin APIs on a `plugin_site` domain only mount at `plugin_mount_prefix` when the request reaches the front-site pipeline (non-management domain).
2. **Reserved Platform Paths**: `/_forms/*`, `/robots.txt`, `/sitemap.xml`, and `/_plugins/<slug>/*` retain existing platform precedence.
3. **Safe Mode / Circuit Breaker Check**:
   - If `plugins.enabled === false`, `plugins.safe_mode === true`, or the bound plugin's circuit breaker is tripped:
     - If `plugin_safe_mode_static_fallback === true`, serve static assets from `site.zip` (blocking `/api/*` with `503`).
     - Otherwise return a clean `503 Service Unavailable` with `Cache-Control: no-store`.
4. **Clean Domain API Mount (`plugin_mount_prefix`, e.g., `/api/*`)**:
   - Matches exact `mount_prefix` or `mount_prefix + "/..."`.
   - Dispatches directly to the bound plugin's pinned `plugin_version` with domain-isolated `PluginContext`.
   - Forces `Cache-Control: no-store` (never written to Tier-1 `PublicPageCache`).
5. **Static-First Serving (`site.zip` + `site.docroot`)**:
   - Resolves static files lazily from `storage/plugins/installed/<slug>/<version>/site.zip` under `<docroot>/` via `ZipSiteHandler`.
   - Static assets (`/assets/*`, CSS, JS, images, fonts) write to Tier-1 `PublicPageCache` when `cache_public` is enabled.
   - HTML responses (`text/html`) are ONLY written to Tier-1 `PublicPageCache` if `plugin_cache_html === true` AND the path does not match `dynamic_paths`.
6. **Opt-In Dynamic Fallback**:
   - If static lookup returns `404` and `plugin_dynamic_fallback === true`, dispatches `front_site.not_found` to the pinned plugin version with `Cache-Control: no-store` by default.
7. **Response Filters**:
   - Passes through `applyFrontSitePluginFilters()` for headers/HTML transforms.

---

## 5. Implementation Workstreams

- [x] **Plan**: Document approved hybrid design, manifest v1.1 schema, storage layout, routing pipeline, and security invariants.
- [x] **PHP Agent Core (`php-src/`)**:
  - `PluginManifestValidator.php`: Schema `1.0`/`1.1`, `site` block validation, `site_app` capability, `plugin.upgraded` hook.
  - `PluginArchiveService.php`: `site.docroot` static/PHP separation verification and immutable `site.zip` preservation.
  - `PluginContext.php` & `PluginStore.php`: Per-domain SQLite (`storage/domains/<host>/data/<slug>.sqlite`), domain-scoped KV (`__dom:<host>:*`), pre-upgrade `.sqlite.bak` snapshots, domain KV purge.
  - `PluginRuntime.php` & `PluginManager.php`: Pinned-version loading, domain route dispatch, `plugin.upgraded` event + snapshot trigger, `deploySiteAppToDomain()`.
  - `DomainRecord.php`, `DomainStore.php`, `DomainManager.php`, `DomainRegistry.php`, `ZipSiteHandler.php`, `FrontController.php`: `plugin_site` mode, `bindPluginSite()`, `rollbackPluginSite()`, static-first + `/api/*` + dynamic fallback + cache coherence + safe-mode degradation.
  - `Application.php` & `McpServer.php`: Actions & `root_admin` MCP tools (`domains.plugin_site.deploy`, `domains.plugin_site.bind`, `domains.plugin_site.rollback`).
  - `php-src/tests/plugin_site_test.php`: Standalone PHP 8.1+ test suite (ready to execute on any host with PHP 8.1+ CLI, `pdo_sqlite`, and `zip`).
- [x] **TypeScript Shared Lib, Control Plane MCP & Built-in Example**:
  - `lib/pluginManifest.ts` & `lib/domainValidation.ts`: Mirror v1.1 `site` validation, archive pre-flight checks, and `plugin_site` domain form validation.
  - `lib/plugins/siteAppStarterPlugin.ts` & `lib/examplePlugins.ts`: Complete downloadable **Site App Starter** (`site-app-starter`) with `site/` static UI + `/api/*` SQLite CRUD + dynamic SSR fallback + `plugin.upgraded` migration.
  - `lib/server/phpClient.ts`, `lib/server/phpTransport.ts`, `lib/server/mcpServer.ts`: Wire Control Plane actions and MCP tools.
- [x] **Admin Console UI (`components/`)**:
  - `DomainsPanel.tsx` & `DomainPluginSiteSection.tsx`: `Plugin Site` mode filter/editor, Bind Installed Plugin OR Deploy Site App ZIP/URL/Git (with instant JSZip pre-flight scan), and Rollback Pinned Version action.
  - `PluginsPanel.tsx`: Site App badges/metadata, `site-app` filter category, dynamic multi-file source preview, Validator v1.1 Site App template, and inline **Bind to Domain** drawer.
  - `mcpDocsData.ts`: Document new Site App MCP tools (89-tool parity with `McpServer.php`).
- [x] **Tests & Docs Upgrade**:
  - Extended TypeScript unit tests (`pluginManifest`, `domainValidation`, `examplePlugins`, `pluginRegistry`, `mcpServer`, `phpTransport`, `phpSrc` — 116/116 passing).
  - Upgraded `/docs/plugins/*` and `/docs/multi-domain/*`.
  - Verified build, lint, and live Console UI flows.
