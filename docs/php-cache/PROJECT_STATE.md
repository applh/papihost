# Project State Tracker (`PapiHost` PHP Cache Subsystem)

> **Instructions**: Attach this file at the start of every Google AI Studio conversation and replace the latest sprint section with the handoff block generated at the end of each conversation.

## Current Status
- **Active Phase**: Ready to start **Sprint 1**
- **Target Runtime**: PHP 8.1+ on IONOS Shared Hosting (Apache 2.4, `pdo_sqlite`, `zip`, `fileinfo`, OPcache; zero Composer dependencies)
- **Next Conversation Mode**: **Build / Code Mode** (Thinking: Medium, Temperature: `0.2`)

---

## Sprint 0 Baseline (Existing `php-src/` Codebase)

- **Autoloader & Constants** (`php-src/bootstrap.php`):
  - PSR-4 prefix `PapiHost\` -> `php-src/src/` (automatically resolves `PapiHost\Cache\*` -> `php-src/src/Cache/*.php`).
  - Constants: `PAPIHOST_ROOT`, `PAPIHOST_PUBLIC_DIR`, `PAPIHOST_CONFIG_DIR`, `PAPIHOST_STORAGE_DIR`, `PAPIHOST_SRC_DIR`, `PAPIHOST_BIN_DIR`.
  - Functions: `PapiHost\resolveConfigPath()`, `PapiHost\isConfigured()`, `PapiHost\loadConfig()`.
- **Public Entry Point** (`php-src/public/`):
  - `public/index.php` (6 lines) -> `(new PapiHost\FrontController())->handle()`.
  - `public/.htaccess`: denies dotfiles, forwards `HTTP_AUTHORIZATION`, routes non-file/non-dir requests to `index.php`.
- **Routing** (`php-src/src/FrontController.php`):
  - Routes `/mcp`, `/api`, `/api/<action>`, `/robots.txt`, `/sitemap.xml`, `/` (`LandingPage`), else `404`.
- **Workspaces** (`php-src/src/WorkspaceManager.php`):
  - Per-member directory: `storage/workspaces/<member_id>/` containing `db/<name>.sqlite` (`PRAGMA journal_mode = DELETE`), `vfs/workspace.zip`, and `vfs/.vfs.lock`.
  - Mutation methods needing future cache invalidation hook: `writeVfsFile()`, `deleteVfsPath()`, `importVfsZip()`, `purgeWorkspace()`.
- **Auth & Config** (`php-src/config/config.example.php`, `php-src/src/Security.php`):
  - Supports HMAC REST API auth and scoped MCP Bearer tokens (`mcp.token` and `mcp.tokens` with `scope => 'member'`, `member_id`).
- **CLI Cron** (`php-src/bin/cron.php`):
  - Invokes allowlisted `cron_jobs` via `php php-src/bin/cron.php <job_id>` (and remotely via `/api/cron.run` / MCP `papihost_run_cron`).

---

## Completed Sprints Log

- [ ] **Sprint 1**: Core Foundations (`CacheConfig`, `CacheException*`, `SafePath`, `DomainRegistry`, `public/cache/public/.htaccess`)
- [ ] **Sprint 2**: SQLite Hybrid Store (`CacheEntry`, `CacheStore` with `<= 64 KB` BLOB / `> 64 KB` disk + `flock()`)
- [ ] **Sprint 3**: Secure Lazy ZIP Extractor (`ZipCacheExtractor` + `WorkspaceManager` invalidation hook)
- [ ] **Sprint 4**: HTTP Responder (`WorkspaceAccessInterface`, `MemberWorkspaceAccess`, `HttpFileResponder` with `304` & `206 Range`)
- [ ] **Sprint 5**: Multi-Domain Public Cache (`PublicPageCache`, `FrontController` Stage-1 integration, `public/.htaccess` bypass, `config.example.php`)
- [ ] **Sprint 6**: LRU Garbage Collector (`CacheGarbageCollector`, `bin/jobs/cache_gc.php`, Security Audit, `IONOS_DEPLOYMENT.md`)

---

## Public API Signatures (Update After Each Sprint)

_None yet — populate after completing Sprint 1._
