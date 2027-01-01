# PapiHost PHP Shared Hosting Agent (`php-src`)

Lightweight, zero-dependency PHP 8.1+ management agent designed for standard shared hosting (cPanel, Plesk, OVH, Hostinger, o2switch, IONOS, SiteGround) with strict **DocumentRoot isolation**.

## Directory Structure

```text
php-src/
├── public/                    # <-- Set as web server DocumentRoot (ONLY 2 public files)
│   ├── .htaccess              # Minimal IONOS-safe dotfile deny, Authorization forwarding & index.php catch-all
│   └── index.php              # Minimal 6-line front controller delegating to PapiHost\FrontController
├── config/                    # Confidential (outside public/)
│   ├── .htaccess              # Defense-in-depth HTTP deny
│   ├── config.example.php     # Configuration template
│   └── config.php             # Live secrets & credentials (generated or copied on server)
├── src/                       # Core PSR-4 classes (outside public/)
│   ├── Actions/               # Modular domain REST + MCP action groups (ActionGroupInterface, ActionRegistry, ToolSpec + 5 domain groups)
│   ├── AgentHubManager.php    # Shared multi-agent standards KB & feature requests (SQLite + MariaDB)
│   ├── Application.php        # Signed REST API kernel & shared action router (/api, /api/<action>)
│   ├── ContactMailer.php      # CSRF-protected contact form validator & mailer
│   ├── Core/                  # Canonical static utilities (AgentConfig, AtomicFileStore, HardenedHttpClient, SqliteConnectionFactory, SqlGuard, ServiceContainer)
│   ├── DatabaseManager.php    # Parameterized PDO inspector & query runner
│   ├── Deployer.php           # Atomic bundle deploy, full-project ZIP upgrades & rollback
│   ├── FileManager.php        # Confined file CRUD, atomic writes & search
│   ├── FrontController.php    # Single HTTP router dispatching /, /_heartbeat, /mcp, /api/*, /_plugins/*, /robots.txt, /sitemap.xml
│   ├── HeartbeatManager.php   # Hardened public /_heartbeat wake-up guard, task runner & periodicity stats
│   ├── LandingPage.php        # Public landing page renderer & contact form handler
│   ├── MailService.php        # Outbound PHP mail() & optional SMTP relay with guardrails
│   ├── MariaDbManager.php     # Encrypted multi-database MariaDB registry + site/workspace grants
│   ├── McpServer.php          # Native PHP Streamable HTTP MCP server (2025-03-26 / 2025-06-18)
│   ├── MemberManager.php      # SQLite-backed member registry & quota management
│   ├── NotFoundMonitor.php    # Size-capped NDJSON 404 spool & heartbeat compactor (SEO vs. probes)
│   ├── Plugins/               # ZIP plugin engine (manifest validator, managed PSR-4 PluginAutoloader, token scanner, SSRF fetch, SQLite store, runtime)
│   ├── Security.php           # HMAC-SHA256 auth, MCP Bearer auth, nonce replay guard & path confinement
│   ├── SeoControl.php         # Dynamic robots.txt, sitemap.xml, and meta robots toggle
│   ├── SystemInspector.php    # Runtime telemetry, log tailing & allowlisted cron runner
│   └── WorkspaceManager.php   # Isolated per-member SQLite DBs & ZIP archive VFS
├── bin/                       # CLI-only utilities (outside public/)
│   └── cron.php               # Scheduled CLI crontab runner
├── storage/                   # Confidential runtime state (outside public/)
│   ├── .htaccess              # Defense-in-depth HTTP deny
│   ├── data/                  # Nonces, rate limits, audit log, mail logs, members.sqlite, plugins.sqlite, mariadb.sqlite & hub.sqlite
│   ├── backups/               # Pre-write and pre-deploy rollback snapshots
│   ├── plugins/               # Versioned ZIP plugin installations & private staging (outside public/)
│   └── workspaces/            # Per-member isolated SQLite databases & workspace.zip VFS
└── bootstrap.php              # PSR-4 autoloader & config loader (outside public/)
```

## Direct PHP MCP Server (`/mcp`)

Any standard MCP client (Gemini CLI, Claude Desktop, Cursor, VS Code, MCP Inspector) can connect **directly** to your PHP shared host with zero Node.js middleman:

- **Endpoint**: `https://your-domain.example/mcp` (or `https://your-domain.example/index.php?__route=mcp` if `mod_rewrite` is disabled)
- **Transport**: Streamable HTTP (`2025-03-26` / `2025-06-18`)
- **Authentication**: `Authorization: Bearer <MCP_TOKEN>` configured via `mcp.token` in `config/config.php` or the `PAPIHOST_MCP_TOKEN` server environment variable.

```json
{
  "mcpServers": {
    "applh": {
      "url": "https://your-domain.example/mcp",
      "transport": "streamable-http",
      "headers": {
        "Authorization": "Bearer YOUR_PHP_MCP_TOKEN"
      }
    }
  }
}
```

### Modular Domain Action & MCP Tool Registry (`src/Actions/`)

To keep `Application.php` and `McpServer.php` maintainable and minimize context overhead for AI coding agents, domain-specific REST handlers, MCP tool mappings, MCP JSON Schema definitions (`ToolSpec::def()`), write-action guards, and 3-tier RBAC lists are co-located in PSR-4 autoloaded domain modules under `src/Actions/`:

- **`ActionGroupInterface.php` & `ToolSpec.php`**: Contract and static tool-schema builder shared across domain modules.
- **`ActionRegistry.php`**: Prefix-routed, lazily instantiated dispatcher (`REST_PREFIX_MAP` and `MCP_PREFIX_MAP`) that only loads the specific domain group needed for a request and exposes `groupSummary()` in `papihost_server_status`.
- **Domain Groups (5 cohesive modules)**:
  - `DomainsActionGroup.php` (`domains.*`, `domains.forms.*` — 25 REST actions / 25 MCP tools)
  - `PluginsActionGroup.php` (`plugins.*` — 21 REST actions / 19 MCP tools)
  - `HubActionGroup.php` (`hub.*` — 21 REST actions / 20 MCP tools)
  - `MariaDbActionGroup.php` (`db.mariadb.*` — 11 REST actions / 11 MCP tools)
  - `WorkspaceActionGroup.php` (`workspace.*` — 36 REST actions / 36 MCP tools; `member_id` is consistently optional for member-scoped tokens and required/validated for admin tokens)

Adding a new domain or tool requires editing only its single `src/Actions/<Domain>ActionGroup.php` file (and registering a new prefix in `ActionRegistry.php` if introducing a brand-new domain).

### Strict Argument Validation, Deterministic Schema Hash & Workspace Quotas (v1.6.1)

- **Strict Unknown-Argument Validation (`additionalProperties: false`)**: Every compiled `ToolSpec` emits `additionalProperties: false`, and `McpProtocol::validateToolArguments()` rejects unexpected arguments with JSON-RPC `-32602` (`data.unexpected_keys` + `data.allowed_keys`) on security validators (including `papihost_plugins_validate` so `code` vs `php_code` can never silently skip `security_scan`) and mutating tools while continuing to normalize recognized camelCase/shorthand aliases whose canonical target exists on the tool.
- **Deterministic `tools_schema_hash` & `tools_count`**: `McpProtocol::computeToolsSchemaHash()` computes a canonical SHA-256 digest over the sorted `tools/list` surface for the authenticated tier and exposes `tools_count` + `tools_schema_hash` in `papihost_server_status`, `mcp://health`, `papihost://health`, and `papihost_hub_digest`.
- **Workspace Upload Limits in `mcp://quotas` (`papihost://quotas`) & `papihost_workspace_status`**: Populates `max_single_file_bytes`, `workspace_quota_bytes`, `used_bytes`, `free_bytes`, `active_file_count`, and `disallowed_extensions` (from `Core\BinaryUploadValidator::disallowedExtensions()`).
- **PHP Verification Suite**: Run `php php-src/tests/v161_parity_test.php` on PHP 8.1+ (`pdo_sqlite` + `zip`).

## Requirements

- PHP 8.1 or newer
- Standard extensions: `json`, `openssl`, `pdo_sqlite` (or `pdo_mysql`), and `zip` (`ZipArchive` for full-project ZIP upgrades and member virtual filesystems)
- Apache (`public/.htaccess` included) or Nginx/LiteSpeed

## Quick Installation

1. Upload the `php-src/` bundle **outside** your existing public web directory (for example `/home/youruser/papihost/`).
2. Point your domain or management subdomain's **DocumentRoot** to `/home/youruser/papihost/public` (in cPanel Domains, Plesk Hosting Settings, or Nginx `root`).
3. Copy `config/config.example.php` to `config/config.php` (or use the PapiHost dashboard's pre-configured ZIP download, which places `config/config.php` outside `public/`).
4. Set `site_root` and `mcp.token` in `config/config.php` (or set `PAPIHOST_MCP_TOKEN` in your hosting environment).
5. Connect any standard MCP client directly to `https://your-domain.example/mcp`, or register `https://your-domain.example` in the PapiHost **Hosts** panel.

## CLI Cron Usage

Because `bin/cron.php` sits outside `public/` and enforces `PHP_SAPI === 'cli'`, invoke scheduled jobs from your hosting panel's crontab:

```bash
php /home/youruser/papihost/bin/cron.php <job_id>
```

For remote authenticated execution over HTTPS, send a signed request to `/api/cron.run` or invoke `papihost_run_cron` over `/mcp`.

## Public Heartbeat (`/_heartbeat`) & 404 Monitor

Shared PHP hosts without native crontab can wake scheduled tasks safely via the dedicated public endpoint `GET /_heartbeat` (for example from the included hourly GitHub Actions workflow `.github/workflows/applh-heartbeat.yml`):

- **DoS-Hardened Wake-Up (`src/HeartbeatManager.php`)**: Enforces a file-mtime cooldown stamp (`heartbeat.cooldown_sec`, default 60s) and non-blocking `flock()` before running due workspace schedules (with atomic SQLite lease claims), plugin cron hooks, cache GC, and 404 spool compaction. Always returns a constant-shape `200 {"ok":true}` (`Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow`) without exposing internal counters publicly.
- **Size-Capped 404 Monitor (`src/NotFoundMonitor.php`)**: Appends live 404 responses in <1 ms to `storage/data/notfound_spool.ndjson` (hard 1 MB cap, query strings stripped, no `Authorization`/`Cookie` capture, daily-salted truncated IP hash). Every `/_heartbeat` (or manual `papihost_notfound_compact`) drains and aggregates the spool into bounded `storage/data/notfound_stats.json`, separating **SEO broken links** (with referers and search-crawler hits) from **attack probes** (with 24h burst scanner alerts) and browser noise.
- **Private Observability**: Inspect live timestamps, drift, and success rate via `papihost_heartbeat_stats` (or Console `/console/heartbeat`), and inspect/compact 404 metrics via `papihost_notfound_stats` / `papihost_notfound_compact` (or Console `/console/404`).
- **PHP Test Suites**: Run `php php-src/tests/heartbeat_test.php` and `php php-src/tests/notfound_monitor_test.php` on PHP 8.1+ (`pdo_sqlite`).
- **Full Guide**: See [`../docs/heartbeat-and-404-monitoring.md`](../docs/heartbeat-and-404-monitoring.md).

## Security Architecture

- **DocumentRoot Isolation**: Only `public/index.php` (6 lines) and a minimal `public/.htaccess` reside in `public/`. All application code, routing (`FrontController`), landing page markup (`LandingPage`), config (`config/config.php`), CLI scripts (`bin/`), and runtime storage (`storage/`) live outside the document root, with defense-in-depth `.htaccess` deny rules in `config/` and `storage/`.
- **Native MCP Bearer Auth & Origin Guard**: `/mcp` requires constant-time Bearer token validation (`mcp.token`, scoped `mcp.tokens`, or `PAPIHOST_MCP_TOKEN`), enforces rate limiting and audit logging, and blocks unauthorized cross-origin requests.
- **HMAC-SHA256 Signed REST API**: Every `/api/<action>` call (such as `/api/agent.upgrade`) is signed over `METHOD`, `action`, `timestamp`, `nonce`, and `sha256(body)`.
- **Replay Protection**: Rejects timestamps older than 5 minutes and deduplicates nonces in `storage/data/nonces.json`.
- **Strict Path Confinement**: Resolves canonical paths via `realpath()`, blocks directory traversal and sensitive filenames (`config.php`, `.env`, `.htpasswd`), and prevents access to PapiHost's own private directories even if `site_root` is a parent folder.
- **Automatic Backups**: File edits, multi-file bundles, and full-project ZIP upgrades snapshot existing files into `storage/backups/` for one-click rollback (including cleaning up newly created files on ZIP upgrade rollback).
- **Read-Only & DB Write Guards**: Optional `read_only` and `allow_db_writes` flags protect production hosts.

## ZIP Plugin System (`src/Plugins/` & `/_plugins/*`)

PapiHost includes a native ZIP-based PHP plugin engine extracted strictly outside `public/` (`storage/plugins/installed/<slug>/<version>/`) with SQLite registry and isolated per-plugin KV storage (`storage/data/plugins.sqlite`):

- **Three Install Channels + Private Repos**: Direct `.zip` upload (inline or chunked staging via `plugins.zip.stage`), direct HTTPS `.zip` URL, or Git repository URL (GitHub, GitLab, Bitbucket, Codeberg with optional branch/tag `git_ref`, monorepo `subpath`, and named server-side `credential_id` profiles in `config.php`).
- **Defense in Depth, Managed PSR-4 Autoloading & Ed25519 Signing**: `plugin.json` Schema v1.0 / v1.1 / v1.2 validation (with slug-scoped `autoload.psr-4` under `PapiHostPlugin\<PascalSlug>\` via `PluginAutoloader`), hardened static PHP security scanning via `token_get_all()` (blocking shell/eval primitives and flagging Reflection, dynamic variable calls, and direct internal `PapiHost\*` core access), dual-mode Ed25519 detached archive signature verification (`ext-sodium` + `bin/plugin_sign.php`), SSRF IP-pinned downloads (`ProxySecurityGuard::resolveAndValidatePublicIps()` + `CURLOPT_RESOLVE`), Zip Slip / symlink / Zip Bomb rejection, automatic error circuit breaker (`max_runtime_errors`), and instant `plugins.safe_mode` kill-switch in `config/config.php`.
- **Per-Domain Scoping & Static Registries**: Scope installed plugins host-wide or per-domain allowlist with per-domain enable/disable and merged settings overrides (`plugin_domain_overrides`), and fetch/check updates from static `papihost.plugin_registry/v1` JSON feeds.
- **Hooks, Routes & Custom MCP Tools**: Plugins can hook into `http.response_headers`, `front_site.before_render`, `front_site.html_filter`, `front_site.after_render`, `front_site.not_found`, `domain.published`, and plugin lifecycle events, mount HTTP endpoints under `/_plugins/<slug>/*` (admin-protected by default), and register namespaced `plugin_<slug>_*` MCP tools discovered dynamically by `/mcp`.
- **Native MCP Ecosystem Control**: Exposes 19 `papihost_plugins_*` tools, the `papihost://plugins` resource, and the `manage-plugin-lifecycle` prompt on `/mcp`.
- **PHP Test Suite & Signing CLI**: Run `php php-src/tests/plugins_test.php` on PHP 8.1+ (`pdo_sqlite` + `zip`), and `php php-src/bin/plugin_sign.php keygen|sign|verify` to sign release ZIPs.

See [`../docs/plugins/README.md`](../docs/plugins/README.md), [`../docs/plugins/ARCHITECTURE.md`](../docs/plugins/ARCHITECTURE.md), [`../docs/plugins/PLUGIN_MANIFEST_V1.json`](../docs/plugins/PLUGIN_MANIFEST_V1.json), and [`../docs/plugins/BEST_PRACTICES.md`](../docs/plugins/BEST_PRACTICES.md) for full specifications and authoring guidance.

## Multi-Database MariaDB Registry & Access Grants (`src/MariaDbManager.php`)

PapiHost includes an encrypted multi-database MariaDB registry (`storage/data/mariadb.sqlite`, AES-256-GCM at rest) so shared-hosting operators can register multiple MariaDB databases once and grant scoped `read_only` or `read_write` access per domain (`PluginContext::getMariaDb()` with the `storage_mariadb` capability) and per member workspace (`papihost_workspace_mariadb_list` / `papihost_workspace_mariadb_query`).

- **PHP Test Suite**: Run `php php-src/tests/mariadb_test.php` on PHP 8.1+ (`pdo_sqlite` + `openssl`).
- **Full Documentation**: See [`../docs/mariadb/README.md`](../docs/mariadb/README.md) for provider setup (IONOS, cPanel, OVH, Hostinger, o2switch, Plesk), SQLite vs MariaDB guidance, security best practices, and 8 project blueprints.

## Shared Multi-Agent Hub (`src/AgentHubManager.php`)

PapiHost includes a central multi-agent knowledge base and feature-request roadmap directly on `/mcp` so AI agents working across different projects can share proven engineering standards and request new central MCP server features:

- **Dual Storage Backend**: Defaults to zero-config SQLite (`storage/data/hub.sqlite`, NFS-safe `DELETE` journal mode + FTS5) and supports optional `root_admin` binding to any registered MariaDB alias (`MariaDbManager`, InnoDB + `FULLTEXT`, configurable `table_prefix`, idempotent SQLite-to-MariaDB migration) without ever exposing raw hub SQL to member agents.
- **Native MCP Surface**: Exposes 20 `papihost_hub_*` / `papihost_kb_*` / `papihost_features_*` tools, 4 shared resources/templates (`papihost://standards/onboarding`, `papihost://standards`, `papihost://standards/{slug}`, `papihost://feature-requests`), and 3 workflow prompts (`onboard-project-agent`, `publish-best-practice`, `propose-platform-feature`).
- **Built-In Guardrails**: Server-side secret scanner, verified-only onboarding bundle, optimistic version locking with revision history, and server-derived actor attribution.
- **PHP Test Suite**: Run `php php-src/tests/agent_hub_test.php` on PHP 8.1+ (`pdo_sqlite`).
- **Full Documentation**: See [`../docs/agent-hub/README.md`](../docs/agent-hub/README.md) and [`../docs/agent-hub/IMPLEMENTATION_PLAN.md`](../docs/agent-hub/IMPLEMENTATION_PLAN.md).

## Cache Subsystem Documentation (IONOS Shared Hosting)

For the planned two-tier caching layer (multi-domain public front-site cache + private workspace ZIP extraction cache), see [`../docs/php-cache/README.md`](../docs/php-cache/README.md).
