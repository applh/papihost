# Project State Tracker (`PapiHost` Multi-Domain Management)

> **Phase 1 Status (`single_html` + `proxy`)**: **Implemented** — Sprints 1–6 completed across PHP agent, Next.js Console, tests, and IONOS documentation.
>
> **Phase 2 Status (`zip_site` — Upload, GitHub Repo & Direct URL + Document Root Selection)**: **Implemented / Production Ready** — Q8–Q12 locked; **Sprints 7–12 completed** across PHP agent, Next.js Console, automated verification suites (`lib/domainValidation.test.ts` + `php-src/tests/multi_domain_test.php`), and IONOS runbook.

---

## Phase 1 Confirmed Architectural Decisions (All Accepted)

- **Q1 — Management Surface**: Option A — PHP Signed REST API (`/api/domains.*`) + Root-Admin MCP Tools (`/mcp`) + Next.js Console `DomainsPanel`.
- **Q2 — Proxy Scope**: Option A — Read-only `GET`/`HEAD` pass-through + optional `PublicPageCache`.
- **Q3 — Management-Plane Isolation**: Option A — Restrict `/api`, `/mcp`, `/workspace` to explicit `management_hosts` (backward-compatible when empty).
- **Q4 — Persistence**: Option A — SQLite (`storage/data/domains.sqlite`, `PRAGMA journal_mode = DELETE`, `busy_timeout = 5000`) + atomic OPcache `DomainRegistry` compile (`config/domains.cache.php`) + atomic disk HTML outside `public/` (`storage/domains/<host>/index.html`).
- **Q5 — Canonical Redirects**: Option A — `301` alias redirect to primary host by default (configurable per domain via `canonical_redirect`).
- **Q6 — Proxy Rewriting**: Option A — Rewrite upstream `Location` redirects only; keep HTML body untouched.
- **Q7 — Docs Pack**: Option A — Created `docs/multi-domain/` mirroring `docs/php-cache/` and executed Sprints 1–6.

---

## Phase 2 Confirmed Architectural Decisions (Q8–Q12 Accepted)

- **Q8 — Delivery Engine**: Option A — Lazy Serve-From-ZIP (`storage/domains/<host>/site.zip`, 1 inode) + On-Demand Tier-1 `PublicPageCache` Materialization (`0 ms` Apache hits).
- **Q9 — Upload & Folder Inspection UX**: Option A — Dual Inspection (instant browser folder picker via `jszip` + authoritative PHP `domains.zip.inspect`) + Chunked Base64 Staging (`1.5 MB` raw chunks) + GitHub Repo / Direct HTTPS ZIP URL fetching (`domains.zip.fetch_url`).
- **Q10 — Executable & Sensitive Files Inside Uploaded ZIP**: Option A — Static-Only Skip & Warn (hard-reject Zip Slip / symlinks / Zip Bombs; skip and warn on `.php`, `.phtml`, `.phar`, `.htaccess`, `.env`, `__MACOSX/`, dotfiles).
- **Q11 — Client-Side SPA Routing Fallback**: Option A — Per-Domain Opt-In `zip_spa_fallback` Toggle (extensionless 404 -> `<zip_docroot>/index.html` served via PHP with `ETag`/`304`, without polluting `PublicPageCache`).
- **Q12 — Direct ZIP URL Host Allowlist Default**: Option A — Allow any public **HTTPS** host by default (guarded per redirect hop by `ProxySecurityGuard::resolveAndValidateTarget()` + `CURLOPT_RESOLVE` IP pinning + `CURLPROTO_HTTPS` + `max_zip_bytes` streaming cap), with optional `domains_manager.allowed_zip_hosts` in `config.php` for strict host lockdown.

---

## Sprint Progress Log

### Phase 1 — Single HTML & Site Proxy (Completed)
- [x] **Sprint 1**: Dynamic Domain Store, Validation & OPcache Compilation (`DomainRecord`, `DomainStore`, `DomainManager`, extended `DomainRegistry`)
- [x] **Sprint 2**: Single-HTML Storage, Serving & Public Cache Integration (`SingleHtmlHandler`, atomic disk writes outside `public/`)
- [x] **Sprint 3**: Hardened PHP cURL Reverse Proxy (`ProxySecurityGuard`, `ReverseProxyHandler`, IP pinning, redirect rewrite, `probeUpstream`)
- [x] **Sprint 4**: Root Admin REST API, `ROOT_ADMIN_ONLY_TOOLS` MCP (`8` tools), `management_hosts` Gate & Host-Aware `SeoControl`
- [x] **Sprint 5**: Next.js Console `DomainsPanel`, `phpClient.ts` allowlist & `lib/domainValidation.ts` + `lib/domainValidation.test.ts`
- [x] **Sprint 6**: `php-src/tests/multi_domain_test.php`, `IONOS_DEPLOYMENT.md`, `AI_STUDIO_PLAYBOOK.md` & end-to-end verification

### Phase 2 — ZIP Archive Site (Upload, GitHub Repo & Direct URL) & Document Root Selection
- [x] **Sprint 7**: Additive SQLite Migration (`PRAGMA table_info` + 8 `zip_*` columns incl. `zip_source_type`, `zip_source_url`), `DomainRecord::MODE_ZIP_SITE`, `DomainRegistry` `zip_*` compilation, `DomainManager` metadata preservation & `config.example.php` limits
- [x] **Sprint 8**: `DomainZipService` (chunked staging, GitHub/direct HTTPS URL fetch with `ProxySecurityGuard` IP pinning, central-directory folder tree inspection, atomic `site.zip` publish, instant docroot switch) & `DomainManager` wiring
- [x] **Sprint 9**: `PublicPageCache::putFromStream()`, lazy `ZipSiteHandler` (docroot confinement, `getStreamIndex()`, `ETag`/`304`, optional SPA fallback) & `FrontController` dispatch
- [x] **Sprint 10**: Root Admin REST API (`domains.zip.*` incl. `fetch_url`), `ROOT_ADMIN_ONLY_TOOLS` MCP (`papihost_domains_zip_*`), `phpClient.ts` allowlist & 60 s timeout
- [x] **Sprint 11**: Next.js Console `DomainZipPicker` (Upload `.zip` + GitHub Repo + Direct ZIP URL tabs, `jszip` folder tree, chunk uploader, docroot switcher & 1-click re-sync), `lib/domainValidation.ts` + unit tests, `DomainsPanel` 3rd mode
- [x] **Sprint 12**: Adversarial ZIP & remote-URL security audit (5 hardening fixes applied), Phase 2 fixtures (`Tests 7–15`) in `php-src/tests/multi_domain_test.php`, and final IONOS runbook sign-off

---

## Sprint 7 Handoff Notes (Exact Implemented Signatures)

- **`PapiHost\Domains\DomainRecord`**:
  - Constants: `MODE_ZIP_SITE = 'zip_site'`, `ZIP_SOURCE_UPLOAD = 'upload'`, `ZIP_SOURCE_GITHUB = 'github'`, `ZIP_SOURCE_URL = 'url'`, `ALLOWED_ZIP_SOURCE_TYPES`.
  - New readonly properties (defaulted for backward compatibility): `string $zipDocroot = ''`, `?string $zipSha256 = null`, `int $zipSizeBytes = 0`, `int $zipFileCount = 0`, `?string $zipUpdatedAt = null`, `bool $zipSpaFallback = false`, `string $zipSourceType = 'upload'`, `?string $zipSourceUrl = null`.
  - `toRegistryEntry(?string $htmlFilePath, ?string $zipFilePath = null): array` exports `zip_file`, `zip_docroot`, `zip_sha256`, `zip_spa_fallback`.
- **`PapiHost\Domains\DomainStore`**:
  - Idempotent `migrateSchema(\PDO $pdo)` runs `PRAGMA table_info(domains)` and adds missing `zip_docroot`, `zip_sha256`, `zip_size_bytes`, `zip_file_count`, `zip_updated_at`, `zip_spa_fallback`, `zip_source_type`, `zip_source_url` columns.
  - Added `updateZipMetadata(string $host, string $zipDocroot, ?string $zipSha256, int $zipSizeBytes, int $zipFileCount, ?string $zipUpdatedAt, bool $zipSpaFallback, string $zipSourceType, ?string $zipSourceUrl, string $updatedAt): bool`.
  - Added `updateZipDocroot(string $host, string $zipDocroot, int $zipFileCount, bool $zipSpaFallback, string $zipUpdatedAt, string $updatedAt): bool`.
- **`PapiHost\Cache\DomainRegistry`**:
  - `normalizeDomains()` auto-detects `zip_site` when `zip_file` is present and exports `zip_file`, `zip_docroot`, `zip_sha256`, `zip_spa_fallback`.
- **`PapiHost\Domains\DomainManager`**:
  - `listDomains()` adds `summary['zip_site']` and per-domain `zip_present`; `upsertDomain()` preserves existing `zip_*` metadata and supports `zip_spa_fallback`; `rebuildRegistry()` compiles `zip_file`; added `resolveZipFilePath(string $host): string` and `hasZipFile(string $host): bool`.
- **`php-src/config/config.example.php`**:
  - Added `domains_manager` keys: `max_zip_bytes`, `max_zip_uncompressed_bytes`, `max_zip_single_file_bytes`, `max_zip_files`, `staged_zip_ttl_sec`, `allowed_zip_hosts`.

## Sprint 8 Handoff Notes (Exact Implemented Signatures)

- **`PapiHost\Domains\DomainZipService`** (`php-src/src/Domains/DomainZipService.php`):
  - `stageZipChunk(array $params): array` — Sequential base64 chunk staging into `storage/domains/_staging/dzip_<16hex>.zip` + `.json` sidecar with 1 h TTL pruning, `max_zip_bytes` enforcement, SHA-256 verification, and `ZipArchive::RDONLY` validation on final chunk.
  - `resolveRemoteZipUrl(string $rawUrl, ?string $branch = null, array $blockedHosts = []): array` — Normalizes GitHub repo (`owner/repo`, `.git`), `/tree/<ref>`, `/tree/<ref>/<subpath>` (extracting `suggested_subpath`), `/archive/`, `/releases/download/...zip`, `codeload.github.com`, and direct HTTPS `.zip` URLs; strips `#fragment` and sensitive query tokens for persisted `source_url`.
  - `fetchZipFromUrl(string $rawUrl, ?string $branch = null, ?string $expectedSha256 = null, array $blockedHosts = [], ?callable $dnsResolver = null, ?callable $httpFetcher = null): array` — HTTPS-only, port-443-only cURL download with manual redirect loop (max 5 hops), per-hop `ProxySecurityGuard::resolveAndValidateTarget()` + `CURLOPT_RESOLVE` IP pinning + optional `allowed_zip_hosts` enforcement + streaming `max_zip_bytes` cap; runs `inspectZipFolders()` immediately and returns `upload_id`, `suggested_docroot`, and `inspection`.
  - `inspectStagedUpload(string $rawUploadId, ?string $selectedDocroot = null): array`
  - `inspectZipFolders(string $zipPath, ?string $selectedDocroot = null, ?string $suggestedSubpath = null): array` — Scans `ZipArchive::RDONLY`; hard-rejects Zip Slip, POSIX symlinks (`0120000`), non-regular entries, and Zip Bomb limits; skips & warns on executables/configs (`.php`, `.phtml`, `.phar`, `.htaccess`, `.env`, double-extension scripts), dotfiles, and `__MACOSX/`; returns sorted `folders`, `candidate_docroots`, `suggested_docroot`, and `warnings`.
  - `normalizeDocroot(string $rawDocroot): string`, `publishStagedZip(string $host, string $rawUploadId, string $rawDocroot = '', ?string $overrideSourceType = null, ?string $overrideSourceUrl = null): array`, `deleteSiteZip(string $host): void`, `validateUploadId(string $rawUploadId): string`.
- **`PapiHost\Domains\DomainManager`** (`php-src/src/Domains/DomainManager.php`):
  - Injects `DomainZipService` (optional 6th constructor param), exposes `zipService()`, adds `max_zip_*` and `allowed_zip_hosts` to `listDomains()['summary']`.
  - Added `stageZip(array $params): array`, `fetchZipFromUrl(string $rawUrl, ?string $branch = null, ?string $expectedSha256 = null, ?callable $dnsResolver = null, ?callable $httpFetcher = null): array` (passing management + managed domains/aliases as self-blocked hosts), `inspectZip(?string $uploadId = null, ?string $rawHost = null, ?string $selectedDocroot = null): array`, `publishZip(array $input): array`, and `setZipDocroot(string $rawHost, string $rawDocroot, ?bool $zipSpaFallback = null): array`.
  - `deleteDomain()` now removes both `index.html` and `site.zip`.

## Sprint 9 Handoff Notes (Exact Implemented Signatures)

- **`PapiHost\Cache\PublicPageCache`** (`php-src/src/Cache/PublicPageCache.php`):
  - Added `putFromStream(string $host, string $uri, mixed $stream, ?int $maxBytes = null): string` — Streams open PHP resources in 64 KB chunks to a hidden dot-prefixed temp file (`LOCK_EX`), enforces `maxBytes` ceiling against forged headers, sets mode `0644`, and atomically `rename()`s into `public/cache/public/<host><uri>` without closing the caller's stream.
- **`PapiHost\Domains\ZipSiteHandler`** (`php-src/src/Domains/ZipSiteHandler.php`):
  - `prepareResponse(array $domainConfig, string $requestHost, string $rawUriPath, array $server): array` — Returns `{ status, headers, sendBody, file_path, body, cache_uri, cached_path, zip_stream }`.
  - Enforces `GET`/`HEAD` (`405`), `SafePath::normalizePublicUri()`, strict `realpath()` confinement of `site.zip`, strict `zip_docroot` prefix confinement (sibling folders unreachable), POSIX regular-file check (symlinks rejected), `getStreamIndex()` (PHP 8.2+) binding, clean `/about` -> `/about/index.html` resolution, optional `zip_spa_fallback` (served with `X-PapiHost-SPA-Fallback: 1` and excluded from `PublicPageCache` to prevent file/dir collisions), zero-decompression `ETag`/`304`, `X-Robots-Tag`, streaming Tier-1 `PublicPageCache` materialization, and `zip_stream` fallback for uncached assets `> 512 KB`.
- **`PapiHost\FrontController`** (`php-src/src/FrontController.php`):
  - Dispatches `mode === 'zip_site'` to `ZipSiteHandler` inside `prepareFrontSiteResponse()` and adds `streamZipEntry()` in `tryHandleFrontSite()` for chunked 64 KB streaming of large uncached ZIP entries.

## Sprint 10 Handoff Notes (Exact Implemented Signatures)

- **`PapiHost\Application`** (`php-src/src/Application.php`):
  - Routed signed Root Admin REST actions: `domains.zip.stage` (`DomainManager::stageZip`), `domains.zip.fetch_url` (`DomainManager::fetchZipFromUrl`), `domains.zip.inspect` (`DomainManager::inspectZip`), `domains.zip.publish` (`DomainManager::publishZip`), and `domains.zip.docroot` (`DomainManager::setZipDocroot`).
- **`PapiHost\McpServer`** (`php-src/src/McpServer.php`):
  - Added `'domains.zip.stage'`, `'domains.zip.fetch_url'`, `'domains.zip.publish'`, and `'domains.zip.docroot'` to `WRITE_ACTIONS`.
  - Registered `'papihost_domains_zip_stage'`, `'papihost_domains_zip_fetch_url'`, `'papihost_domains_zip_inspect'`, `'papihost_domains_zip_publish'`, and `'papihost_domains_zip_set_docroot'` strictly inside `ROOT_ADMIN_ONLY_TOOLS`, mapped them in `mapToolToAction()`, updated `papihost_domains_list`/`upsert`/`delete` descriptions/schemas for `zip_site` & `zip_spa_fallback`, and exposed JSON schemas for all 5 ZIP tools in `getAllTools()`.
- **`PapiHost\SeoControl`** (`php-src/src/SeoControl.php`):
  - Verified host-aware `robots.txt` and `sitemap.xml` compatibility for `zip_site` domains (reads compiled `seo_allow_bots` & `primary_host` from `DomainRegistry` via `FrontController`; no changes needed).
- **`lib/server/phpClient.ts`**:
  - Added all 5 `domains.zip.*` actions to `ALLOWED_PHP_ACTIONS`, marked the 4 mutating actions (`stage`, `fetch_url`, `publish`, `docroot`) in `WRITE_ACTIONS` so read-only hosts block them on the Next.js control plane, and enabled the 60 s `isLongRunning` timeout for `action.startsWith('domains.zip.')`.

## Sprint 11 Handoff Notes (Exact Implemented Signatures)

- **`lib/domainValidation.ts` & `lib/domainValidation.test.ts`**:
  - Extended `ManagedDomainMode` with `'zip_site'` and added `ZipSourceType = 'upload' | 'github' | 'url'` plus ZIP size/chunk defaults (`DEFAULT_MAX_ZIP_BYTES`, `ZIP_STAGE_CHUNK_BYTES`).
  - Added `normalizeZipDocroot(rawDocroot)`, `parseGitHubOrZipUrl(rawUrl, branchOverride, blockedHosts)` (HTTPS-only, port-443-only, blocks private/loopback/metadata IPs, extracts GitHub repo/branch/subpath hints), and pure `buildZipFolderTree(entries, options)` (Zip Slip rejection, static-only skip & warn for executables/dotfiles/`__MACOSX/`, candidate `index.html` ranking & suggested subpath matching).
  - Updated `validateDomainForm()` for `zip_site` and `filterDomainsList()` to match `zip_docroot` and `zip_source_url`.
- **`components/papihost/types.ts`**:
  - Extended `ManagedDomainRecord` with `mode: 'single_html' | 'proxy' | 'zip_site'` and `zip_*` fields (`zip_docroot`, `zip_sha256`, `zip_size_bytes`, `zip_file_count`, `zip_updated_at`, `zip_spa_fallback`, `zip_source_type`, `zip_source_url`, `zip_present`), extended `ManagedDomainsSummary` with `zip_site` and server ZIP limits, and added `ZipFolderEntry`, `ZipInspectResult`, `ZipFetchUrlResult`, and `StagedZipInfo`.
- **`components/papihost/DomainZipPicker.tsx`**:
  - Implemented 3 archive source tabs: **Upload `.zip`** (instant client-side `jszip` folder inspection + Web Crypto SHA-256 + 1.5 MB chunked staging to `domains.zip.stage` + authoritative `domains.zip.inspect`), **GitHub Repo** (with optional branch/tag & live URL detection hint), and **Direct ZIP URL** (with optional SHA-256 verification) calling `domains.zip.fetch_url`.
  - Interactive folder tree with candidate `index.html` quick picks, folder search filter, security filter notices, manual docroot input, `zip_spa_fallback` toggle, post-publish **Switch Docroot Now** (`domains.zip.docroot`), and **Re-Sync from URL** when `zip_source_url` is set.
- **`components/papihost/DomainsPanel.tsx`**:
  - Upgraded routing mode switch to 3 modes (`Single HTML` | `Site Proxy` | `ZIP Site`), added `zip_site` summary count and filter tab, wired `domains.zip.publish` / `domains.zip.docroot` / MCP JSON copy, and surfaced `zip_docroot`, file count, archive size, source provenance, and SPA state in mobile and desktop views.

## Sprint 12 Audit & Sign-Off Notes

- **Audit Fixes Applied**:
  1. **`DomainZipService::inspectZipFolders()` & `ensureFolderEntries()`**: Added the `'name'` label on every inspected folder entry (`'/ (Archive Root)'` for root, leaf folder name for subdirectories) matching the `ZipFolderEntry` UI contract, plus defensive label fallback in `DomainZipPicker.tsx`.
  2. **`DomainZipService::inspectZipFolders()`**: Added duplicate normalized entry tracking (`$seenFileEntries`) so archives smuggling shadowed duplicate paths (e.g. `dist/index.html` and `./dist/index.html`) are rejected immediately.
  3. **`DomainZipService::resolveRedirectUrl()` & `downloadSafeZipToFile()`**: Rejected any non-HTTPS URI scheme (e.g., `http:`, `file:`, `ftp:`, `gopher:`) on redirect targets before relative resolution, and normalized injected `$httpFetcher` response header keys to lowercase.
  4. **`ZipSiteHandler::validateZipEntry()` & `DomainZipService::FORBIDDEN_EXTENSIONS`**: Aligned blocked filenames (`web.config`, `php.ini`, `.user.ini`, `.env`, `.htaccess`, `.htpasswd`) and executable/binary extensions (`rb`, `bash`, `zsh`, `bat`, `cmd`, `exe`, `dll`, `so`, `msi`, `jspx`, `cfm`) across both inspection and runtime serving.
  5. **`FrontController::streamZipEntry()`**: Added `realpath()` symlink rejection and re-verified `statIndex()` entry name and POSIX regular-file mode immediately prior to streaming large uncached ZIP entries.
- **Automated Verification Suite (`php-src/tests/multi_domain_test.php` — Tests 7–15)**:
  - Covers legacy Phase 1 -> Phase 2 SQLite migration, multi-chunk staging + SHA-256 mismatch + TTL pruning, GitHub URL normalization + remote HTTPS redirect/private-IP/metadata/allowlist guards, folder tree inspection + static-only warnings, adversarial Zip Slip/symlink/duplicate-entry/Zip Bomb rejection, nested `zip_docroot` confinement + Tier-1 `PublicPageCache` warm-up + `ETag`/`304`, instant `setZipDocroot()` + cache purge + `zip_spa_fallback`, Root-Admin MCP RBAC + `read_only` enforcement, and `deleteDomain()` `site.zip` cleanup.
  - Run `php -l` and `php php-src/tests/multi_domain_test.php` on the target PHP 8.1+ IONOS runtime prior to serving production traffic.

---

## Key Artifacts & File Inventory

### Documentation (`docs/multi-domain/`)
- `README.md` — Multi-domain pack overview covering Single HTML, Site Proxy & Phase 2 ZIP Site (Upload, GitHub Repo & Direct URL)
- `AI_STUDIO_PLAYBOOK.md` — Google AI Studio workflow, multi-domain extension best practices & mandatory Solutions/Pros/Cons/Recommendation protocol
- `ARCHITECTURE.md` — Shared DocumentRoot pipeline, extension invariants, SQLite migrations, Phase 1 engines & Phase 2 `zip_site` engine + GitHub/URL fetch + security matrix
- `AGILE_IMPLEMENTATION_PLAN.md` — Phase 1 (Sprints 1–6 done) + Phase 2 (Sprints 7–12 done)
- `IONOS_DEPLOYMENT.md` — IONOS Domain Center, SSL, PHP `zip`/inode/chunking setup, Phase 1 & Phase 2 `curl` smoke tests, pre-production audit checklist, and recovery guide
- `PROJECT_STATE.md` — This state tracker

### Implemented Phase 2 Files (Sprints 7–12)
- `php-src/src/Domains/DomainZipService.php` *(Sprints 8 & 12 — Done)* — Chunked ZIP staging, GitHub/direct HTTPS URL fetch with `ProxySecurityGuard` IP pinning, central-directory folder tree inspection, `zip_docroot` validation, atomic `site.zip` publish/cleanup
- `php-src/src/Domains/ZipSiteHandler.php` *(Sprints 9 & 12 — Done)* — Lazy `ZipArchive::RDONLY` + `getStreamIndex()` static asset server confined to `zip_docroot` with `ETag`/`304`, optional SPA fallback, and Tier-1 `PublicPageCache` warm-up
- `components/papihost/DomainZipPicker.tsx` *(Sprints 11 & 12 — Done)* — Upload `.zip` (`jszip` tree + chunk uploader), GitHub Repo URL & Direct ZIP URL tabs, candidate `index.html` docroot picker, 1-click re-sync, and post-publish docroot switcher
- `php-src/tests/multi_domain_test.php` *(Sprints 6 & 12 — Done)* — Standalone PHP 8.1+ CLI verification suite for Phase 1 (Tests 1–6) and Phase 2 (Tests 7–15)
