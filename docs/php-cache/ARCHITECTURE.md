# Architecture Specification: PapiHost Two-Tier PHP Cache (IONOS Shared Hosting)

## 1. Existing Codebase Baseline (`php-src`)

The caching subsystem extends the existing zero-dependency PHP 8.1+ agent in `php-src/`:

- **Namespace & Autoloading**: `PapiHost\` (registered in `php-src/bootstrap.php` mapping `PapiHost\*` -> `php-src/src/*.php`). New cache classes live under `PapiHost\Cache\` (`php-src/src/Cache/*.php`) with zero autoloader changes required.
- **Bootstrap Constants**: `PAPIHOST_ROOT`, `PAPIHOST_PUBLIC_DIR`, `PAPIHOST_CONFIG_DIR`, `PAPIHOST_STORAGE_DIR`, `PAPIHOST_SRC_DIR`, `PAPIHOST_BIN_DIR`.
- **DocumentRoot Isolation**: `php-src/public/` contains only `index.php` (6-line front controller) and `.htaccess`. All code, config, and storage live outside `public/`.
- **Front Controller**: `PapiHost\FrontController` routes `/mcp`, `/api`, `/api/<action>`, `/robots.txt`, `/sitemap.xml`, and `/` (`LandingPage`).
- **Member Workspaces**: `PapiHost\WorkspaceManager` stores per-member SQLite databases (`storage/workspaces/<member_id>/db/*.sqlite`) and ZIP VFS archives (`storage/workspaces/<member_id>/vfs/workspace.zip` with lockfile `.vfs.lock`).
- **Scheduled Jobs**: `php-src/bin/cron.php` runs allowlisted `cron_jobs` configured in `config/config.php` (also invokable via `/api/cron.run` and MCP `papihost_run_cron`).

---

## 2. IONOS Shared Hosting Constraints & Design Decisions

| IONOS Shared Hosting Constraint | Design Decision |
| :--- | :--- |
| Apache 2.4 with `.htaccess` (`mod_rewrite`, `mod_headers`, `mod_deflate`) | Optional `.htaccess` fast-path for public cached files under `public/cache/public/{host}/` |
| No `mod_xsendfile`, no Redis/Memcached, no Varnish, no reliable shared APCu | Two-stage `FrontController` + **OPcache**-compiled PHP domain registry + **SQLite** index |
| Strict inode quota (~262,144 files per contract) | **Hybrid storage**: entries `<= 64 KB` stored as SQLite BLOBs (0 extra inodes); entries `> 64 KB` stored on disk |
| ~100 MB+ workspace ZIPs with bounded PHP memory/timeout | **Lazy single-entry extraction** via `ZipArchive::getStream()` + 64 KB chunked streaming |
| Shared network filesystem (NFS) SQLite locking caveats | Default SQLite `PRAGMA journal_mode = DELETE` (matching `WorkspaceManager.php`), configurable to `WAL` only when verified on local disk |
| Private workspace authorization required on every request | Private cache stored strictly in `storage/cache/` (outside `public/`), gated by auth + immediate `session_write_close()` |

---

## 3. Target Directory Layout

```text
php-src/
├── bootstrap.php                         # Existing PSR-4 autoloader (auto-loads PapiHost\Cache\*)
├── config/
│   ├── config.example.php                # Add 'cache' and 'domains' configuration blocks
│   ├── config.php                        # Live server config (outside DocumentRoot)
│   └── domains.cache.php                 # Generated OPcache-compiled domain lookup array
├── bin/
│   ├── cron.php                          # Existing CLI cron runner
│   └── jobs/
│       └── cache_gc.php                  # Allowlisted cron job for LRU cache eviction
├── src/
│   ├── FrontController.php               # Extended with Stage-1 cache & multi-domain routing
│   ├── WorkspaceManager.php              # Extended with cache invalidation hooks on VFS mutations
│   └── Cache/
│       ├── CacheConfig.php               # Immutable typed config resolved from config.php
│       ├── CacheEntry.php                # Readonly DTO for a cached file/object
│       ├── CacheException.php            # Base exception + Security/NotFound subclasses
│       ├── SafePath.php                  # Host sanitizer, ZIP entry normalizer, Zip Slip guard
│       ├── DomainRegistry.php            # OPcache-backed multi-domain host resolver
│       ├── CacheStore.php                # SQLite hybrid store (<=64KB BLOB, >64KB disk) + flock()
│       ├── ZipCacheExtractor.php         # Lazy version-keyed ZIP stream extractor
│       ├── WorkspaceAccessInterface.php  # Auth contract for private workspace file delivery
│       ├── MemberWorkspaceAccess.php     # Reference Bearer/session ACL check + session_write_close()
│       ├── HttpFileResponder.php         # ETag/304, Byte-Range 206, chunked streamer, headers
│       ├── PublicPageCache.php           # Multi-domain public front-site cache writer & purger
│       └── CacheGarbageCollector.php     # Dual-quota (bytes + inodes) LRU eviction & orphan sweep
├── storage/
│   ├── workspaces/
│   │   └── <member_id>/vfs/workspace.zip # Source ZIP archives (~100MB+)
│   └── cache/                            # Outside DocumentRoot (protected by storage/.htaccess)
│       ├── index.sqlite                  # SQLite metadata + <=64KB BLOBs
│       ├── locks/                        # Per-key flock() lockfiles
│       └── private/                      # Extracted files >64KB (2-char sharded)
│           └── {ab}/{sha256}.bin
└── public/                               # Apache DocumentRoot
    ├── .htaccess                         # Minimal IONOS-safe public cache bypass + index.php fallback
    ├── index.php                         # Unchanged 6-line bootstrap delegating to FrontController
    └── cache/
        └── public/                       # Optional public static/page mirror (auto-created if enabled)
            ├── .htaccess                 # Explicitly disables PHP/CGI execution + nosniff
            └── {sanitized_host}/
                ├── index.html
                └── assets/app.css
```

---

## 4. Request Lifecycles

### 4.1 Tier 1 — Public Multi-Domain Front-Site Cache

1. **Apache `.htaccess` Bypass (Optional, Recommended for Public Assets/Pages)**:
   - Applies only when `REQUEST_METHOD` is `GET` or `HEAD`, `QUERY_STRING` is empty, `HTTP_HOST` matches strict `^[a-z0-9.-]+$` (no `..`), and the target file exists inside `public/cache/public/{host}{uri}`.
   - For HTML pages, bypasses only when no logged-in session cookie is present; fingerprinted static assets (`.css`, `.js`, `.png`, `.webp`, `.svg`, `.woff2`) bypass unconditionally.
   - Served straight by Apache with **0 ms PHP boot**.
2. **Cache Miss -> `public/index.php` -> `FrontController` (Stage 1)**:
   - Preserves existing PapiHost routes first (`/mcp`, `/api`, `/api/<action>`, `/robots.txt`, `/sitemap.xml`).
   - Resolves `HTTP_HOST` via OPcache-compiled `DomainRegistry::resolveHost()`.
   - If the request maps to a static asset or cacheable front-site file for that domain:
     - Checks `If-None-Match` (`ETag`) / `If-Modified-Since` -> `304 Not Modified`.
     - Loads/renders content, writes atomically (`temp` + `rename()`) to `public/cache/public/{host}{uri}` (rejecting `.php`/`.phtml` extensions), and streams with `Cache-Control: public, max-age=...`.
   - Dynamic/uncacheable requests fall through cleanly to Stage 2 application handling.

### 4.2 Tier 2 — Private Workspace ZIP Extraction Cache

Private workspace files **never** live under `public/` and **always** pass through `FrontController` Stage 1:

1. **Route Match**: e.g. `GET /workspace/{member_id}/files/{entry_path}`.
2. **Authorization & ACL**: `WorkspaceAccessInterface::authorize($memberId, $entryPath)` verifies user session or scoped Bearer token (`mcp.tokens` with `scope === 'member'` and matching `member_id`, or admin scope).
3. **Immediate Session Unlock**: If PHP sessions are active (`session_status() === PHP_SESSION_ACTIVE`), call `session_write_close()` **before** any disk/ZIP/streaming work so parallel browser requests are never serialized on the session lock.
4. **Versioned Cache Key**:
   - Locate `storage/workspaces/{member_id}/vfs/workspace.zip`.
   - Compute `source_hash = hash('sha256', realpath($zip) . '|' . filemtime($zip) . '|' . filesize($zip))`.
   - Normalize `$entryPath` via `SafePath::normalizeZipEntry()`.
   - Compute `cache_key = hash('sha256', 'private_zip|' . $memberId . '|' . $source_hash . '|' . $entryPath)`.
5. **Fast Cache Hit**:
   - Lookup `$cacheKey` in `CacheStore::get()` (SQLite primary-key lookup, never opens `ZipArchive`).
   - Check `If-None-Match` / `If-Modified-Since` -> return `304 Not Modified` immediately.
   - Stream BLOB or sharded `.bin` file via `HttpFileResponder` (`200` or `206 Partial Content` for `Range` requests).
6. **Cache Miss (Stamped-Safe Lazy Extraction)**:
   - Acquire exclusive `flock()` on `storage/cache/locks/{cache_key}.lock`.
   - Re-check `CacheStore::get($cacheKey)` (double-checked locking).
   - Open `workspace.zip` (`ZipArchive::RDONLY`), reject POSIX symlinks (`($attr >> 16) & 0170000 === 0120000`), open stream with `getStream($entryPath)`.
   - Pipe stream into `CacheStore::putFromStream()` enforcing `max_single_entry_bytes` (Zip Bomb protection):
     - Total bytes `<= 65536`: stored directly in SQLite `blob_data`.
     - Total bytes `> 65536`: spilled to temp file in `storage/cache/private/{ab}/`, atomically `rename()`d to `{sha256}.bin`, metadata saved in SQLite.
   - Invalidate older `source_hash` entries for the same `source_id` (`workspace:{member_id}`).
   - Release lock and stream response.

### 4.3 Cache Invalidation Integration with `WorkspaceManager`

Whenever `WorkspaceManager` mutates `workspace.zip`:
- `writeVfsFile()`
- `deleteVfsPath()`
- `importVfsZip()`
- `purgeWorkspace()`

Because cache keys embed `filemtime(workspace.zip) + filesize(workspace.zip)`, mutations **automatically** cause subsequent reads to target a fresh `source_hash`. Adding an optional post-mutation call to `CacheStore::invalidateBySource("workspace:{$memberId}")` frees stale disk space immediately rather than waiting for LRU GC.

---

## 5. SQLite Hybrid Cache Schema (`storage/cache/index.sqlite`)

### Connection PRAGMAs
```sql
PRAGMA journal_mode = DELETE; -- IONOS NFS-safe default (configurable to WAL if local SSD verified)
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA temp_store = MEMORY;
```

### Tables & Indexes
```sql
CREATE TABLE IF NOT EXISTS cache_entries (
    cache_key        TEXT PRIMARY KEY,
    tier             TEXT NOT NULL CHECK (tier IN ('public', 'private_zip')),
    domain           TEXT,
    source_id        TEXT NOT NULL,     -- e.g. 'workspace:ada-dev' or 'domain:example.com'
    source_hash      TEXT NOT NULL,     -- version fingerprint (mtime+size or release hash)
    entry_path       TEXT NOT NULL,     -- normalized virtual or URL path
    storage_mode     TEXT NOT NULL CHECK (storage_mode IN ('blob', 'disk')),
    blob_data        BLOB,              -- non-null when storage_mode = 'blob' (<= 65536 bytes)
    disk_path        TEXT,              -- relative path under storage/cache/private/ when 'disk'
    mime_type        TEXT NOT NULL,
    etag             TEXT NOT NULL,     -- strong quoted or raw sha256 token
    size_bytes       INTEGER NOT NULL,
    created_at       INTEGER NOT NULL,
    last_accessed_at INTEGER NOT NULL,
    expires_at       INTEGER            -- NULL = version-invalidated only
);

CREATE INDEX IF NOT EXISTS idx_cache_lru     ON cache_entries (last_accessed_at ASC);
CREATE INDEX IF NOT EXISTS idx_cache_source  ON cache_entries (source_id, source_hash);
CREATE INDEX IF NOT EXISTS idx_cache_expires ON cache_entries (expires_at) WHERE expires_at IS NOT NULL;
```

**Write-Contention Throttling**: On cache hits, only execute `UPDATE cache_entries SET last_accessed_at = :now WHERE cache_key = :key` when `($now - $entry->lastAccessedAt) >= 300` (5 minutes). This avoids SQLite write locks on hot read paths.

---

## 6. Configuration Schema (`php-src/config/config.example.php`)

```php
'cache' => [
    'enabled' => true,
    'storage_dir' => $baseDir . '/storage/cache',
    'public_cache_dir' => $baseDir . '/public/cache/public',
    'public_bypass_enabled' => true,
    'sqlite_journal_mode' => 'DELETE',     // 'DELETE' (IONOS-safe) or 'WAL'
    'blob_threshold_bytes' => 65536,       // <= 64 KB in SQLite BLOB, > 64 KB on disk
    'max_disk_bytes' => 500 * 1024 * 1024, // 500 MB soft cap
    'max_disk_files' => 10000,             // Hard inode cap for storage/cache/private
    'max_single_entry_bytes' => 150 * 1024 * 1024, // 150 MB Zip Bomb ceiling
    'touch_throttle_sec' => 300,           // Update LRU timestamp at most every 5 min
    'probabilistic_gc_percent' => 1,       // 1% chance on cache write if cron not running
    'public_default_ttl_sec' => 3600,
    'private_cache_control' => 'private, no-cache, must-revalidate',
],

'domains' => [
    // Example multi-domain registry (compiled to config/domains.cache.php for OPcache)
    // 'example.com' => [
    //     'app' => 'landing',
    //     'public_root' => $baseDir . '/site/example.com',
    //     'cache_public' => true,
    //     'workspace_member_id' => null,
    // ],
],
```

---

## 7. Security & Hardening Checklist

1. **Host Header Safety**: Every `HTTP_HOST` is lowercased, stripped of `:port`, matched against `^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$` (no `..`), and verified against `DomainRegistry` allowlist before any cache lookup or write.
2. **Zip Slip Prevention**: Reject `\0`, control chars, backslashes, drive prefixes (`C:`), leading `/`, `..` segments, and POSIX symlinks (`0120000`). Never map raw entry paths to disk paths—always use `{ab}/{sha256}.bin`.
3. **Zip Bomb Prevention**: Never trust the ZIP header's reported uncompressed size alone. Count actual decompressed bytes while streaming `ZipArchive::getStream()`; abort, unlink temp file, and throw `CacheSecurityException` if `max_single_entry_bytes` is exceeded.
4. **Zero Script Execution in Cache Directories**:
   - `public/cache/public/.htaccess` removes PHP handlers (`RemoveHandler .php .phtml .php8`, `Options -ExecCGI`) and forces `X-Content-Type-Options: nosniff`.
   - `PublicPageCache` refuses to write `.php`, `.phtml`, `.phar`, `.htaccess`, or dot-prefixed files.
5. **Private Content XSS / Proxy Leak Prevention**:
   - Send `Cache-Control: private, no-cache, must-revalidate`, `Vary: Cookie, Authorization`, and `X-Content-Type-Options: nosniff`.
   - Force `Content-Disposition: attachment` for active browser types (`text/html`, `image/svg+xml`, `application/javascript`, `application/xhtml+xml`) when served from untrusted private workspaces unless explicitly sandboxed.
6. **No Session Blocking**: Always call `session_write_close()` after authorization and before ZIP extraction or file streaming.

---

## 8. Performance & Operational KPIs

| Metric | Target |
| :--- | :--- |
| Public asset/page `.htaccess` cache hit | `< 20 ms` TTFB, `0 MB` PHP memory |
| Private workspace `304 Not Modified` hit | `< 30 ms` TTFB, 0 ZIP opens |
| Streaming a `100 MB` cached file (`200` / `206`) | `< 16 MB` peak PHP memory |
| Inodes used for 5,000 cached files `<= 64 KB` | `0` extra disk files (stored inside `index.sqlite`) |
| Stale cache eviction after ZIP update | Automatic on next read + hourly `bin/cron.php cache_gc` |
