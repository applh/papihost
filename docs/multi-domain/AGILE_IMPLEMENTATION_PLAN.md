# Agile Implementation Plan — Multi-Domain Management (Phase 1 & Phase 2)

Each sprint maps to **one focused Google AI Studio conversation**, produces working code integrated with `php-src` (`PapiHost`) and/or the Next.js Console, includes verification tests, and enforces the **Solutions / Pros / Cons / Recommendation** Agent Questioning Protocol from [`AI_STUDIO_PLAYBOOK.md`](./AI_STUDIO_PLAYBOOK.md).

---

## Phase 1 Roadmap — Single HTML & Site Proxy (Sprints 1–6 — Completed)

| Sprint | Status | Focus | Key Deliverables | AI Studio Mode |
| :--- | :---: | :--- | :--- | :--- |
| **1** | Done | Dynamic Domain Store & OPcache Registry | `DomainRecord`, `DomainStore`, `DomainManager`, `DomainRegistry` mode extension | Build / Code Mode |
| **2** | Done | Single-HTML Mode & Public Cache | `SingleHtmlHandler`, atomic HTML storage, canonical `301` redirect, `PublicPageCache` warm/purge | Build / Code Mode |
| **3** | Done | Hardened PHP cURL Reverse Proxy | `ProxySecurityGuard`, `ReverseProxyHandler`, `FrontController` proxy wiring | Security Build Mode |
| **4** | Done | Root Admin API, MCP Tools & Host Isolation | `Application` actions, `McpServer` root-admin tools, `management_hosts` gate, host-aware `SeoControl` | Build / Code Mode |
| **5** | Done | Root Admin Domains Console UI | `lib/domainValidation.ts` + unit tests, `DomainsPanel`, `PapiHostApp` nav, `phpClient` allowlist | Build / Code Mode |
| **6** | Done | Security Audit, E2E Suite & IONOS Runbook | `php-src/tests/multi_domain_test.php`, `IONOS_DEPLOYMENT.md`, Phase 1 `PROJECT_STATE.md` | Review & Audit Mode |

---

## Phase 2 Roadmap — ZIP Archive Site (Upload, GitHub Repo & Direct URL) & Document Root Selection (Sprints 7–12 — Completed)

**Goal**: Enable the Root Admin to supply a site `.zip` archive via **local upload**, a **GitHub repository URL**, or a **direct HTTPS `.zip` URL**, browse folders inside the archive, select any folder (or archive root) as the document root for a new or existing domain, and serve the site with **1-inode private storage + 0 ms Apache `PublicPageCache` acceleration**, instant document-root switching, and 1-click re-sync.

| Sprint | Status | Focus | Key Deliverables | Acceptance Criteria | AI Studio Mode |
| :--- | :---: | :--- | :--- | :--- | :--- |
| **7** | Done | Additive SQLite Migration, `DomainRecord` & OPcache Registry | `DomainRecord::MODE_ZIP_SITE`, idempotent `ALTER TABLE` in `DomainStore` (incl. `zip_source_type`, `zip_source_url`), `DomainRegistry` `zip_*` fields, `config.example.php` limits | Existing `single_html`/`proxy` DBs migrate seamlessly with zero data loss; `config/domains.cache.php` compiles `zip_file`, `zip_docroot`, `zip_spa_fallback` | Build / Code Mode |
| **8** | Done | Hardened ZIP Staging, Remote URL/GitHub Fetch, Inspection & Atomic Publish | `DomainZipService` (`stageZipChunk`, `fetchZipFromUrl` with GitHub repo/tree resolution + `ProxySecurityGuard` IP pinning, `inspectZipFolders`, `publishZipArchive`, `setZipDocroot`), `DomainManager` wiring | Chunked base64 staging + SSRF-safe HTTPS/GitHub fetch to `_staging/`; folder tree detects `index.html` roots & warns on executables/dotfiles; atomic publish to `storage/domains/<host>/site.zip` | Security Build Mode |
| **9** | Done | Lazy `ZipSiteHandler` & Tier-1 `PublicPageCache` Delivery | `php-src/src/Domains/ZipSiteHandler.php`, `FrontController` `mode='zip_site'` dispatch, `PublicPageCache::putFromStream()` | Serves exact files, clean `/about` -> `/about/index.html`, optional SPA fallback, `ETag`/`304`, `X-Robots-Tag`; strictly confines to `zip_docroot`; warms `PublicPageCache` for 0 ms Apache hits | Security Build Mode |
| **10** | Done | Root Admin REST API, Scoped MCP Tools & `phpClient` Bridge | `domains.zip.*` (incl. `fetch_url`) in `Application.php`, `papihost_domains_zip_*` in `McpServer::ROOT_ADMIN_ONLY_TOOLS`, `lib/server/phpClient.ts` allowlist & 60 s timeout | Non-root tokens rejected on `/mcp`; read-only hosts reject write actions; `domains.list` summary counts `zip_site` domains; `SeoControl` works cleanly | Build / Code Mode |
| **11** | Done | Console UI — Upload/GitHub/URL Source Tabs, Folder Tree Picker & Docroot Switcher | `lib/domainValidation.ts` + tests, `components/papihost/DomainZipPicker.tsx` (`jszip` local tree + GitHub/Direct URL fetcher + 1-click re-sync), `DomainsPanel.tsx` 3rd mode | Supports Upload `.zip`, GitHub Repo URL, or Direct ZIP URL; auto-highlights `index.html` roots & URL subpath; post-publish docroot switcher; `npm run build` + `npm run lint` + `node --test` pass | Build / Code Mode |
| **12** | Done | Adversarial Security Audit, E2E Suite & IONOS Runbook | Adversarial ZIP & remote-URL fixtures in `php-src/tests/multi_domain_test.php`, audit hardening fixes, final `IONOS_DEPLOYMENT.md` & `PROJECT_STATE.md` Phase 2 sign-off | Zip Slip, symlink, duplicate entry, `.php`/`.htaccess`/`web.config` filter, Zip Bomb, remote-URL/redirect/IP-pinning blocks, GitHub URL normalization, sibling-folder escape (`404`), docroot switch + cache purge all covered & verified | Review & Audit Mode |

---

## Phase 1 Sprints (Reference History — Completed)

### Sprint 1 — Dynamic Domain Store, Validation & OPcache Compilation *(Done)*
- **Deliverables**: `php-src/src/Domains/DomainRecord.php`, `DomainStore.php`, `DomainManager.php`, and backward-compatible mode metadata support in `Cache/DomainRegistry.php`.

### Sprint 2 — Single-HTML Domain Storage, Serving & Public Cache Integration *(Done)*
- **Deliverables**: Atomic HTML read/write/delete in `DomainManager`, `php-src/src/Domains/SingleHtmlHandler.php`, `FrontController` canonical redirect & `single_html` dispatch.

### Sprint 3 — Hardened PHP cURL Reverse Proxy (`proxy` Mode) *(Done)*
- **Deliverables**: `php-src/src/Domains/ProxySecurityGuard.php`, `php-src/src/Domains/ReverseProxyHandler.php`, `FrontController` `proxy` dispatch.

### Sprint 4 — Root Admin REST API, Scoped MCP Tools & Management-Plane Isolation *(Done)*
- **Deliverables**: `Application.php` `domains.*` actions, `McpServer.php` `ROOT_ADMIN_ONLY_TOOLS` (`papihost_domains_*`), `FrontController.php` `management_hosts` gate, host-aware `SeoControl.php`, `config/config.example.php` updates.

### Sprint 5 — Root Admin Domains Console UI *(Done)*
- **Deliverables**: `lib/domainValidation.ts` + `lib/domainValidation.test.ts`, `lib/server/phpClient.ts` action allowlist, `components/papihost/DomainsPanel.tsx`, `PapiHostApp.tsx` sidebar integration.

### Sprint 6 — Security Audit, End-to-End Verification & IONOS Runbook *(Done)*
- **Deliverables**: `php-src/tests/multi_domain_test.php`, `docs/multi-domain/IONOS_DEPLOYMENT.md`, Phase 1 `docs/multi-domain/PROJECT_STATE.md`.

---

## Phase 2 Sprints — Ready-to-Paste Google AI Studio Prompts

> **Before Sprint 7**: Confirm Decisions **Q8–Q11** in `PROJECT_STATE.md` (or reply `"Ok for recommendations"` in chat to lock all recommended defaults).

---

### Sprint 7 — Additive SQLite Migration, `DomainRecord` `zip_site` Mode & OPcache Registry

- **User Story**: As a Root Admin upgrading an existing IONOS PapiHost agent, I want `domains.sqlite` and `config/domains.cache.php` to support `zip_site` metadata (`zip_docroot`, `zip_sha256`, `zip_size_bytes`, `zip_file_count`, `zip_updated_at`, `zip_spa_fallback`) without breaking existing `single_html` or `proxy` domains.
- **Deliverables**:
  - `php-src/src/Domains/DomainRecord.php` — add `MODE_ZIP_SITE = 'zip_site'`, immutable `zip*` properties, `fromRow()`, `toArray()`, and `toRegistryEntry()`.
  - `php-src/src/Domains/DomainStore.php` — add idempotent `PRAGMA table_info(domains)` migration adding the 6 `zip_*` columns on legacy DBs, plus `updateZipMetadata()` and `upsert()` support.
  - `php-src/src/Cache/DomainRegistry.php` — normalize and export `zip_file`, `zip_docroot`, `zip_sha256`, and `zip_spa_fallback` cleanly into `config/domains.cache.php`.
  - `php-src/config/config.example.php` — add `domains_manager` ZIP limits (`max_zip_bytes`, `max_zip_uncompressed_bytes`, `max_zip_single_file_bytes`, `max_zip_files`, `staged_zip_ttl_sec`).
- **Acceptance Criteria**:
  - Opening a pre-existing Phase 1 `domains.sqlite` automatically adds missing `zip_*` columns with zero errors and preserves all existing rows.
  - `DomainRegistry::rebuild()` compiles `zip_site` entries cleanly with `var_export()` safety.
  - `php -l` passes on all modified files.
- **Conversation 7 Prompt** *(Build / Code Mode — Thinking: Medium • Temp: 0.2)*:
  ```text
  [System Instructions: Paste AGENT QUESTIONING PROTOCOL from docs/multi-domain/AI_STUDIO_PLAYBOOK.md]
  [Attach: docs/multi-domain/ARCHITECTURE.md, docs/multi-domain/PROJECT_STATE.md, php-src/src/Domains/DomainRecord.php, php-src/src/Domains/DomainStore.php, php-src/src/Cache/DomainRegistry.php, php-src/config/config.example.php]

  Execute Sprint 7 (Phase 2 — ZIP Site Schema & Registry):
  1. Extend DomainRecord with MODE_ZIP_SITE = 'zip_site' and immutable fields: zipDocroot, zipSha256, zipSizeBytes, zipFileCount, zipUpdatedAt, zipSpaFallback.
  2. Add an idempotent PRAGMA table_info(domains) migration in DomainStore::pdo() so existing Phase 1 SQLite databases auto-add missing zip_* columns without data loss; update upsert() and add updateZipMetadata().
  3. Extend DomainRegistry::normalizeDomains() to export zip_file, zip_docroot, zip_sha256, and zip_spa_fallback safely.
  4. Add domains_manager ZIP limits to php-src/config/config.example.php.
  5. Update docs/multi-domain/PROJECT_STATE.md with Sprint 7 completion details and exact new signatures.
  Rule: Any open decision must present 2–3 solutions with Pros, Cons, and a clear Recommendation.
  ```

---

### Sprint 8 — Hardened ZIP Staging, GitHub/Direct URL Fetch, Folder Tree Inspection & Atomic Publish

- **User Story**: As a Root Admin, I want to supply a site ZIP archive via chunked upload, a GitHub repository URL (auto-resolving repo, branch, subfolder, or release ZIP), or any direct HTTPS `.zip` URL, inspect all folders inside the archive to pick a document root, atomically publish it to `storage/domains/<host>/site.zip`, and switch document roots or re-sync from the saved URL later.
- **Deliverables**:
  - `php-src/src/Domains/DomainZipService.php` — dedicated service implementing:
    - `stageZipChunk(array $params)` (chunk cursor + SHA-256 + 1 h `_staging/` TTL pruning).
    - `resolveRemoteZipUrl(string $rawUrl, ?string $branch = null)` — normalizes GitHub repo URLs (`https://github.com/owner/repo`, `/tree/branch`, `/tree/branch/subpath`, `/releases/download/...`) and direct HTTPS `.zip` URLs, extracting `source_type` (`github` | `url`), `source_url`, `download_url`, and optional `suggested_subpath`.
    - `fetchZipFromUrl(string $rawUrl, ?string $branch = null, ?string $expectedSha256 = null, array $blockedHosts = [], ?callable $dnsResolver = null)` — HTTPS-only cURL download with per-hop `ProxySecurityGuard::resolveAndValidateTarget()` + `CURLOPT_RESOLVE` IP pinning (max 5 redirects), optional `domains_manager.allowed_zip_hosts` enforcement, streaming `max_zip_bytes` cap into `_staging/dzip_<id>.zip`, immediate `inspectZipFolders()` run, and auto-matching `suggested_subpath` inside the archive's root wrapper folder.
    - `inspectZipFolders(string $zipPath, ?string $selectedDocroot = null)` (scans `ZipArchive::RDONLY`, rejects Zip Slip / symlinks / Zip Bombs, ignores `__MACOSX/` and dotfiles, returns sorted folder list, candidate roots with `index.html`, and security warnings).
    - `normalizeDocroot(string $rawDocroot)`, `publishStagedZip(...)`, `deleteSiteZip(string $host)`.
  - `php-src/src/Domains/DomainManager.php` — add `stageZip()`, `fetchZipFromUrl()`, `inspectZip()` (supports `upload_id` OR already-published `host`), `publishZip()`, `setZipDocroot()`, count `zip_site` in `listDomains()`, compile `zip_file` in `rebuildRegistry()`, and delete `site.zip` inside `deleteDomain()`.
- **Acceptance Criteria**:
  - Malicious ZIPs (Zip Slip `../`, POSIX symlinks, > `max_zip_files`, > `max_zip_uncompressed_bytes`) and SSRF URLs (HTTP, private/loopback/metadata IPs, embedded credentials, self-managed hosts, unsafe redirects) fail closed before touching `storage/domains/<host>/site.zip`.
  - GitHub repo URLs (`github.com/owner/repo`, `/tree/main/dist`) resolve cleanly and pre-suggest the matching inner subfolder as `zip_docroot`.
  - `.php`, `.phtml`, `.phar`, `.htaccess`, `.env`, and `__MACOSX/` entries are excluded from servable file counts and surfaced in `warnings`.
  - Publishing or switching `zip_docroot` atomically purges `PublicPageCache` for the host + all aliases and recompiles `config/domains.cache.php`.
- **Conversation 8 Prompt** *(Security Build Mode — Thinking: High • Temp: 0.1–0.2)*:
  ```text
  [System Instructions: Paste AGENT QUESTIONING PROTOCOL from docs/multi-domain/AI_STUDIO_PLAYBOOK.md]
  [Attach: docs/multi-domain/ARCHITECTURE.md, docs/multi-domain/PROJECT_STATE.md, php-src/src/Domains/DomainManager.php, php-src/src/Domains/DomainRecord.php, php-src/src/Domains/DomainStore.php, php-src/src/Domains/ProxySecurityGuard.php, php-src/src/Cache/SafePath.php, php-src/src/Deployer.php (stageZipChunk & downloadSafeReleaseZip reference)]

  Execute Sprint 8 (Phase 2 — DomainZipService with GitHub/Direct URL Fetch & DomainManager Integration):
  1. Build php-src/src/Domains/DomainZipService.php with:
     - Chunked base64 staging under storage/domains/_staging/ (1h TTL auto-prune, SHA-256 verification).
     - resolveRemoteZipUrl() & fetchZipFromUrl() supporting GitHub repo URLs (owner/repo, /tree/branch, /tree/branch/subpath, release ZIPs) and direct HTTPS ZIP URLs, enforced with ProxySecurityGuard::resolveAndValidateTarget() + CURLOPT_RESOLVE IP pinning per redirect hop (max 5), optional domains_manager.allowed_zip_hosts check, streaming max_zip_bytes cap, and immediate folder inspection returning upload_id + suggested_docroot.
     - ZipArchive::RDONLY central-directory folder tree inspection, strict zip_docroot normalization, and atomic temp/rename publish to storage/domains/<host>/site.zip.
  2. Integrate stageZip(), fetchZipFromUrl(), inspectZip() (by upload_id or published host), publishZip(), and setZipDocroot() into DomainManager, including PublicPageCache purge on primary+aliases, OPcache DomainRegistry rebuild, listDomains() zip_site summary counts, and site.zip cleanup on deleteDomain().
  3. Update docs/multi-domain/PROJECT_STATE.md with Sprint 8 signatures and invariants.
  Rule: Any open decision must present 2–3 solutions with Pros, Cons, and a clear Recommendation.
  ```

---

### Sprint 9 — Lazy `ZipSiteHandler` & Tier-1 `PublicPageCache` Delivery

- **User Story**: As a visitor hitting a `zip_site` domain, I want HTML, CSS, JS, images, and fonts inside the selected document root to load fast (with `0 ms` Apache `.htaccess` hits after the first request), support clean directory URLs (`/about` -> `/about/index.html`) and optional SPA routing, while blocking access to sibling folders outside `zip_docroot` and forbidden file types.
- **Deliverables**:
  - `php-src/src/Cache/PublicPageCache.php` — add `putFromStream(string $host, string $uri, $stream, ?int $maxBytes = null)` using 64 KB chunked writes + dot-temp + atomic `rename()` so large ZIP assets stream straight to Tier-1 cache without buffering into PHP RAM.
  - `php-src/src/Domains/ZipSiteHandler.php` — implements `prepareResponse(array $domainConfig, string $requestHost, string $rawUriPath, array $server)`:
    - Enforces `GET`/`HEAD` (`405` on others).
    - Normalizes URI via `SafePath::normalizePublicUri()` (blocks traversal, dotfiles, `.php`/`.htaccess`/double extensions).
    - Resolves entry strictly inside `zip_docroot` (`<docroot>/<uri>`, then `<docroot>/<uri>/index.html`, then `<docroot>/index.html` when `zip_spa_fallback` is true on extensionless paths).
    - Validates `realpath()` confinement of `site.zip`, POSIX regular-file attributes, declared & streaming byte ceilings, and `getStreamIndex($index)` binding.
    - Computes strong `ETag` from `zip_sha256` + entry CRC32 + size so `If-None-Match` returns `304 Not Modified` without decompressing.
    - Materializes exact file/directory-index hits into `PublicPageCache` (skips materialization for SPA fallback routes to avoid file-vs-directory collisions in `public/cache/public/`), and returns a clean file/stream response plan.
  - `php-src/src/FrontController.php` — dispatch `mode === 'zip_site'` to `ZipSiteHandler` and support streaming directly from a ZIP entry if `PublicPageCache` is disabled or unwritable.
- **Acceptance Criteria**:
  - First request (`MISS`) returns `200 OK` with accurate `Content-Type` (via `ZipCacheExtractor::detectMimeType()`), `ETag`, `Cache-Control`, and `X-Robots-Tag` (when `seo_allow_bots` is false), and writes `public/cache/public/<host>/<uri>`.
  - Requesting a sibling folder outside `zip_docroot` or a `.php`/`.env` file inside the ZIP returns `404 Not Found` and writes nothing to `public/cache/public/`.
  - `If-None-Match` returns `304 Not Modified` without body decompression.
- **Conversation 9 Prompt** *(Security Build Mode — Thinking: High • Temp: 0.1–0.2)*:
  ```text
  [System Instructions: Paste AGENT QUESTIONING PROTOCOL from docs/multi-domain/AI_STUDIO_PLAYBOOK.md]
  [Attach: docs/multi-domain/ARCHITECTURE.md, docs/multi-domain/PROJECT_STATE.md, php-src/src/FrontController.php, php-src/src/Domains/SingleHtmlHandler.php, php-src/src/Cache/PublicPageCache.php, php-src/src/Cache/SafePath.php, php-src/src/Cache/ZipCacheExtractor.php]

  Execute Sprint 9 (Phase 2 — Lazy ZipSiteHandler & Tier-1 PublicPageCache):
  1. Add PublicPageCache::putFromStream(string $host, string $uri, $stream, ?int $maxBytes = null) using 64 KB chunks + dot-temp + atomic rename().
  2. Implement php-src/src/Domains/ZipSiteHandler.php serving entries strictly inside zip_docroot from storage/domains/<host>/site.zip via ZipArchive::RDONLY + getStreamIndex() (PHP 8.1 getStream() fallback), rejecting symlinks/non-regular entries/executables/dotfiles, supporting /about -> /about/index.html, optional zip_spa_fallback (without causing PublicPageCache path collisions), ETag/304 without decompression, X-Robots-Tag, and PublicPageCache materialization.
  3. Wire mode === 'zip_site' in FrontController.php cleanly (including safe streaming fallback when PublicPageCache is disabled).
  4. Update docs/multi-domain/PROJECT_STATE.md.
  Rule: Any open decision must present 2–3 solutions with Pros, Cons, and a clear Recommendation.
  ```

---

### Sprint 10 — Root Admin REST API, Scoped MCP Tools & Next.js `phpClient` Bridge

- **User Story**: As a Root Admin or Root-Admin AI agent, I want signed REST endpoints and MCP tools for staging, fetching from GitHub/direct HTTPS URLs, inspecting, publishing, and switching document roots of ZIP sites, strictly denied to `admin` and `member` scopes.
- **Deliverables**:
  - `php-src/src/Application.php` — route `domains.zip.stage`, `domains.zip.fetch_url`, `domains.zip.inspect`, `domains.zip.publish`, and `domains.zip.docroot`.
  - `php-src/src/McpServer.php` — register `papihost_domains_zip_stage`, `papihost_domains_zip_fetch_url`, `papihost_domains_zip_inspect`, `papihost_domains_zip_publish`, and `papihost_domains_zip_set_docroot` strictly inside `ROOT_ADMIN_ONLY_TOOLS` and `WRITE_ACTIONS`.
  - `lib/server/phpClient.ts` — add all 5 `domains.zip.*` actions to `ALLOWED_PHP_ACTIONS`, add `stage`/`fetch_url`/`publish`/`docroot` to `WRITE_ACTIONS`, and include `domains.zip.*` in `isLongRunning` (`60000 ms` timeout).
  - `php-src/src/SeoControl.php` — verify `robots.txt` and `sitemap.xml` handle `zip_site` domains consistently with `seo_allow_bots`.
- **Acceptance Criteria**:
  - `member` and `admin` MCP tokens cannot see or invoke any `papihost_domains_zip_*` tool.
  - Read-only hosts block `domains.zip.stage`, `domains.zip.fetch_url`, `domains.zip.publish`, and `domains.zip.docroot` on both PHP and Next.js control plane.
  - `npm run build` and `npm run lint` pass cleanly.
- **Conversation 10 Prompt** *(Build / Code Mode — Thinking: Medium • Temp: 0.2)*:
  ```text
  [System Instructions: Paste AGENT QUESTIONING PROTOCOL from docs/multi-domain/AI_STUDIO_PLAYBOOK.md]
  [Attach: docs/multi-domain/ARCHITECTURE.md, docs/multi-domain/PROJECT_STATE.md, php-src/src/Application.php, php-src/src/McpServer.php, php-src/src/SeoControl.php, lib/server/phpClient.ts]

  Execute Sprint 10 (Phase 2 — Root Admin REST API, MCP Tools & phpClient Bridge):
  1. Wire domains.zip.stage, domains.zip.fetch_url, domains.zip.inspect, domains.zip.publish, and domains.zip.docroot in php-src/src/Application.php.
  2. Add papihost_domains_zip_stage, papihost_domains_zip_fetch_url, papihost_domains_zip_inspect, papihost_domains_zip_publish, and papihost_domains_zip_set_docroot strictly inside McpServer::ROOT_ADMIN_ONLY_TOOLS and WRITE_ACTIONS with clear JSON schemas.
  3. Update lib/server/phpClient.ts (ALLOWED_PHP_ACTIONS, WRITE_ACTIONS, and 60s isLongRunning timeout for domains.zip.*).
  4. Verify SeoControl.php compatibility for zip_site domains and update docs/multi-domain/PROJECT_STATE.md.
  Rule: Any open decision must present 2–3 solutions with Pros, Cons, and a clear Recommendation.
  ```

---

### Sprint 11 — Console UI: Upload / GitHub / Direct URL Picker, Folder Tree & Docroot Switcher

- **User Story**: As a Root Admin in the Next.js Console, I want to select **ZIP Site** mode, supply an archive via **Upload `.zip`**, **GitHub Repo URL** (with optional branch/subfolder), or **Direct ZIP URL**, browse its folder tree with recommended `index.html` document roots highlighted, publish in one click, and re-sync from the saved URL or switch document roots later.
- **Deliverables**:
  - `lib/domainValidation.ts` + `lib/domainValidation.test.ts` — extend `ManagedDomainMode` with `'zip_site'`, add `normalizeZipDocroot()`, `parseGitHubOrZipUrl()` (validates HTTPS URLs & parses GitHub repo/branch/subpath hints), `buildZipFolderTree()` (pure helper testable under `node:test`), and `zip_site` form validation rules.
  - `components/papihost/types.ts` — add `zip_*` (including `zip_source_type` & `zip_source_url`) fields to `ManagedDomainRecord`, `zip_site` counter to `ManagedDomainsSummary`, and `ZipFolderEntry` / `ZipInspectResult` / `ZipFetchUrlResult` interfaces.
  - `components/papihost/DomainZipPicker.tsx` — modular client component:
    - Clean source selector tabs: **Upload `.zip`** | **GitHub Repo** | **Direct ZIP URL**.
    - Local `.zip` drag-and-drop using already-installed `jszip` for instant client-side folder tree inspection + Web Crypto SHA-256 chunked upload (`1.5 MB` raw chunks -> `domains.zip.stage`).
    - Remote GitHub / Direct ZIP URL input (with optional GitHub branch override) calling `domains.zip.fetch_url` and immediately displaying the returned server folder tree with auto-selected `suggested_docroot`.
    - Interactive folder tree highlighting candidate folders containing `index.html` with file count, total size, and skipped-file security warnings.
    - Post-publish **Switch Document Root** (`domains.zip.inspect({ host })` + `domains.zip.docroot`) and **1-Click Re-Sync from URL** (when `zip_source_url` is set).
  - `components/papihost/DomainsPanel.tsx` — upgrade segmented switch to 3 modes (`Single HTML` | `Site Proxy` | `ZIP Site`), add `zip_site` summary metric, mode filter, table row metadata (`zip_docroot`, source provenance, file count, archive size), and MCP JSON copy support.
- **Acceptance Criteria**:
  - Uploading a local nested archive OR fetching a GitHub URL (e.g., `https://github.com/owner/repo/tree/main/dist`) populates the folder tree, auto-suggests the matching docroot, and lets the admin pick any folder before publishing.
  - Editing an existing `zip_site` domain lets the admin switch `zip_docroot`, toggle `zip_spa_fallback`, or re-fetch from the saved GitHub/ZIP URL.
  - `node --test lib/domainValidation.test.ts`, `npm run build`, and `npm run lint` all pass with zero warnings/errors.
- **Conversation 11 Prompt** *(Build / Code Mode — Thinking: Medium • Temp: 0.2)*:
  ```text
  [System Instructions: Paste AGENT QUESTIONING PROTOCOL from docs/multi-domain/AI_STUDIO_PLAYBOOK.md]
  [Attach: docs/multi-domain/ARCHITECTURE.md, docs/multi-domain/PROJECT_STATE.md, lib/domainValidation.ts, lib/domainValidation.test.ts, components/papihost/types.ts, components/papihost/DomainsPanel.tsx]

  Execute Sprint 11 (Phase 2 — Console UI Upload/GitHub/URL Source & Document Root Picker):
  1. Extend lib/domainValidation.ts (and node:test unit tests in lib/domainValidation.test.ts) with 'zip_site' mode, zipDocroot normalization, parseGitHubOrZipUrl(), pure folder-tree builder/candidate-root detector, and form validation.
  2. Update components/papihost/types.ts with zip_site record (including zip_source_type & zip_source_url), summary, and inspection/fetch types.
  3. Build components/papihost/DomainZipPicker.tsx supporting 3 archive sources (Upload .zip with instant jszip folder browsing & 1.5 MB SHA-256 chunked upload, GitHub Repo URL with optional branch, and Direct HTTPS ZIP URL via domains.zip.fetch_url), interactive folder picker with index.html badges & warnings, post-publish docroot switcher, and 1-click re-sync from saved source URL.
  4. Integrate ZIP Site as the 3rd routing mode in DomainsPanel.tsx (zero-pill metadata strip, filter, table metadata, and MCP copy). Verify with node --test, npm run build, and npm run lint.
  Rule: Any open decision must present 2–3 solutions with Pros, Cons, and a clear Recommendation.
  ```

---

### Sprint 12 — Adversarial Security Audit, E2E Regression Suite & IONOS Runbook

- **User Story**: As a Root Admin deploying Phase 2 to IONOS shared hosting, I want automated PHP CLI tests proving every ZIP and remote-URL security invariant and an updated production smoke-test checklist before serving real archives.
- **Deliverables**:
  - `php-src/tests/multi_domain_test.php` — add Phase 2 test suite generating real in-memory/temp `ZipArchive` fixtures covering:
    1. Phase 1 -> Phase 2 SQLite auto-migration on a legacy DB without `zip_*` columns.
    2. Chunked upload staging + SHA-256 mismatch rejection + TTL pruning.
    3. GitHub repo URL normalization (`owner/repo`, `/tree/main`, `/tree/main/docs`, release URL) and direct HTTPS URL SSRF rejection (HTTP, private IP, loopback, metadata IP, embedded creds, self-host, host allowlist enforcement).
    4. Folder tree inspection detecting multiple candidate `index.html` folders + surfacing `.php`/`.htaccess`/`.env` warnings.
    5. Adversarial Zip Slip (`../../evil.html`), POSIX symlink (`0120000`), and Zip Bomb oversize rejection.
    6. Nested `zip_docroot` isolation: `site/dist/index.html` served at `/`, `site/dist/assets/app.js` served with `application/javascript`, while sibling `site/secret.txt` and `site/dist/shell.php` return `404` and never write to `public/cache/public/`.
    7. Tier-1 `PublicPageCache` warm-up on `MISS`, `304 Not Modified` on `If-None-Match`, instant `setZipDocroot` switching + automatic cache purge, and `zip_spa_fallback` behavior (extensionless route -> `200`, missing `.js` -> `404`).
    8. Root-Admin MCP RBAC enforcement (`member` and `admin` scopes denied all `papihost_domains_zip_*` tools).
    9. `deleteDomain` removing `storage/domains/<host>/site.zip` and purging `public/cache/public/<host>`.
  - `docs/multi-domain/IONOS_DEPLOYMENT.md` & `docs/multi-domain/PROJECT_STATE.md` — finalize Phase 2 audit checklist and mark Phase 2 **Implemented / Production Ready**.
- **Conversation 12 Prompt** *(Review & Audit Mode — Thinking: High • Temp: 0.1)*:
  ```text
  [System Instructions: Paste AGENT QUESTIONING PROTOCOL from docs/multi-domain/AI_STUDIO_PLAYBOOK.md]
  [Attach: docs/multi-domain/ARCHITECTURE.md, docs/multi-domain/PROJECT_STATE.md, php-src/tests/multi_domain_test.php, all Sprint 7–10 PHP classes]

  Execute Sprint 12 (Phase 2 — Security Audit & E2E Verification):
  1. Audit DomainZipService, ZipSiteHandler, PublicPageCache::putFromStream, FrontController, Application, and McpServer for Zip Slip, symlink traversal, sibling-docroot escape, executable/dotfile bypass, Zip Bomb exhaustion, remote-URL SSRF/redirect/IP-pinning bypass, SPA cache collision, and RBAC leaks.
  2. Extend php-src/tests/multi_domain_test.php with automated adversarial ZIP & URL fixtures and full end-to-end assertions for Sprints 7–10.
  3. Finalize docs/multi-domain/IONOS_DEPLOYMENT.md and mark Phase 2 Production Ready in docs/multi-domain/PROJECT_STATE.md.
  Rule: Any audit trade-off must present 2–3 solutions with Pros, Cons, and a clear Recommendation.
  ```
