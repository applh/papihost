# Agile Implementation Plan (6 Sprints / AI Studio Conversations)

Each sprint corresponds to **one Google AI Studio conversation**, produces working PHP 8.1+ code integrated with `php-src` (`PapiHost`), includes automated CLI verification tests, and ends with an explicit **Next Prompt & Mode** handoff.

---

## Sprint Roadmap Overview

| Sprint | Focus | Key Deliverables (`php-src/`) | AI Studio Mode |
| :--- | :--- | :--- | :--- |
| **1** | Core Foundations & OPcache Domain Registry | `CacheConfig`, `CacheException`, `SafePath`, `DomainRegistry`, `public/cache/public/.htaccess` | Build / Code Mode |
| **2** | SQLite Hybrid Store (BLOB + Disk) & Locking | `CacheEntry`, `CacheStore` (<=64KB BLOB, >64KB disk, `flock()`, atomic writes) | Build / Code Mode |
| **3** | Secure Lazy ZIP Archive Extractor | `ZipCacheExtractor` + `WorkspaceManager` cache invalidation hook | Build / Code Mode |
| **4** | HTTP Streamer (`304`, `Range`) & Auth Gate | `WorkspaceAccessInterface`, `MemberWorkspaceAccess`, `HttpFileResponder` | Build / Code Mode |
| **5** | Multi-Domain Front-Site Cache & Routing | `PublicPageCache`, `FrontController` Stage-1 hook, `public/.htaccess`, `config.example.php` | Build / Code Mode |
| **6** | LRU Garbage Collector, Audit & IONOS Runbook | `CacheGarbageCollector`, `bin/jobs/cache_gc.php`, Security Audit, `IONOS_DEPLOYMENT.md` | Review & Audit Mode |

---

## Sprint 1 — Core Foundations, Security Utilities & OPcache Domain Registry

### User Story
As a hosting administrator, I want strict host/path validation and an OPcache-accelerated multi-domain registry so every downstream cache tier is safe from traversal and fast on IONOS shared hosting.

### Scope & Deliverables
1. `php-src/src/Cache/CacheConfig.php` — immutable configuration object built from `config/config.php` (`$config['cache']`) with IONOS-safe defaults (`sqlite_journal_mode = DELETE`, `blob_threshold_bytes = 65536`, `max_disk_bytes = 500MB`, `max_disk_files = 10000`, `max_single_entry_bytes = 150MB`).
2. `php-src/src/Cache/CacheException.php`, `CacheSecurityException.php`, `CacheNotFoundException.php`.
3. `php-src/src/Cache/SafePath.php`:
   - `sanitizeHost(string $rawHost): string` (lowercase, strip `:port`, allow `[a-z0-9.-]`, block `..` and leading/trailing dots/hyphens).
   - `normalizeZipEntry(string $rawPath): string` (block `\0`, control chars, backslashes, drive prefixes, leading `/`, `..`).
   - `normalizePublicUri(string $rawUri): string` (block traversal, query strings, dotfiles, `.php`/`.phtml`/`.phar` extensions; map `/` -> `/index.html`).
   - `shardedDiskRelativePath(string $cacheKey): string` (`{ab}/{sha256}.bin`).
4. `php-src/src/Cache/DomainRegistry.php` — compiles `$config['domains']` into `config/domains.cache.php` via atomic temp-file + `rename()` + `opcache_invalidate()`, providing `resolveHost(string $rawHost): ?array`.
5. `php-src/public/cache/public/.htaccess` — disables PHP/CGI execution (`RemoveHandler`, `Options -ExecCGI`) and sets `X-Content-Type-Options: nosniff`.
6. `php-src/tests/sprint1_test.php` — standalone CLI test suite.

### Definition of Done
- `php -l` passes on all new files with `declare(strict_types=1);` and namespace `PapiHost\Cache`.
- `php php-src/tests/sprint1_test.php` passes all positive & malicious input cases (Host traversal, Zip Slip, `.php` public URI rejection, OPcache compile/reload).
- Zero Composer dependencies.

### Conversation 1 Prompt
```text
[Attach/paste docs/php-cache/ARCHITECTURE.md, docs/php-cache/PROJECT_STATE.md, and php-src/bootstrap.php]

We are executing Sprint 1 of the PapiHost PHP Cache subsystem (PHP 8.1+, namespace PapiHost\Cache, zero Composer dependencies, optimized for IONOS shared hosting).

Deliverables to write:
1. php-src/src/Cache/CacheConfig.php — immutable typed config constructed from $config array (resolving paths from PAPIHOST_STORAGE_DIR / PAPIHOST_PUBLIC_DIR / PAPIHOST_CONFIG_DIR with IONOS-safe defaults: sqlite_journal_mode='DELETE', blob_threshold_bytes=65536, max_disk_bytes=524288000, max_disk_files=10000, max_single_entry_bytes=157286400, touch_throttle_sec=300).
2. php-src/src/Cache/CacheException.php, php-src/src/Cache/CacheSecurityException.php, php-src/src/Cache/CacheNotFoundException.php.
3. php-src/src/Cache/SafePath.php — static helpers:
   - sanitizeHost(string $rawHost): string (strip port, lowercase, regex ^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$, reject '..').
   - normalizeZipEntry(string $rawPath): string (reject null bytes, control chars, drive letters, '..', empty path).
   - normalizePublicUri(string $rawUri): string (reject traversal, hidden dotfiles, .php/.phtml/.phar/.htaccess; map trailing '/' to '/index.html').
   - shardedRelativePath(string $cacheKey): string (returns '{ab}/{cacheKey}.bin').
4. php-src/src/Cache/DomainRegistry.php — compiles domain config array to config/domains.cache.php atomically (temp + rename + opcache_invalidate) and exposes resolveHost(string $rawHost): ?array and rebuild(array $domains): void.
5. php-src/public/cache/public/.htaccess — IONOS Apache 2.4 no-exec rules + X-Content-Type-Options: nosniff.
6. php-src/tests/sprint1_test.php — standalone CLI verification script testing all edge cases.

At the end of your response, provide:
- The exact PROJECT_STATE.md update block (files created + public method signatures)
- The Next Prompt and recommended Google AI Studio Mode for Sprint 2.
```

### End-of-Sprint 1 Handoff
- **Next Mode**: **Build / Code Mode** (Thinking: Medium, Temperature: `0.2`)
- **Next Prompt**: Use the **Conversation 2 Prompt** below (after updating `PROJECT_STATE.md`).

---

## Sprint 2 — SQLite Hybrid Cache Store (BLOB + Disk) & Atomic Locking

### User Story
As a developer, I want a concurrency-safe cache store that stores small files (`<= 64 KB`) inside SQLite BLOBs and larger files atomically on disk so we avoid inode exhaustion and partial writes under concurrent traffic.

### Scope & Deliverables
1. `php-src/src/Cache/CacheEntry.php` — immutable DTO representing a row from `cache_entries`.
2. `php-src/src/Cache/CacheStore.php`:
   - Opens `storage/cache/index.sqlite` with configured `journal_mode` (`DELETE` default), `synchronous=NORMAL`, `busy_timeout=5000`, auto-creating schema and indexes (`idx_cache_lru`, `idx_cache_source`, `idx_cache_expires`).
   - `withLock(string $cacheKey, callable $callback): mixed` using per-key `flock()` in `storage/cache/locks/`.
   - `get(string $cacheKey): ?CacheEntry` — returns `null` if missing/expired (cleaning up expired entry); throttles `last_accessed_at` updates using `touch_throttle_sec`.
   - `putFromStream(string $cacheKey, array $meta, $stream, int $maxBytes): CacheEntry` — reads 64 KB chunks; stores in SQLite BLOB if `<= blobThresholdBytes`, otherwise spills cleanly to temp file in `storage/cache/private/{ab}/`, atomically `rename()`s to `{sha256}.bin`, and upserts metadata. Aborts and unlinks temp file if `$maxBytes` is exceeded (throws `CacheSecurityException`).
   - `delete(string $cacheKey): bool` and `invalidateBySource(string $sourceId, ?string $keepSourceHash = null): int`.
   - `resolveDiskPath(CacheEntry $entry): string`.
3. `php-src/tests/sprint2_test.php` — verifies 64 KB BLOB vs 65 KB disk spillover, `$maxBytes` abort cleanup, throttled LRU touch, expiration, and stale source invalidation.

### Definition of Done
- `<= 64 KB` entries create 0 files in `storage/cache/private/`.
- `> 64 KB` entries create exactly 1 sharded `.bin` file with atomic replacement.
- Aborted oversized streams leave 0 temp files and 0 DB rows.

### Conversation 2 Prompt
```text
[Attach/paste docs/php-cache/ARCHITECTURE.md, updated docs/php-cache/PROJECT_STATE.md, and Sprint 1 files]

We are executing Sprint 2 of the PapiHost PHP Cache subsystem: SQLite Hybrid Cache Store (BLOB + Disk) & Concurrency Locking.

Deliverables to write:
1. php-src/src/Cache/CacheEntry.php — immutable value object matching cache_entries columns (cacheKey, tier, domain, sourceId, sourceHash, entryPath, storageMode, blobData, diskPath, mimeType, etag, sizeBytes, createdAt, lastAccessedAt, expiresAt).
2. php-src/src/Cache/CacheStore.php:
   - Initializes PDO SQLite at CacheConfig->sqlitePath() with PRAGMA journal_mode (DELETE default from config), synchronous=NORMAL, busy_timeout=5000, temp_store=MEMORY.
   - Auto-creates cache_entries table and idx_cache_lru, idx_cache_source, idx_cache_expires indexes.
   - withLock(string $cacheKey, callable $callback): mixed using exclusive flock() on storage/cache/locks/{sha256}.lock.
   - get(string $cacheKey): ?CacheEntry (returns null & removes if expired; verifies disk file still exists for 'disk' mode; updates last_accessed_at only when older than touchThrottleSec).
   - putFromStream(string $cacheKey, array $meta, $stream, int $maxBytes): CacheEntry (reads in 64KB chunks; keeps <= blobThresholdBytes in SQLite BLOB; spills > blobThresholdBytes to temp file + atomic rename to sharded .bin path; throws CacheSecurityException and cleans up temp file if $maxBytes exceeded; computes incremental sha256 ETag while streaming).
   - delete(string $cacheKey): bool and invalidateBySource(string $sourceId, ?string $keepSourceHash = null): int.
   - resolveAbsoluteDiskPath(CacheEntry $entry): string.
3. php-src/tests/sprint2_test.php — standalone CLI tests verifying BLOB vs disk boundary (64KB vs 65KB), maxBytes overflow cleanup, stale source invalidation, TTL expiry, and throttled touch.

At the end of your response, provide:
- The exact PROJECT_STATE.md update block
- The Next Prompt and recommended Google AI Studio Mode for Sprint 3.
```

### End-of-Sprint 2 Handoff
- **Next Mode**: **Build / Code Mode** (Thinking: Medium, Temperature: `0.2`)
- **Next Prompt**: Use the **Conversation 3 Prompt** below.

---

## Sprint 3 — Secure Lazy ZIP Extractor & `WorkspaceManager` Integration

### User Story
As a member accessing files in a ~100 MB workspace ZIP archive, I want individual entries lazily extracted and cached with automatic invalidation whenever the ZIP changes, while blocking Zip Slip and Zip Bomb attacks.

### Scope & Deliverables
1. `php-src/src/Cache/ZipCacheExtractor.php`:
   - `fetchWorkspaceEntry(string $memberId, string $entryPath, ?string $domain = null): CacheEntry`
   - `fetchZipEntry(string $zipPath, string $sourceId, string $entryPath, ?string $domain = null): CacheEntry`
   - Validates `$memberId` and confines `$zipPath` inside configured `workspaces_dir` using `realpath()`.
   - Computes `sourceHash = sha256(realpath + '|' + filemtime + '|' . filesize)` and `cacheKey`.
   - Fast path: returns `CacheStore::get($cacheKey)` without opening `ZipArchive`.
   - Miss path: `CacheStore::withLock()` + double-check -> `ZipArchive::open($zipPath, ZipArchive::RDONLY)` -> reject POSIX symlinks via `getExternalAttributesIndex()` (`0120000`) -> stream via `getStream()` into `CacheStore::putFromStream()` enforcing `maxSingleEntryBytes`.
   - Safe MIME detection (`finfo` + accurate web MIME map for `.css`, `.js`, `.mjs`, `.svg`, `.json`, `.woff2`, `.webp`, `.pdf`, `.mp4`).
   - Cleans stale versions via `CacheStore::invalidateBySource($sourceId, $sourceHash)`.
2. Surgical integration patch for `php-src/src/WorkspaceManager.php` (optional injected `?CacheStore` or helper hook called in `writeVfsFile`, `deleteVfsPath`, `importVfsZip`, `purgeWorkspace` to proactively invalidate `workspace:{$memberId}`).
3. `php-src/tests/sprint3_test.php` — generates temporary ZIP fixtures testing cold extraction, warm cache hit (verifying ZIP isn't needed on hit), archive modification auto-invalidation, Zip Slip rejection, symlink rejection, and Zip Bomb byte cap.

### Definition of Done
- Warm cache hits never open `ZipArchive`.
- Updating `workspace.zip` immediately serves updated content and deletes stale cache entries.
- Traversal (`../`), symlink entries, and entries exceeding `maxSingleEntryBytes` fail safely with `CacheSecurityException`.

### Conversation 3 Prompt
```text
[Attach/paste docs/php-cache/ARCHITECTURE.md, updated docs/php-cache/PROJECT_STATE.md, Sprint 1–2 files, and php-src/src/WorkspaceManager.php]

We are executing Sprint 3 of the PapiHost PHP Cache subsystem: Secure Lazy ZIP Extractor & WorkspaceManager Cache Invalidation.

Deliverables to write:
1. php-src/src/Cache/ZipCacheExtractor.php:
   - fetchWorkspaceEntry(string $memberId, string $entryPath, ?string $domain = null): CacheEntry (resolves storage/workspaces/<member_id>/vfs/workspace.zip matching WorkspaceManager conventions).
   - fetchZipEntry(string $zipPath, string $sourceId, string $entryPath, ?string $domain = null): CacheEntry.
   - Normalizes $entryPath via SafePath::normalizeZipEntry() and verifies $zipPath confinement via realpath().
   - Computes versioned sourceHash (realpath + filemtime + filesize) and cacheKey.
   - Fast path: returns CacheStore::get($cacheKey) without opening ZipArchive.
   - Miss path: uses CacheStore::withLock() + double-checked CacheStore::get(); opens ZipArchive::RDONLY; rejects POSIX symlinks via getExternalAttributesIndex() (($attr >> 16) & 0170000 === 0120000); streams via getStream() into CacheStore::putFromStream() with maxSingleEntryBytes guard; cleans stale hashes via invalidateBySource($sourceId, $sourceHash).
   - Accurate MIME detection (extension map for web assets + finfo fallback).
2. Minimal, backward-compatible patch to php-src/src/WorkspaceManager.php adding an optional ?CacheStore dependency (default null) that invalidates "workspace:{$memberId}" after writeVfsFile, deleteVfsPath, importVfsZip, and purgeWorkspace.
3. php-src/tests/sprint3_test.php — creates real temp ZIPs to test cold extraction, warm hit, ZIP update auto-invalidation, Zip Slip rejection, symlink rejection, and maxSingleEntryBytes Zip Bomb abort.

At the end of your response, provide:
- The exact PROJECT_STATE.md update block
- The Next Prompt and recommended Google AI Studio Mode for Sprint 4.
```

### End-of-Sprint 3 Handoff
- **Next Mode**: **Build / Code Mode** (Thinking: Medium, Temperature: `0.2`)
- **Next Prompt**: Use the **Conversation 4 Prompt** below.

---

## Sprint 4 — HTTP File Responder (`304`, `Range`) & Workspace Authorization Gate

### User Story
As an authenticated workspace member, I want resumable, cache-aware HTTP delivery of my private workspace files that never stalls parallel requests and never leaks private assets to unauthorized users or shared proxies.

### Scope & Deliverables
1. `php-src/src/Cache/WorkspaceAccessInterface.php` — contract: `authorize(string $memberId, string $entryPath): bool`.
2. `php-src/src/Cache/MemberWorkspaceAccess.php` — verifies either:
   - Scoped Bearer token from `$config['mcp']` (`admin` scope or `member` scope matching `$memberId`, constant-time `hash_equals()`), OR
   - Active authenticated PHP session matching `$memberId`, followed **immediately** by `session_write_close()` to release PHP's session file lock before I/O.
3. `php-src/src/Cache/HttpFileResponder.php`:
   - `respond(CacheEntry $entry, bool $isPrivate, ?string $downloadName = null, bool $allowInlineActiveContent = false): never`
   - Supports `HEAD` requests (headers only).
   - Evaluates `HTTP_IF_NONE_MATCH` (strong/weak `W/` tags, comma lists, `*`) and `HTTP_IF_MODIFIED_SINCE` -> `304 Not Modified`.
   - Parses `HTTP_RANGE` (`bytes=start-end`, `bytes=start-`, `bytes=-suffix`) -> `206 Partial Content` with `Content-Range` or `416 Range Not Satisfiable`.
   - Clears all PHP output buffers (`ob_end_clean()`), sends `Accept-Ranges: bytes`, `X-Content-Type-Options: nosniff`, `Cache-Control` (`private, no-cache, must-revalidate` + `Vary: Cookie, Authorization` when private; `public, max-age=...` when public), and forces `Content-Disposition: attachment` for active MIME types (`text/html`, `image/svg+xml`, `application/javascript`, `application/xhtml+xml`) when private unless `$allowInlineActiveContent` is explicitly true.
   - Streams from SQLite BLOB or disk file in 64 KB chunks checking `connection_aborted()`.
4. `php-src/tests/sprint4_test.php` — unit tests for ETag matching, Range parser (single/open-ended/suffix/416), security headers, and chunked byte-slice output.

### Definition of Done
- Peak PHP memory stays `< 16 MB` when streaming large disk files.
- `session_write_close()` is guaranteed before streaming.
- Unauthorized requests fail closed (`403 Forbidden`) with `Cache-Control: no-store`.

### Conversation 4 Prompt
```text
[Attach/paste docs/php-cache/ARCHITECTURE.md, updated docs/php-cache/PROJECT_STATE.md, Sprint 1–3 files, and php-src/src/Security.php]

We are executing Sprint 4 of the PapiHost PHP Cache subsystem: HTTP File Responder (304/Range/Streaming) & Workspace Authorization Gate.

Deliverables to write:
1. php-src/src/Cache/WorkspaceAccessInterface.php — authorize(string $memberId, string $entryPath): bool.
2. php-src/src/Cache/MemberWorkspaceAccess.php — implements WorkspaceAccessInterface using PapiHost config/auth conventions:
   - Supports Authorization: Bearer <token> matching mcp.token (admin) or mcp.tokens (scope='admin' or scope='member' with matching member_id) via hash_equals().
   - Also supports optional PHP session check ($_SESSION['papihost_member_id']) and ALWAYS calls session_write_close() before returning so parallel browser asset requests never block on PHP session file locks.
3. php-src/src/Cache/HttpFileResponder.php:
   - Pure helper methods (testable in CLI): matchesIfNoneMatch(?string $header, string $etag): bool and parseByteRange(?string $header, int $totalSize): ?array (returning start/end/unsatisfiable).
   - respond(CacheEntry $entry, bool $isPrivate, ?string $downloadName = null, bool $allowInlineActiveContent = false): never.
   - Handles HEAD, 304 Not Modified (ETag + Last-Modified), 206 Partial Content, and 416 Range Not Satisfiable.
   - Clears all output buffers, emits strict security & caching headers (private: Cache-Control: private, no-cache, must-revalidate + Vary: Cookie, Authorization; forces Content-Disposition: attachment for active MIME types like text/html, image/svg+xml, application/javascript when private unless opted in).
   - Streams BLOB or disk file in 64KB chunks with connection_aborted() checks.
4. php-src/tests/sprint4_test.php — standalone CLI tests verifying ETag matching, Range calculation (normal, open-ended, suffix, out-of-bounds 416), auth token scoping, and active-content attachment headers.

At the end of your response, provide:
- The exact PROJECT_STATE.md update block
- The Next Prompt and recommended Google AI Studio Mode for Sprint 5.
```

### End-of-Sprint 4 Handoff
- **Next Mode**: **Build / Code Mode** (Thinking: Medium, Temperature: `0.2`)
- **Next Prompt**: Use the **Conversation 5 Prompt** below.

---

## Sprint 5 — Multi-Domain Public Cache, `FrontController` Integration & `.htaccess` Bypass

### User Story
As a visitor on any domain hosted by PapiHost, I want public front-site assets and pages served at native Apache speed on cache hits while `public/index.php` (`FrontController`) remains the centralized multi-domain router.

### Scope & Deliverables
1. `php-src/src/Cache/PublicPageCache.php`:
   - `put(string $host, string $uri, string $content): string` — sanitizes host & URI via `SafePath`, atomically writes to `public/cache/public/{host}{uri}`, rejects forbidden extensions.
   - `getFilePath(string $host, string $uri): ?string`
   - `purgePath(string $host, string $uri): bool` & `purgeDomain(string $host): int`.
2. Update `php-src/src/FrontController.php`:
   - Preserves existing PapiHost system routes (`/mcp`, `/api`, `/api/<action>`, `/robots.txt`, `/sitemap.xml`) untouched.
   - Adds **Stage-1 private workspace delivery route**: `/workspace/{member_id}/files/{entry_path}` -> `MemberWorkspaceAccess` -> `ZipCacheExtractor` -> `HttpFileResponder`.
   - Adds **Stage-1 multi-domain public front-site lookup** via `DomainRegistry`: serves static files/cached public pages from configured `public_root` (mirroring into `PublicPageCache` on miss) before falling back to `LandingPage` or 404.
3. Update `php-src/public/.htaccess`:
   - Preserves dotfile deny and `HTTP_AUTHORIZATION` pass-through.
   - Adds IONOS-safe public cache bypass rules checking `GET`/`HEAD`, empty query string, strict `HTTP_HOST` regex, cookie bypass for HTML pages (static assets bypass unconditionally), and `%{DOCUMENT_ROOT}/cache/public/%{HTTP_HOST}%{REQUEST_URI}` existence before falling back to `index.php`.
   - Adds optional `mod_deflate` and `mod_expires` blocks wrapped in `<IfModule>` for IONOS safety.
4. Update `php-src/config/config.example.php` with the documented `cache` and `domains` blocks (and `cron_jobs['cache_gc']`).
5. `php-src/tests/sprint5_test.php` — tests multi-domain isolation, `.php` public write blocking, atomic write/purge, and `FrontController` path routing helpers.

### Definition of Done
- Existing `/mcp`, `/api/*`, `/robots.txt`, `/sitemap.xml`, and `/` landing page continue working identically.
- Public static assets for configured domains bypass PHP on the 2nd request via `.htaccess`.
- Workspace URLs never write into `public/cache/public/`.

### Conversation 5 Prompt
```text
[Attach/paste docs/php-cache/ARCHITECTURE.md, updated docs/php-cache/PROJECT_STATE.md, Sprint 1–4 files, php-src/src/FrontController.php, php-src/public/.htaccess, and php-src/config/config.example.php]

We are executing Sprint 5 of the PapiHost PHP Cache subsystem: Multi-Domain Public Cache, FrontController Stage-1 Integration, and IONOS Apache .htaccess Bypass.

Deliverables to write/update:
1. php-src/src/Cache/PublicPageCache.php:
   - Maps (host, uri) safely to public/cache/public/{host}{normalizedUri} using SafePath (blocks traversal, query strings, dotfiles, and .php/.phtml/.phar).
   - put(string $host, string $uri, string $content): string (atomic temp + rename, auto-creates subdirectories with 0755).
   - getFilePath(string $host, string $uri): ?string, purgePath(string $host, string $uri): bool, purgeDomain(string $host): int.
2. Surgical update to php-src/src/FrontController.php:
   - Keep existing /mcp, /api, /api/<action>, /robots.txt, /sitemap.xml routes intact and prioritized.
   - Add Stage-1 route for /workspace/{member_id}/files/{entry_path}: authorize via MemberWorkspaceAccess (403 no-store on fail), fetch via ZipCacheExtractor (404 on missing, 400 on security violation), stream via HttpFileResponder($entry, isPrivate: true).
   - Add Stage-1 multi-domain front-site handler via DomainRegistry: when HTTP_HOST matches a configured domain with public_root, serve static/front-site files with ETag/304 and populate PublicPageCache on miss; fall back cleanly to LandingPage (for '/') or 404.
3. Update php-src/public/.htaccess (IONOS Apache 2.4 safe):
   - Keep dotfile deny and Authorization header forwarding.
   - Add safe public cache bypass to cache/public/%{HTTP_HOST}%{REQUEST_URI} (and index.html for '/') for GET/HEAD + empty query string + strict host regex ^[a-z0-9.-]+$ (no '..'); static assets bypass unconditionally, HTML bypasses when no auth cookie is set.
   - Wrap mod_deflate / mod_expires in <IfModule> blocks; route misses to index.php.
4. Update php-src/config/config.example.php with 'cache', 'domains', and 'cron_jobs' => ['cache_gc' => ...].
5. php-src/tests/sprint5_test.php — verifies PublicPageCache isolation, forbidden extension rejection, domain purge, and FrontController route matching.

At the end of your response, provide:
- The exact PROJECT_STATE.md update block
- The Next Prompt and recommended Google AI Studio Mode for Sprint 6.
```

### End-of-Sprint 5 Handoff
- **Next Mode**: **Review & Audit Mode** (Thinking: High, Temperature: `0.2`)
- **Next Prompt**: Use the **Conversation 6 Prompt** below.

---

## Sprint 6 — LRU Garbage Collector, Cron Job, Security Audit & IONOS Deployment Runbook

### User Story
As a platform operator on IONOS shared hosting, I want bounded disk/inode consumption, automated LRU cleanup via `bin/cron.php`, a full security audit of Sprints 1–5, and a concrete deployment/verification runbook.

### Scope & Deliverables
1. `php-src/src/Cache/CacheGarbageCollector.php`:
   - Deletes expired rows (`expires_at IS NOT NULL AND expires_at < :now`).
   - Enforces **both** `maxDiskBytes` (500 MB) and `maxDiskFiles` (10,000 inodes) by evicting oldest `last_accessed_at ASC` rows and unlinking their `.bin` files.
   - Sweeps orphaned `.bin` files in `storage/cache/private/` not referenced in SQLite, and stale `.lock` files older than 1 hour in `storage/cache/locks/`.
   - Exposes `run(): array` (returns metrics: `expired_deleted`, `lru_deleted`, `orphans_deleted`, `locks_deleted`, `freed_bytes`, `remaining_bytes`, `remaining_disk_files`) and `maybeRun(): ?array` (probabilistic fallback).
2. `php-src/bin/jobs/cache_gc.php` — allowlisted job compatible with existing `php php-src/bin/cron.php cache_gc`, `/api/cron.run`, and MCP `papihost_run_cron` (with exclusive lockfile preventing overlapping runs).
3. `php-src/tests/sprint6_test.php` — tests byte-cap eviction, inode-cap eviction, orphan `.bin` sweep, and stale lock cleanup.
4. **Security & IONOS Audit Report**:
   - Line-by-line review of Sprints 1–5 for Host spoofing, `.htaccess` bypass leaks, Zip Slip, Zip Bomb, SQLite locking on IONOS shared filesystems, session locking, and private XSS vectors—with exact patches if any defect is found.
5. `docs/php-cache/IONOS_DEPLOYMENT.md` — IONOS deployment checklist (permissions, PHP 8.1+ `.user.ini`, crontab line for `bin/cron.php cache_gc`, and `curl -I` smoke tests proving `.htaccess` HIT, `304`, `206 Range`, and `403` workspace isolation).

### Definition of Done
- All 6 sprint CLI test scripts pass (`sprint1_test.php` through `sprint6_test.php`).
- Zero critical/high security findings remain unpatched.
- `IONOS_DEPLOYMENT.md` provides copy-paste verification commands.

### Conversation 6 Prompt
```text
[Attach/paste docs/php-cache/ARCHITECTURE.md, updated docs/php-cache/PROJECT_STATE.md, and all Sprint 1–5 files]

We are executing Sprint 6 (Final Sprint) of the PapiHost PHP Cache subsystem: LRU Garbage Collection, Full Security & IONOS Audit, and Deployment Runbook.

Deliverables to write:
1. php-src/src/Cache/CacheGarbageCollector.php:
   - run(): array — deletes expired entries, evicts oldest last_accessed_at rows until total bytes <= maxDiskBytes AND disk file count <= maxDiskFiles, removes orphaned .bin files in storage/cache/private/ and stale .lock files (>3600s) in storage/cache/locks/, and returns JSON-friendly stats.
   - maybeRun(): ?array — probabilistic GC trigger using config probabilistic_gc_percent.
2. php-src/bin/jobs/cache_gc.php — executable job compatible with PapiHost's existing bin/cron.php (returns stats array or echoes JSON when invoked via CLI) with an exclusive GC lockfile to prevent overlapping runs.
3. php-src/tests/sprint6_test.php — verifies expired cleanup, maxDiskBytes eviction, maxDiskFiles inode eviction, orphan .bin cleanup, and stale lock removal.
4. Comprehensive Security & IONOS Compatibility Audit of all Sprint 1–5 code:
   - Audit Host header validation in both .htaccess and PHP.
   - Audit private workspace auth, session_write_close() ordering, and active-content attachment headers.
   - Audit Zip Slip, symlink, and streaming Zip Bomb enforcement.
   - Verify SQLite PRAGMA journal_mode=DELETE compatibility and busy_timeout handling on IONOS shared hosting.
   - Provide exact patches for any issues discovered.
5. docs/php-cache/IONOS_DEPLOYMENT.md — folder permissions, .user.ini tuning, IONOS crontab command (`php /path/to/php-src/bin/cron.php cache_gc`), and curl smoke tests verifying: (a) public MISS -> Apache HIT, (b) 304 Not Modified, (c) 206 Partial Content Range, (d) 403 unauthorized workspace access.

At the end of your response, provide:
- Final PROJECT_STATE.md (marked Production Ready)
- Optional Maintenance / Load-Testing Next Prompt and recommended Google AI Studio Mode.
```

### End-of-Sprint 6 Handoff
- **Next Mode**: **Review & Audit Mode** (for post-deploy tuning) or **Debug Mode** (if troubleshooting live IONOS headers/logs)
- **Next Prompt**: Paste `curl -i` outputs and `php-src/bin/cron.php cache_gc` stats from your live IONOS host to tune `blob_threshold_bytes`, `max_disk_bytes`, and TTLs based on real traffic.
