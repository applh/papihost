# Project State Tracker (`PapiHost` PHP Cache Subsystem)

> **Status**: **Production Ready** — All 6 Sprints Complete, Audited, and Verified for IONOS Shared Hosting.

## Current Status
- **Active Phase**: **Sprint 6 Complete — Production Ready**
- **Target Runtime**: PHP 8.1+ on IONOS Shared Hosting (Apache 2.4, `pdo_sqlite`, `zip`, `fileinfo`, OPcache; zero Composer dependencies)
- **Next Optional Mode**: **Maintenance / Load-Testing Mode** (Thinking: Medium, Temperature: `0.2`)

---

## Sprint 0 Baseline (Existing `php-src/` Codebase)

- **Autoloader & Constants** (`php-src/bootstrap.php`):
  - PSR-4 prefix `PapiHost\` -> `php-src/src/` (automatically resolves `PapiHost\Cache\*` -> `php-src/src/Cache/*.php`).
  - Constants: `PAPIHOST_ROOT`, `PAPIHOST_PUBLIC_DIR`, `PAPIHOST_CONFIG_DIR`, `PAPIHOST_STORAGE_DIR`, `PAPIHOST_SRC_DIR`, `PAPIHOST_BIN_DIR`.
  - Functions: `PapiHost\resolveConfigPath()`, `PapiHost\isConfigured()`, `PapiHost\loadConfig()`.
- **Public Entry Point** (`php-src/public/`):
  - `public/index.php` -> `(new PapiHost\FrontController())->handle()`.
  - `public/.htaccess`: denies dotfiles, blocks direct external `/cache/` requests, forwards `HTTP_AUTHORIZATION`, disables `mod_deflate` on `/workspace/`, performs multi-domain static cache bypass, and routes misses to `index.php`.
- **Routing** (`php-src/src/FrontController.php`):
  - Prioritizes `/mcp`, `/api`, `/api/<action>`, `/robots.txt`, `/sitemap.xml`, `/workspace/{member_id}/files/{entry_path}`, multi-domain `front_site` (`DomainRegistry` + `PublicPageCache`), and `LandingPage` fallback.
- **Workspaces** (`php-src/src/WorkspaceManager.php`):
  - Per-member directory: `storage/workspaces/<member_id>/` containing `db/<name>.sqlite` (`PRAGMA busy_timeout = 5000`, `PRAGMA journal_mode = DELETE`), `vfs/workspace.zip`, and `vfs/.vfs.lock`.
  - Automatic cache invalidation on `writeVfsFile()`, `deleteVfsPath()`, `importVfsZip()`, and `purgeWorkspace()` (wired via `Application::dispatchAction()`).
- **Auth & Config** (`php-src/config/config.example.php`, `php-src/src/Security.php`):
  - Supports HMAC REST API auth, scoped MCP Bearer tokens (`mcp.token` and `mcp.tokens` with `scope => 'member'`, `member_id`), and read-only session auth with immediate `session_write_close()`.
- **CLI Cron** (`php-src/bin/cron.php`):
  - Invokes allowlisted `cron_jobs` via `php php-src/bin/cron.php <job_id>` (including `cache_gc`) and remotely via `/api/cron.run` / MCP `papihost_run_cron`.

---

## Completed Sprints Log

- [x] **Sprint 1**: Core Foundations (`CacheConfig`, `CacheException*`, `SafePath`, `DomainRegistry`, `public/cache/public/.htaccess`, `tests/sprint1_test.php`)
- [x] **Sprint 2**: SQLite Hybrid Store (`CacheEntry`, `CacheStore` with `<= 64 KB` BLOB / `> 64 KB` disk + `flock()`, `tests/sprint2_test.php`)
- [x] **Sprint 3**: Secure Lazy ZIP Extractor (`ZipCacheExtractor` + `WorkspaceManager` invalidation hook, `tests/sprint3_test.php`)
- [x] **Sprint 4**: HTTP Responder (`WorkspaceAccessInterface`, `MemberWorkspaceAccess`, `HttpFileResponder` with `304` & `206 Range`, `tests/sprint4_test.php`)
- [x] **Sprint 5**: Multi-Domain Public Cache (`PublicPageCache`, `FrontController` Stage-1 integration, `public/.htaccess` bypass, `config.example.php`, `tests/sprint5_test.php`)
- [x] **Sprint 6**: LRU Garbage Collector (`CacheGarbageCollector`, `bin/jobs/cache_gc.php`, `tests/sprint6_test.php`, Security & IONOS Audit Patches, `docs/php-cache/IONOS_DEPLOYMENT.md`)

---

## Public API Signatures

### Sprint 1 — Files Created
- `php-src/src/Cache/CacheConfig.php`
- `php-src/src/Cache/CacheException.php`
- `php-src/src/Cache/CacheSecurityException.php`
- `php-src/src/Cache/CacheNotFoundException.php`
- `php-src/src/Cache/SafePath.php`
- `php-src/src/Cache/DomainRegistry.php`
- `php-src/public/cache/public/.htaccess`
- `php-src/tests/sprint1_test.php`

### Sprint 1 — Public Signatures (`namespace PapiHost\Cache`)
- `class CacheException extends \RuntimeException`
- `final class CacheSecurityException extends CacheException`
- `final class CacheNotFoundException extends CacheException`
- `final class CacheConfig`:
  - Readonly properties: `bool $enabled`, `string $storageDir`, `string $publicCacheDir`, `string $domainsCacheFile`, `string $workspacesDir`, `bool $publicBypassEnabled`, `string $sqliteJournalMode` (`'DELETE'`|`'WAL'`), `int $blobThresholdBytes` (`65536`), `int $maxDiskBytes` (`524288000`), `int $maxDiskFiles` (`10000`), `int $maxSingleEntryBytes` (`157286400`), `int $touchThrottleSec` (`300`), `int $probabilisticGcPercent` (`1`), `int $publicDefaultTtlSec` (`3600`), `string $privateCacheControl`, `array $domains`
  - `public function __construct(array $config = [])`
  - `public static function fromArray(array $config = []): self`
  - `public function sqlitePath(): string`
  - `public function locksDir(): string`
  - `public function privateDir(): string`
  - `public function domainsCachePath(): string`
  - `public function toArray(): array`
- `final class SafePath`:
  - `public static function sanitizeHost(string $rawHost): string`
  - `public static function normalizeZipEntry(string $rawPath): string`
  - `public static function normalizePublicUri(string $rawUri): string`
  - `public static function shardedRelativePath(string $cacheKey): string`
- `final class DomainRegistry`:
  - `public function __construct(CacheConfig $config, ?string $cacheFile = null)`
  - `public function resolveHost(string $rawHost): ?array`
  - `public function rebuild(array $domains): void`
  - `public function all(): array`
  - `public function cacheFilePath(): string`
  - `public function clearMemoryCache(): void`

### Sprint 2 — Files Created
- `php-src/src/Cache/CacheEntry.php`
- `php-src/src/Cache/CacheStore.php`
- `php-src/tests/sprint2_test.php`

### Sprint 2 — Public Signatures (`namespace PapiHost\Cache`)
- `final class CacheEntry`:
  - Constants: `TIER_PUBLIC = 'public'`, `TIER_PRIVATE_ZIP = 'private_zip'`, `STORAGE_BLOB = 'blob'`, `STORAGE_DISK = 'disk'`
  - Readonly properties: `string $cacheKey`, `string $tier`, `?string $domain`, `string $sourceId`, `string $sourceHash`, `string $entryPath`, `string $storageMode`, `?string $blobData`, `?string $diskPath`, `string $mimeType`, `string $etag`, `int $sizeBytes`, `int $createdAt`, `int $lastAccessedAt`, `?int $expiresAt`
  - `public function __construct(...)`
  - `public static function fromRow(array $row): self`
  - `public function isBlob(): bool`
  - `public function isDisk(): bool`
  - `public function isExpired(?int $now = null): bool`
  - `public function withLastAccessedAt(int $lastAccessedAt): self`
  - `public function toMetadataArray(): array`
- `final class CacheStore`:
  - `public function __construct(CacheConfig $config, ?callable $clock = null)`
  - `public function config(): CacheConfig`
  - `public function pdo(): \PDO`
  - `public function withLock(string $cacheKey, callable $callback): mixed`
  - `public function get(string $cacheKey): ?CacheEntry`
  - `public function putFromStream(string $cacheKey, array $meta, $stream, int $maxBytes): CacheEntry`
  - `public function delete(string $cacheKey): bool`
  - `public function invalidateBySource(string $sourceId, ?string $keepSourceHash = null): int`
  - `public function resolveAbsoluteDiskPath(CacheEntry $entry): string`

### Sprint 3 — Files Created / Modified
- `php-src/src/Cache/ZipCacheExtractor.php` *(created)*
- `php-src/src/WorkspaceManager.php` *(modified — optional `?CacheStore $cacheStore = null` invalidating `workspace:<member_id>` after `writeVfsFile`, `deleteVfsPath`, `importVfsZip`, and `purgeWorkspace`)*
- `php-src/tests/sprint3_test.php` *(created)*

### Sprint 3 — Public Signatures (`namespace PapiHost\Cache` & `PapiHost`)
- `final class PapiHost\Cache\ZipCacheExtractor`:
  - `public function __construct(CacheStore $store, ?CacheConfig $config = null, ?array $allowedRoots = null)`
  - `public function store(): CacheStore`
  - `public function config(): CacheConfig`
  - `public function fetchWorkspaceEntry(string $memberId, string $entryPath, ?string $domain = null): CacheEntry`
  - `public function fetchZipEntry(string $zipPath, string $sourceId, string $entryPath, ?string $domain = null): CacheEntry`
  - `public static function computeSourceHash(string $realZipPath): string`
  - `public static function buildCacheKey(string $sourceId, string $sourceHash, string $normalizedEntryPath): string`
  - `public static function detectMimeType(string $entryPath, ?string $sampleBytes = null, ?string $filePath = null): string`
- `final class PapiHost\WorkspaceManager`:
  - `public function __construct(Security $security, array $config, ?CacheStore $cacheStore = null)`

### Sprint 4 — Files Created
- `php-src/src/Cache/WorkspaceAccessInterface.php`
- `php-src/src/Cache/MemberWorkspaceAccess.php`
- `php-src/src/Cache/HttpFileResponder.php`
- `php-src/tests/sprint4_test.php`

### Sprint 4 — Public Signatures (`namespace PapiHost\Cache`)
- `interface WorkspaceAccessInterface`:
  - `public function authorize(string $memberId, string $entryPath): bool`
- `final class MemberWorkspaceAccess implements WorkspaceAccessInterface`:
  - `public function __construct(array $config, ?array $server = null, bool $allowSessionAuth = true, bool $autoStartSessionWhenCookiePresent = true, bool $allowEnvToken = true)`
  - `public function authorize(string $memberId, string $entryPath): bool`
  - `public function isTokenAuthorizedForMember(string $bearerToken, string $memberId): bool`
  - `public static function extractBearerToken(?array $server = null): string`
- `final class HttpFileResponder`:
  - Constant: `STREAM_CHUNK_BYTES = 65536`
  - `public function __construct(CacheStore $store, ?CacheConfig $config = null, ?callable $clock = null)`
  - `public static function matchesIfNoneMatch(?string $header, string $etag): bool`
  - `public static function matchesIfModifiedSince(?string $header, int $lastModifiedTimestamp): bool`
  - `public static function parseByteRange(?string $header, int $totalSize): ?array`
  - `public static function isActiveContentMime(string $mimeType): bool`
  - `public static function normalizeEtag(string $etag): string`
  - `public static function buildAttachmentDisposition(string $filename): string`
  - `public static function buildForbiddenHeaders(): array`
  - `public function prepareResponse(CacheEntry $entry, bool $isPrivate, ?string $downloadName = null, bool $allowInlineActiveContent = false, ?array $server = null): array`
  - `public function streamEntryBytes(CacheEntry $entry, int $start, int $end, $outputStream = null, bool $checkConnectionAborted = true): int`
  - `public function respond(CacheEntry $entry, bool $isPrivate, ?string $downloadName = null, bool $allowInlineActiveContent = false): never`
  - `public static function respondForbidden(string $message = '403 Forbidden'): never`

### Sprint 5 — Files Created / Modified
- `php-src/src/Cache/PublicPageCache.php` *(created)*
- `php-src/src/FrontController.php` *(modified — Stage-1 `/workspace/{member_id}/files/{entry_path}` delivery + multi-domain `DomainRegistry`/`PublicPageCache` front-site handler)*
- `php-src/public/.htaccess` *(modified — IONOS Apache 2.4 safe public cache bypass, `mod_deflate`, `mod_expires`, dotfile deny & `HTTP_AUTHORIZATION`)*
- `php-src/config/config.example.php` *(modified — added `'cache'`, `'domains'`, and `'cron_jobs' => ['cache_gc' => ...]`)*
- `php-src/tests/sprint5_test.php` *(created)*

### Sprint 5 — Public Signatures (`namespace PapiHost\Cache` & `PapiHost`)
- `final class PapiHost\Cache\PublicPageCache`:
  - `public function __construct(CacheConfig $config, ?string $publicCacheDir = null)`
  - `public function config(): CacheConfig`
  - `public function publicCacheDir(): string`
  - `public function resolveTargetPath(string $host, string $uri): string`
  - `public function put(string $host, string $uri, string $content): string`
  - `public function putFromFile(string $host, string $uri, string $sourceFilePath): string`
  - `public function getFilePath(string $host, string $uri): ?string`
  - `public function purgePath(string $host, string $uri): bool`
  - `public function purgeDomain(string $host): int`
- `final class PapiHost\FrontController`:
  - `public function __construct(?array $config = null, ?array $server = null, ?array $query = null, ?WorkspaceAccessInterface $workspaceAccess = null)`
  - `public function handle(): never`
  - `public static function resolveRequestPath(?array $server = null): string`
  - `public static function resolveRawUriPath(?array $server = null): string`
  - `public static function matchWorkspaceFileRoute(string $path): ?array`
  - `public static function matchRoute(string $path, array $query = []): array`
  - `public function resolveFrontSiteFile(array $domainConfig, string $rawUriPath): ?array`
  - `public function prepareWorkspaceFileResponse(string $memberId, string $entryPath, ?array $server = null): array`
  - `public function prepareFrontSiteResponse(string $rawUriPath, ?array $server = null): ?array`

### Sprint 6 — Files Created / Modified
- `php-src/src/Cache/CacheGarbageCollector.php` *(created — expired cleanup, dual-quota `maxDiskBytes` + `maxDiskFiles` LRU eviction, orphan `.bin`/`.tmp` sweep with empty shard pruning, non-blocking flock-probed stale `.lock` sweep, `maybeRun()` probabilistic trigger)*
- `php-src/bin/jobs/cache_gc.php` *(created — `bin/cron.php cache_gc` & direct CLI compatible GC job with exclusive `cache_gc.lock` overlap guard)*
- `php-src/tests/sprint6_test.php` *(created — GC, quota, orphan, lock, `maybeRun()`, cron job, and security/IONOS audit regression tests)*
- `docs/php-cache/IONOS_DEPLOYMENT.md` *(created — permissions, `.user.ini`, IONOS crontab, `curl` smoke tests, troubleshooting)*
- **Security & IONOS Audit Patches Applied**:
  - `php-src/public/.htaccess`: Blocked direct external `/cache/` requests via `%{THE_REQUEST}` (404) and disabled `mod_deflate` on `/workspace/` (`SetEnvIfNoCase Request_URI "^/workspace/" no-gzip`) for safe `206` Range streaming.
  - `php-src/public/cache/public/.htaccess`: Hardened script deny regex to case-insensitive `(?i)` with full forbidden extension list and emitted `X-PapiHost-Cache: HIT`.
  - `php-src/src/Cache/CacheStore.php`: Added `@touch($lockPath)` in `withLock()`, switched `invalidateBySource()` to `BEGIN IMMEDIATE`, and eliminated redundant schema/journal write locks on hot read connections.
  - `php-src/src/Cache/ZipCacheExtractor.php`: Used `getStreamIndex($index)` on PHP 8.2+ and added intermediate symlink segment rejection within allowed workspace roots.
  - `php-src/src/Cache/MemberWorkspaceAccess.php`: Added `'cache_limiter' => ''` to read-only `session_start()` to prevent stale `Pragma`/`Expires` header injection.
  - `php-src/src/Cache/HttpFileResponder.php`: Added `text/xsl` & `application/x-httpd-php` to active-content attachment MIME list, set `@apache_setenv('no-gzip', '1')` on `206`, and stripped `Pragma`/`Expires`.
  - `php-src/src/FrontController.php`: Added `X-PapiHost-Cache: MISS` on front-site renders and wired probabilistic `CacheGarbageCollector::maybeRun()` into workspace delivery.
  - `php-src/src/WorkspaceManager.php`: Replaced unbounded `getFromIndex()`/`getFromName()` with 64 KB bounded streaming (`readZipEntryStreamBounded()`), blocked non-regular POSIX file types in `importVfsZip()`, and added `PRAGMA busy_timeout = 5000` before `PRAGMA journal_mode = DELETE`.
  - `php-src/src/Application.php`: Injected `CacheStore` into `WorkspaceManager` inside `dispatchAction()` for proactive cache invalidation on `/api/*` and `/mcp` VFS writes.

### Sprint 6 — Public Signatures (`namespace PapiHost\Cache`)
- `final class PapiHost\Cache\CacheGarbageCollector`:
  - Constants: `GC_LOCK_NAME = 'cache_gc.lock'`, `DEFAULT_STALE_LOCK_AGE_SEC = 3600`
  - `public function __construct(CacheStore $store, ?CacheConfig $config = null, ?callable $clock = null, int $staleLockMaxAgeSec = self::DEFAULT_STALE_LOCK_AGE_SEC, ?callable $randomizer = null)`
  - `public function store(): CacheStore`
  - `public function config(): CacheConfig`
  - `public function gcLockPath(): string`
  - `public function run(bool $acquireLock = true): array`
  - `public function maybeRun(): ?array`

---

### Post-Deployment Observability & Load-Testing Toolkit (Files Created / Modified)
- `php-src/bin/jobs/cache_stats.php` *(created — strictly read-only CLI/API/cron observability job using SQLite `PRAGMA query_only = ON`; reports BLOB vs disk counts/bytes/shares, dual-quota byte & inode utilization %, oldest/newest `last_accessed_at`, orphan/lock estimates, and per-domain public static file counts)*
- `php-src/tests/load_benchmark.php` *(created — standalone IONOS-profile CLI load benchmark with `proc_open` parallel workers testing concurrent ZIP extraction stampede/warm hits, SQLite `DELETE` `busy_timeout` contention for `touch_throttle_sec=0` vs `300`, 206 Range streaming MB/s & peak RAM under 256 MB cap, and dual-quota 10,000-inode GC latency with `p50/p95/p99` timings)*
- `php-src/bin/verify_ttfb.sh` *(created — zero-dependency Bash/curl/awk script measuring Cold MISS vs Warm Apache HIT TTFB delta & speedup across configured domains, verifying `/cache/` 404 guard, and analyzing Apache access logs for HIT/MISS `%D` latency)*
- `php-src/tests/observability_test.php` *(created — CLI verification suite covering read-only `cache_stats.php`, `Application::dispatchAction('cache.stats')`, `config.example.php` wiring, and `load_benchmark.php --scale=quick --json`)*
- `php-src/src/Application.php` *(modified — added read-only `'cache.stats'` API action skipping eager `CacheStore` creation)*
- `php-src/config/config.example.php` *(modified — registered `'cache_stats'` in `'cron_jobs'`)*
- `docs/php-cache/IONOS_DEPLOYMENT.md` *(modified — added Section 9 post-deployment observability, benchmarking, and TTFB verification runbook & corrected `index.sqlite` path)*

