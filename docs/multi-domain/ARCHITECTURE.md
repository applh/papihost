# Multi-Domain Management Architecture (`PapiHost` on IONOS Shared Hosting)

## 1. System Overview

All managed domains point to the exact same IONOS webspace DocumentRoot (`php-src/public/`). Apache serves warm static/HTML hits at `0 ms` PHP overhead via `public/.htaccess`, while cache misses and dynamic/proxied requests flow through `public/index.php` into `PapiHost\FrontController`.

```text
Incoming HTTPS Request (Host: launch.example.com)
  │
  ▼
[Apache 2.4 public/.htaccess]
  • Denies dotfiles & external /cache/ requests (404)
  • Serves warm GET/HEAD hits from public/cache/public/{HTTP_HOST}/ (0 ms PHP)
  │ (miss / dynamic / proxy / management)
  ▼
[PapiHost\FrontController]
  1. Management-Plane Gate (management_hosts):
     /mcp, /api, /api/<action>, /workspace/{member}/files/{path}
     -> Allowed only when HTTP_HOST matches configured management_hosts
        (backward-compatible fallback when management_hosts is empty).
  2. Host-Aware SEO:
     /robots.txt, /sitemap.xml (respects active domain's seo_allow_bots & host)
  3. OPcache DomainRegistry Lookup (< 0.1 ms, zero SQLite queries):
     ├─ Alias + canonical_redirect=true -> HTTP 301 to primary host
     ├─ enabled=false -> fall through / 404
     ├─ mode='single_html' -> SingleHtmlHandler (storage/domains/{host}/index.html + PublicPageCache)
     ├─ mode='proxy'       -> ReverseProxyHandler (ProxySecurityGuard + pinned cURL + optional PublicPageCache)
     ├─ mode='zip_site'    -> ZipSiteHandler (storage/domains/{host}/site.zip @ zip_docroot + PublicPageCache)
     ├─ mode='plugin_site' -> Site App Hybrid Pipeline (clean /api/* mount + installed/<slug>/<ver>/site.zip + opt-in SSR fallback)
     └─ mode='static'      -> Existing public_root static delivery (backward compatible)
  4. Default Fallback:
     LandingPage on '/' (management hosts) or 404 Not Found.
```

---

## 2. Best Practices for Adding New Features to Multi-Domain

Every new multi-domain capability (such as Phase 2 `zip_site`) MUST follow six architectural invariants so existing hosted domains remain zero-downtime and IONOS-safe:

1. **Additive Mode-Handler Pattern (Open/Closed Principle)**
   - Register each new delivery model as an explicit `DomainRecord::MODE_*` constant with its own focused handler class under `php-src/src/Domains/` (e.g., `SingleHtmlHandler`, `ReverseProxyHandler`, `ZipSiteHandler`) returning the same response-plan array consumed by `FrontController::prepareFrontSiteResponse()`.
   - Never overload `FrontController` with mode-specific I/O, archive parsing, or network logic.
2. **Idempotent, Non-Breaking SQLite Migrations**
   - Existing IONOS hosts already have `storage/data/domains.sqlite` in production.
   - `DomainStore::pdo()` MUST run `PRAGMA table_info(domains)` on initialization and execute `ALTER TABLE domains ADD COLUMN ...` with safe defaults only for missing columns—never dropping tables or breaking existing `single_html`/`proxy` rows.
3. **Zero-Query Request Hot Path (OPcache Registry + Tier-1 Apache Cache)**
   - Every runtime routing field (`mode`, `zip_file`, `zip_docroot`, `zip_spa_fallback`, `cache_public`, `cache_ttl_sec`, `seo_allow_bots`) MUST be compiled atomically into `config/domains.cache.php` via `DomainRegistry::rebuild()`.
   - Public requests MUST NEVER open `domains.sqlite`. On a cold miss, handlers serve the response and atomically populate `PublicPageCache` so subsequent hits bypass PHP entirely (`0 ms`).
4. **Reuse Existing Security & Storage Primitives**
   - Host & URI normalization: `PapiHost\Cache\SafePath::sanitizeHost()`, `SafePath::normalizePublicUri()`, `SafePath::normalizeZipEntry()`.
   - MIME detection: `PapiHost\Cache\ZipCacheExtractor::detectMimeType()` (web-asset extension map first, `finfo` fallback).
   - Tier-1 cache writes/purges: `PapiHost\Cache\PublicPageCache` (`putFromFile()` / streaming atomic temp + `rename()`, `purgeDomain()`).
   - Chunked ZIP upload pattern: mirrors `PapiHost\Deployer::stageZipChunk()` (base64 chunks, 1-hour TTL pruning, SHA-256 checksum verification) to stay well below Next.js proxy and IONOS `post_max_size` limits.
5. **Strict Private Storage & Defense-in-Depth Outside `public/`**
   - All domain payloads live under `storage/domains/<host>/` (never directly inside `public/`).
   - Publicly cached files under `public/cache/public/<host>/` are strictly static (no PHP/CGI/dotfiles/double-extensions), enforced at **three layers**: upload/publish filter, `SafePath::normalizePublicUri()`, and `public/cache/public/.htaccess` (`Options -ExecCGI -Indexes`, `RemoveHandler`, `<FilesMatch>`).
6. **Contract-First Parity Across All 3 Control Surfaces**
   - Every new mutation or read action MUST be wired consistently across:
     1. PHP Signed REST API (`Application.php` `/api/domains.*`)
     2. PHP Direct MCP (`McpServer.php` inside `ROOT_ADMIN_ONLY_TOOLS` — denied to `admin` and `member` scopes)
     3. Next.js Control Plane (`lib/server/phpClient.ts` `ALLOWED_PHP_ACTIONS` / `WRITE_ACTIONS` + `lib/domainValidation.ts` + `DomainsPanel.tsx`).

---

## 3. Persistence, Schema & Compilation Strategy

### 3.1 Source of Truth (`storage/data/domains.sqlite`)

- Uses `PRAGMA busy_timeout = 5000`, `PRAGMA journal_mode = DELETE` (IONOS NFS-safe), and `PRAGMA synchronous = NORMAL`.
- **Phase 1 Columns (`domains` table)**:
  - `host` (PK), `enabled`, `mode` (`single_html` | `proxy` | `zip_site`), `aliases_json`, `canonical_redirect`, `cache_public`, `cache_ttl_sec`, `seo_allow_bots`, `html_sha256`, `html_size_bytes`, `html_updated_at`, `proxy_target_url`, `proxy_path_mode` (`passthrough` | `root_only`), `proxy_rewrite_redirects`, `proxy_timeout_sec`, `proxy_max_bytes`, `notes`, `created_at`, `updated_at`.
- **Phase 2 Additive Columns (`zip_site` mode — added via idempotent `ALTER TABLE`)**:
  - `zip_docroot TEXT NOT NULL DEFAULT ""` — Normalized relative subfolder inside the archive chosen as document root (e.g., `""` for archive root, `"dist"`, `"my-repo-main/public"`). No leading/trailing slashes, no `..`, no dotfiles.
  - `zip_sha256 TEXT NULL` — SHA-256 hex digest of the active `site.zip` archive (used for immutable ETags and auditability).
  - `zip_size_bytes INTEGER NOT NULL DEFAULT 0` — Compressed size of `site.zip` in bytes.
  - `zip_file_count INTEGER NOT NULL DEFAULT 0` — Count of servable static files inside the selected `zip_docroot`.
  - `zip_updated_at TEXT NULL` — ISO-8601 UTC timestamp of the last archive publish or docroot switch.
  - `zip_spa_fallback INTEGER NOT NULL DEFAULT 0` — When `1`, extensionless 404 routes (e.g., `/dashboard/settings`) fall back to `<zip_docroot>/index.html` with `200 OK` (for React/Vite/Vue/Next static exports), while missing static assets (`.js`, `.css`, `.png`, etc.) still return `404`.
  - `zip_source_type TEXT NOT NULL DEFAULT "upload"` — Provenance of the active archive: `'upload'` (local file upload), `'github'` (GitHub repository/branch/release URL), or `'url'` (direct HTTPS `.zip` URL).
  - `zip_source_url TEXT NULL` — Normalized source HTTPS URL persisted for `'github'` / `'url'` archives (strictly stripping any credentials/tokens; enables 1-click re-fetch & update).
- **Phase 3 Additive Columns (`plugin_site` Site App mode — added via idempotent `ALTER TABLE`)**:
  - `plugin_slug TEXT NULL` — Bound Site App plugin slug (`storage/plugins/installed/<slug>/<version>/`).
  - `plugin_version TEXT NULL` — Pinned SemVer version for this domain (enables staging vs production pinning and 1-to-many reuse).
  - `plugin_previous_version TEXT NULL` — Last pinned SemVer version for atomic 1-click domain rollback (`domains.plugin_site.rollback`).
  - `plugin_mount_prefix TEXT NOT NULL DEFAULT "/api"` — Clean domain API route prefix (never collides with `/_forms`, `/_plugins`, `/mcp`, `/workspace`, or `/forms-builder`; never exposed on `management_hosts`).
  - `plugin_dynamic_fallback INTEGER NOT NULL DEFAULT 0` — When `1`, unmatched static 404 paths invoke the pinned plugin's `front_site.not_found` SSR hook (`Cache-Control: no-store`).
  - `plugin_cache_html INTEGER NOT NULL DEFAULT 0` — Opt-in Tier-1 Apache caching for static HTML pages (static assets under `site.docroot` cache normally; API/SSR never cache).
  - `plugin_isolated_storage TEXT NOT NULL DEFAULT "per_domain"` — `'per_domain'` (default: isolated `storage/domains/<host>/data/<slug>.sqlite` + `__dom:<host>:*` KV keys) or `'shared'`.
  - `plugin_safe_mode_static_fallback INTEGER NOT NULL DEFAULT 0` — When `1`, serve static files from `site.zip` if `plugins.safe_mode` or circuit breaker is tripped (while `/api/*` returns `503`).

### 3.2 Private Payload Storage (`storage/domains/`)

```text
storage/domains/
├── _staging/                          # Ephemeral chunked uploads (pruned after 1 hour TTL)
│   ├── dzip_<16hex>.zip               # Reassembled candidate archive awaiting inspect/publish
│   └── dzip_<16hex>.json              # Chunk cursor, received_bytes, sha256, created_at
└── <sanitized-host>/
    ├── index.html                     # Phase 1: Single-HTML payload (max 2 MB default)
    ├── site.zip                       # Phase 2: Immutable static site archive (1 inode per domain)
    └── data/                          # Phase 3: Per-domain isolated Site App SQLite databases
        ├── <slug>.sqlite              # PRAGMA journal_mode = DELETE (IONOS NFS-safe)
        └── <slug>.sqlite.bak.<ts>     # Automatic pre-upgrade snapshots (retain last 2)
```

- All paths are confined strictly outside `public/` using `SafePath::sanitizeHost()` and `realpath()` boundary verification.
- All file writes use hidden dot-temp files + `LOCK_EX` + `chmod 0640` + atomic `rename()`.

### 3.3 OPcache Runtime Map (`config/domains.cache.php`)

- Rebuilt atomically by `DomainManager::rebuildRegistry()` via `DomainRegistry::rebuild()` after every mutation (`upsert`, `setHtml`, `publishZip`, `setZipDocroot`, `deployPluginSite`, `bindPluginSite`, `rollbackPluginSite`, `delete`).
- Merges static `config['domains']` with dynamic SQLite rows (dynamic rows take deterministic precedence).
- For `mode='zip_site'`, exports `zip_file`, `zip_docroot`, `zip_sha256`, and `zip_spa_fallback` so `FrontController` needs zero SQLite calls per request.
- For `mode='plugin_site'`, exports `plugin_slug`, `plugin_version`, `plugin_previous_version`, `plugin_mount_prefix`, `plugin_dynamic_fallback`, `plugin_cache_html`, `plugin_isolated_storage`, `plugin_safe_mode_static_fallback`, and resolved `zip_file` (`storage/plugins/installed/<slug>/<version>/site.zip`) + `zip_docroot`.

---

## 4. Phase 1 Engines (Implemented)

### 4.1 Single-HTML (`SingleHtmlHandler`)
- Confined outside `public/` (`storage/domains/<host>/index.html`, default max `2 MB`).
- Serves `/` and `/index.html` with `ETag`/`304 Not Modified`, `X-Robots-Tag`, and automatic `PublicPageCache` warm-up + purge on primary host and aliases.

### 4.2 Hardened PHP cURL Reverse Proxy (`ProxySecurityGuard` + `ReverseProxyHandler`)
- **Outbound Target Validation**: `http://` and `https://` only; rejects embedded credentials (`user:pass@host`) and non-standard ports outside `80`/`443` unless explicitly enabled.
- **DNS Pre-Resolution & IP Pinning**: Resolves `A` & `AAAA` prior to connecting, blocks loopback, private LAN, link-local, carrier-grade NAT, multicast, and cloud metadata ranges (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `100.64.0.0/10`, `0.0.0.0/8`, `::1`, `fc00::/7`, `fe80::/10`, IPv4-mapped IPv6), and pins the validated IP via `CURLOPT_RESOLVE`.
- **Loop Prevention**: Rejects proxying to any hostname managed by the same PapiHost instance and checks `Via: papihost-proxy`.
- **HTTP Policy & Limits**: Read-only `GET`/`HEAD` (`405` on mutations), `5s` connect timeout, `1–25s` total timeout (default `12s`), up to `10 MB` streaming body cap via `CURLOPT_WRITEFUNCTION`, strips hop-by-hop headers and `Set-Cookie`, optionally rewrites upstream `Location` redirects and caches `200 OK` responses into `PublicPageCache`.

---

## 5. Phase 2 Engine — ZIP Archive Site (`zip_site` Mode)

### 5.1 Why Lazy Serve-From-ZIP + Tier-1 `PublicPageCache` Beats Full Disk Extraction on IONOS

| Architectural Property | Lazy Serve-From-ZIP + `PublicPageCache` (Recommended) | Full Disk Extraction (`releases/<id>/`) |
| :--- | :--- | :--- |
| **IONOS Inode Usage** | **1 inode** in `storage/domains/<host>/site.zip` (+ hot cached files in `public/cache/public/` that can be purged anytime) | Linear (`N` files × `M` domains × releases) — quickly exhausts IONOS 262k inode quota |
| **Publish Speed & Timeouts** | Instant atomic `rename()` of staged `.zip` after central-directory scan (`< 150 ms`, never hits 30 s PHP timeout) | Extracting 2,000+ files over IONOS NFS can exceed 30 s execution timeout |
| **Document Root Switching** | **Instant (`< 10 ms`)** — update `zip_docroot` in SQLite, recompile OPcache map, purge `PublicPageCache` (no re-upload!) | Requires keeping original ZIP anyway or re-uploading & re-extracting |
| **Steady-State Latency** | **0 ms PHP** on warm hits via Apache 2.4 `.htaccess` rewrite to `public/cache/public/<host>/` | **0 ms PHP** on warm hits |
| **Security Surface** | Zero extracted files in web-accessible or PHP-executable directories; strict per-entry streaming filter on miss | Must recursively sanitize/delete extracted trees and guard against partial extraction states |

### 5.2 Archive Acquisition (Upload, GitHub Repo URL, or Direct ZIP URL), Inspection & Docroot Selection

Admins can supply a site ZIP archive from **three unified sources** that all feed the exact same `_staging/dzip_<id>.zip` inspection and atomic publish pipeline:

1. **Local `.zip` Upload (`source_type = 'upload'`)**:
   - Instant client-side folder preview via `jszip` + chunked base64 staging (`domains.zip.stage`, `1.5 MB` raw chunks).
2. **GitHub Repository URL (`source_type = 'github'`)**:
   - Admin pastes any public GitHub URL (with optional explicit `branch`/`ref`):
     - `https://github.com/{owner}/{repo}` (or `.git`) → auto-resolves to `https://github.com/{owner}/{repo}/archive/HEAD.zip` (avoids unauthenticated GitHub REST API 60 req/hr limits; follows redirect to `codeload.github.com`).
     - `https://github.com/{owner}/{repo}/tree/{ref}` → resolves to `https://github.com/{owner}/{repo}/archive/refs/heads/{ref}.zip` (with tag fallback `refs/tags/{ref}.zip` or explicit ref).
     - `https://github.com/{owner}/{repo}/tree/{ref}/{subpath}` → downloads the repo archive AND automatically pre-highlights `<repo>-<ref>/<subpath>` as the suggested `zip_docroot` after inspection!
     - `https://github.com/{owner}/{repo}/releases/download/{tag}/{asset}.zip` or `https://codeload.github.com/...` → downloaded directly.
3. **Direct HTTPS `.zip` URL (`source_type = 'url'`)**:
   - Admin pastes any public HTTPS URL pointing to a `.zip` archive (S3, Cloudflare R2, CDN, GitLab, or custom origin).
   - Validated per-hop (max 5 redirects) via `ProxySecurityGuard::resolveAndValidateTarget()` + `CURLOPT_RESOLVE` IP pinning, HTTPS-only (`CURLPROTO_HTTPS`), TLS verification enabled, optional `domains_manager.allowed_zip_hosts` allowlist, streaming byte cap (`max_zip_bytes`, default `50 MB`), and ZIP structure validation (`ZipArchive::RDONLY`).

```text
[Next.js Console: DomainZipPicker]                  [PHP Agent: DomainZipService]
  Source A — Local .zip File:
  1a. Admin drops/selects site.zip (instant JSZip tree)
  2a. Chunked upload (1.5 MB raw/chunk)
      POST /api/domains.zip.stage  ─────────────────▶ Reassembles storage/domains/_staging/dzip_<id>.zip
                                                      Enforces max_zip_bytes & SHA-256 on final chunk

  Source B — GitHub Repo URL or Direct HTTPS ZIP URL:
  1b. Admin pastes GitHub repo or direct .zip URL
      POST /api/domains.zip.fetch_url ──────────────▶ • Normalizes GitHub repo/tree URL -> archive HTTPS URL
                                                      • Validates every hop via ProxySecurityGuard + CURLOPT_RESOLVE
                                                      • Streams into storage/domains/_staging/dzip_<id>.zip (<= 50 MB)
                                                      • Runs inspectZipFolders() immediately and returns
                                                        upload_id + folder tree + suggested zip_docroot!

  Unified Inspection & Atomic Publish:
  3. Server-authoritative inspection (optional / MCP / post-publish)
     POST /api/domains.zip.inspect ─────────────────▶ Scans ZipArchive central directory (RDONLY)
                                                      Returns folder tree, candidate roots (has_index_html),
                                                      servable_files count, skipped_warnings[]
  4. Atomic publish & domain activation
     POST /api/domains.zip.publish ─────────────────▶ • Validates Zip Slip, symlinks, file count, Zip Bomb caps
                                                      • Validates selected zip_docroot exists & has >= 1 servable file
                                                      • Atomic rename() -> storage/domains/<host>/site.zip
                                                      • Upserts domains.sqlite (mode='zip_site', zip_docroot,
                                                        zip_source_type, zip_source_url, sha256)
                                                      • Purges public/cache/public/<host> (+ aliases)
                                                      • Rebuilds config/domains.cache.php (OPcache)
                                                      • Optionally pre-warms /index.html into PublicPageCache
```

- **Instant Docroot Switching (Post-Publish)**:
  - Calling `domains.zip.docroot` (with `{ host, zip_docroot, zip_spa_fallback }`) re-inspects the existing `storage/domains/<host>/site.zip`, validates the newly chosen subfolder, updates SQLite, purges `PublicPageCache` for the host + aliases, and recompiles `config/domains.cache.php`—zero re-upload required.
- **1-Click Re-Sync From Saved URL**:
  - When `zip_source_url` is saved on a `zip_site` domain, the admin can re-fetch the latest archive via `domains.zip.fetch_url` and publish with the existing (or updated) `zip_docroot`.
- **Inspecting an Already-Published Archive**:
  - Calling `domains.zip.inspect` with `{ host }` (instead of `{ upload_id }`) lists all folders inside the currently published `storage/domains/<host>/site.zip` so the Console UI can switch document roots at any time.

### 5.3 Runtime Request Resolution (`ZipSiteHandler`)

On a `GET` or `HEAD` cache miss for a `zip_site` domain:

1. **Method Guard**: Reject non-`GET`/`HEAD` requests with `405 Method Not Allowed` (`Allow: GET, HEAD`).
2. **URI Normalization**: Normalize `$rawUriPath` via `SafePath::normalizePublicUri($rawUriPath)`:
   - Maps `/` -> `/index.html`, `/about/` -> `/about/index.html`.
   - Blocks `..`, `%2f`/`%5c`/`%25`, dotfiles (`.env`, `.git`, `.htaccess`), and executable/double extensions (`.php`, `.phtml`, `.phar`, `evil.php.jpg`).
3. **ZIP Entry Lookup Inside Selected `zip_docroot`**:
   - Compute primary candidate entry: `($zipDocroot !== '' ? $zipDocroot . '/' : '') . ltrim($normalizedUri, '/')`.
   - Open `storage/domains/<host>/site.zip` with `ZipArchive::RDONLY` after verifying `realpath()` confinement inside `storage/domains/` and zero symlinks.
   - Lookup precedence inside `zip_docroot`:
     1. Exact file match (`<docroot>/<path>`).
     2. Clean directory URL fallback when `$normalizedUri` has no file extension: `<docroot>/<path>/index.html` (e.g., `/about` -> `dist/about/index.html`).
     3. Optional SPA fallback when `zip_spa_fallback === true` and `$normalizedUri` has no static-asset extension: `<docroot>/index.html`.
     4. Otherwise return `404 Not Found` (never leaking files outside `zip_docroot`, never falling back to `LandingPage`).
4. **Per-Entry Security Verification**:
   - Re-verify `SafePath::normalizeZipEntry($rawName) === $resolvedEntry`.
   - Reject POSIX symlinks (`0120000`) and non-regular entries (`$posixMode !== 0 && $posixMode !== 0100000`) via `getExternalAttributesIndex()`.
   - Reject entries whose declared size exceeds `max_single_file_bytes` (default `20 MB`), and enforce the exact same byte cap while streaming via `getStreamIndex($index)` (PHP 8.2+, defeating duplicate-name central-directory smuggling) with `getStream()` fallback on PHP 8.1.
5. **ETag / `304 Not Modified` & Streaming Materialization into `PublicPageCache`**:
   - Compute deterministic `ETag` from `"<zip_sha256_prefix>-<crc32>-<size>"` so `If-None-Match` returns `304 Not Modified` without extracting bytes!
   - Detect accurate `Content-Type` using `ZipCacheExtractor::detectMimeType($resolvedEntry, $sampleBytes)`.
   - When `cache_public === true`, query string is empty, and response is NOT a dynamic SPA fallback (or only cache exact static/directory hits; never overwrite non-file SPA routes with files that collide with directory prefixes in `public/cache/public/`), stream directly from the ZIP entry into a dot-temp file under `public/cache/public/<host>/<cacheUri>` and atomically `rename()` so subsequent requests hit Apache at `0 ms`.
   - Attach `X-Content-Type-Options: nosniff`, `Cache-Control: public, max-age=<ttl>`, `X-Robots-Tag` (when `seo_allow_bots === false`), and `X-PapiHost-Cache: MISS`.

### 5.4 Security Hardening Matrix (`zip_site`)

| Threat Vector | Defense Enforced |
| :--- | :--- |
| **Zip Slip (`../../etc/passwd`)** | `SafePath::normalizeZipEntry()` rejects `..`, backslashes, drive prefixes, control chars, null bytes; `zip_docroot` uses identical strict segment validation. |
| **Docroot Escape (Accessing Sibling Folders in ZIP)** | Every resolved entry is strictly prefixed with `$zipDocroot . '/'` (when non-empty) and verified via `str_starts_with($entry, $prefix)` after normalization. Files outside the chosen folder are unreachable (`404`). |
| **Uploaded Webshell / `.php` / `.htaccess` Execution** | (1) Inspection warns and runtime/publish **strictly ignores/blocks** `.php`, `.phtml`, `.phar`, `.htaccess`, `.htpasswd`, `.user.ini`, `php.ini`, `.env`, and all dotfiles/dot-directories (`__MACOSX/`, `.git/`). (2) `site.zip` lives outside `public/`. (3) `public/cache/public/.htaccess` strips all PHP/CGI handlers (`Options -ExecCGI -Indexes`, `RemoveHandler`). |
| **POSIX Symlink Attacks** | `getExternalAttributesIndex()` rejects `0120000` symlinks and non-regular entries during both inspection/publish and runtime serving. |
| **Zip Bomb / Disk & RAM Exhaustion** | Configurable caps in `config['domains_manager']`: `max_zip_bytes` (default `50 MB`), `max_zip_uncompressed_bytes` (default `150 MB`), `max_zip_single_file_bytes` (default `20 MB`), `max_zip_files` (default `5000`). Enforced on declared headers **and** incrementally during streaming extraction (`64 KB` chunks). |
| **Central-Directory Duplicate-Name Smuggling** | Uses `ZipArchive::getStreamIndex($index)` bound to the exact validated entry index (matching `ZipCacheExtractor`). |
| **SPA Cache Path Collision** | If `/app` and `/app/settings` both serve `index.html` via SPA fallback, `PublicPageCache` would conflict trying to create file `/app` and directory `/app/settings`. Solution: **only materialize exact file/directory-index matches** into `PublicPageCache`; serve SPA fallback hits cleanly through PHP with strong `ETag`/`304` (fast, zero path collision). |
| **Large Upload Timeouts / `post_max_size`** | Chunked upload (`domains.zip.stage`) sends `1.5 MB` raw (`~2 MB` base64) chunks with sequential `chunk_index`, `upload_id`, and final SHA-256 verification; stale `_staging/` files auto-prune after 1 hour. |
| **Remote URL SSRF / DNS Rebinding / Redirect Abuse** | `domains.zip.fetch_url` enforces HTTPS-only (`CURLPROTO_HTTPS`), blocks embedded credentials and non-443 ports, validates every redirect hop (max 5) through `ProxySecurityGuard::resolveAndValidateTarget()` (blocking loopback, private LAN, link-local, CGNAT, cloud metadata, and self-managed hosts), pins the resolved IP via `CURLOPT_RESOLVE`, streams directly to `_staging/` with `max_zip_bytes` cap, and supports optional `domains_manager.allowed_zip_hosts` lockdown. Never persists auth tokens in SQLite. |
| **Privilege Escalation (Member/Admin Access)** | All `domains.zip.*` actions are HMAC Root-Admin-only and all `papihost_domains_zip_*` MCP tools sit strictly inside `McpServer::ROOT_ADMIN_ONLY_TOOLS`. |

### 5.5 Configuration Keys (`php-src/config/config.example.php`)

```php
'domains_manager' => [
    'storage_dir' => $baseDir . '/storage/domains',
    'sqlite_path' => $baseDir . '/storage/data/domains.sqlite',
    'max_html_bytes' => 2 * 1024 * 1024,              // 2 MB cap for Single-HTML domains
    'max_zip_bytes' => 50 * 1024 * 1024,              // 50 MB compressed ZIP upload/download cap
    'max_zip_uncompressed_bytes' => 150 * 1024 * 1024,// 150 MB total uncompressed ceiling
    'max_zip_single_file_bytes' => 20 * 1024 * 1024,  // 20 MB single asset ceiling
    'max_zip_files' => 5000,                          // Max entries per site archive
    'staged_zip_ttl_sec' => 3600,                     // Auto-prune incomplete uploads after 1 hour
    // Optional remote ZIP host allowlist (empty = any public HTTPS host guarded by ProxySecurityGuard;
    // e.g. ['github.com', 'codeload.github.com', 'objects.githubusercontent.com'] for strict lockdown)
    'allowed_zip_hosts' => [],
],
```

---

## 6. Root Admin RBAC & Endpoints

### Phase 1 Endpoints (Implemented)
- **Signed REST API (`/api/domains.*`)**: `domains.list`, `domains.get`, `domains.upsert`, `domains.delete`, `domains.html.get`, `domains.html.set`, `domains.cache.purge`, `domains.test_proxy`.
- **Direct PHP MCP (`/mcp` — `ROOT_ADMIN_ONLY_TOOLS`)**: `papihost_domains_list`, `papihost_domains_get`, `papihost_domains_upsert`, `papihost_domains_delete`, `papihost_domains_get_html`, `papihost_domains_set_html`, `papihost_domains_purge_cache`, `papihost_domains_test_proxy`.

### Phase 2 Endpoints (`zip_site` — Sprints 7–12)
- **Signed REST API (`/api/domains.zip.*`)**:
  - `domains.zip.stage` — Append sequential base64 chunk (`upload_id`, `chunk_index`, `total_chunks`, `chunk_base64`, optional `sha256` on final chunk).
  - `domains.zip.fetch_url` — Safely download a ZIP archive from a **GitHub repository URL** (auto-resolving repo/branch/subfolder/release URLs) or a **direct HTTPS `.zip` URL** into `_staging/`, verify ZIP validity, and immediately return `{ upload_id, source_type, source_url, resolved_download_url, sha256, size_bytes, suggested_docroot, inspection }` so the admin can browse folders and pick the document root before publishing.
  - `domains.zip.inspect` — Inspect a completed `upload_id` **or** an already-published `host` archive; returns normalized folder tree, candidate document roots (`has_index_html`, `file_count`, `total_bytes`), and security warnings (`skipped_executables`, `skipped_dotfiles`, `skipped_symlinks`).
  - `domains.zip.publish` — Validate selected `zip_docroot`, atomically publish `storage/domains/<host>/site.zip`, upsert SQLite domain metadata (`mode='zip_site'`, `zip_docroot`, `zip_source_type`, `zip_source_url`), purge `PublicPageCache`, rebuild `config/domains.cache.php`, and optionally pre-warm `/index.html`.
  - `domains.zip.docroot` — Instantly switch `zip_docroot` and/or `zip_spa_fallback` on an existing `zip_site` domain without re-uploading, purging caches and recompiling OPcache.
- **Direct PHP MCP (`/mcp` — `ROOT_ADMIN_ONLY_TOOLS`)**:
  - `papihost_domains_zip_stage`
  - `papihost_domains_zip_fetch_url`
  - `papihost_domains_zip_inspect`
  - `papihost_domains_zip_publish`
  - `papihost_domains_zip_set_docroot`
- **Console UI**: `DomainZipPicker` embedded inside `DomainsPanel` as the 3rd routing mode (`ZIP Site`), supporting three archive sources (**Upload `.zip`**, **GitHub Repo URL**, **Direct ZIP URL**), interactive folder tree exploration, one-click candidate docroot selection, chunked upload / remote fetch progress, 1-click re-sync from saved URL, and post-publish docroot switching.

### Phase 3 Endpoints (`plugin_site` Site Apps — Implemented)
- **Signed REST API (`/api/domains.plugin_site.*`)**:
  - `domains.plugin_site.deploy` — Install a Site App plugin ZIP (staged upload, inline base64, HTTPS `.zip` URL, or Git repo) after strict manifest v1.1, static/PHP separation, and PHP tokenizer security checks, then bind the domain in `plugin_site` mode with isolated storage and OPcache recompilation.
  - `domains.plugin_site.bind` — Bind an already-installed Site App plugin (and optional pinned `plugin_version`) to a managed domain with per-domain SQLite/KV isolation, automatic pre-upgrade `.sqlite.bak.<timestamp>` snapshots, and `plugin.upgraded` hook dispatch on version changes.
  - `domains.plugin_site.rollback` — Atomically revert a `plugin_site` domain to `plugin_previous_version`, purge Tier-1 caches for host + aliases, and recompile `config/domains.cache.php`.
- **Direct PHP MCP (`/mcp` — `ROOT_ADMIN_ONLY_TOOLS`)**:
  - `papihost_domains_plugin_site_deploy`
  - `papihost_domains_plugin_site_bind`
  - `papihost_domains_plugin_site_rollback`
- **Console UI**: `DomainPluginSiteSection` embedded inside `DomainsPanel` as the 4th routing mode (`Plugin Site`), supporting both **Bind Existing App** (1-to-many with SemVer pinning) and **Deploy ZIP / URL** (1-to-1 Upload `.zip`, HTTPS URL, or Git repo with client-side JSZip manifest/separation/PHP pre-flight), plus per-domain rollback controls and inline **Bind to Domain** in `PluginsPanel`. See [`../plugins/SITE_APP_IMPLEMENTATION_PLAN.md`](../plugins/SITE_APP_IMPLEMENTATION_PLAN.md) for the full Site App specification.
