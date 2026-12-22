# IONOS Shared Hosting Deployment Runbook (`PapiHost` PHP Cache Subsystem)

This runbook covers deploying, tuning, scheduling, and verifying the zero-dependency PHP 8.1+ hybrid cache subsystem on **IONOS Shared Hosting** (Apache 2.4, CGI/FastCGI PHP, `pdo_sqlite`, `zip`, `fileinfo`, OPcache).

---

## 1. Directory Layout & Webspace Document Root

Point your IONOS domain(s) in the IONOS Control Panel (**Domains & SSL -> Use Domain -> Connect to Webspace**) directly to:

```text
/kunden/homepages/<id>/<account>/htdocs/php-src/public
```

Never point the document root to `php-src/`. All configuration, SQLite indexes, locks, private sharded cache blobs, and member ZIP workspaces remain strictly outside the web root:

```text
php-src/
├── bin/
│   ├── cron.php                   # CLI cron entrypoint (private)
│   ├── verify_ttfb.sh             # Cold MISS vs Apache HIT TTFB & log analyzer
│   └── jobs/
│       ├── cache_gc.php           # Exclusive-locked LRU GC job (private)
│       └── cache_stats.php        # Read-only cache observability CLI/API job (private)
├── config/
│   ├── config.php                 # Live secrets & domain registry (private, 0640)
│   └── domains.cache.php          # Auto-compiled OPcache host map (private, 0640)
├── public/                        # <-- IONOS Apache Document Root
│   ├── .htaccess                  # Multi-domain cache bypass + dotfile deny + Range no-gzip
│   ├── index.php                  # FrontController entry point
│   ├── .user.ini                  # IONOS PHP CGI/FastCGI runtime tuning
│   └── cache/
│       └── public/
│           ├── .htaccess          # Zero-execution script guard + X-PapiHost-Cache: HIT
│           └── {host}/...         # Auto-populated public static cache files
├── src/                           # PSR-4 application & PapiHost\Cache classes (private)
└── storage/                       # Private storage (deny-all .htaccess fallback)
    ├── .htaccess
    ├── cache/
    │   ├── index.sqlite           # Hybrid metadata + <= 64 KB BLOB store (DELETE journal)
    │   ├── locks/                 # Per-key flock() + cache_gc.lock
    │   └── private/               # Sharded > 64 KB .bin payloads (00/..ff/)
    └── workspaces/
        └── <member_id>/
            ├── db/main.sqlite
            └── vfs/workspace.zip
```

---

## 2. Folder & File Permissions (SSH)

Run these commands once after uploading `php-src/` to IONOS via SSH/SFTP:

```bash
cd /path/to/php-src

# Create required runtime directories
mkdir -p storage/cache/locks storage/cache/private storage/data storage/workspaces public/cache/public

# Private directories (owner rwx, group rx, world none)
chmod 750 bin bin/jobs config src storage storage/cache storage/cache/locks storage/cache/private storage/data storage/workspaces

# Private config & SQLite files (if already created)
chmod 640 config/config.php 2>/dev/null || true
chmod 640 config/domains.cache.php 2>/dev/null || true
chmod 640 storage/cache/index.sqlite 2>/dev/null || true

# Executable CLI cron & observability scripts
chmod 750 bin/cron.php bin/verify_ttfb.sh bin/jobs/cache_gc.php bin/jobs/cache_stats.php

# Public web root & static bypass cache (Apache must traverse & read)
chmod 755 public public/cache public/cache/public
chmod 644 public/.htaccess public/index.php public/.user.ini public/cache/public/.htaccess
```

| Path | Mode | Rationale |
|---|---|---|
| `config/`, `storage/`, `storage/cache/*`, `storage/workspaces/` | `0750` | Prevents world traversal; PHP CGI runs under your IONOS account UID |
| `config/config.php`, `storage/cache/index.sqlite`, `storage/cache/private/*/*.bin` | `0640` | Protects bearer tokens, HMAC secrets, and private workspace payloads |
| `public/`, `public/cache/`, `public/cache/public/` | `0755` | Required for Apache 2.4 `%{DOCUMENT_ROOT}` static bypass checks |
| `public/.htaccess`, `public/cache/public/.htaccess`, cached static files | `0644` | World-readable by Apache static file handler; never executable |

---

## 3. IONOS `.user.ini` Tuning (`php-src/public/.user.ini`)

IONOS shared hosting runs PHP via CGI/FastCGI and forbids `php_flag` / `php_value` in `.htaccess` (which causes HTTP 500 errors). Place runtime tuning in `php-src/public/.user.ini`:

```ini
; PapiHost IONOS PHP 8.1+ Runtime Tuning (CGI/FastCGI)
; Note: IONOS caches .user.ini for ~300 seconds (user_ini.cache_ttl).

; Error handling — never leak stack traces or paths in production
display_errors = Off
display_startup_errors = Off
log_errors = On
expose_php = Off

; Memory & execution limits (streaming extractor & responder use 64 KB chunks)
memory_limit = 256M
max_execution_time = 60
upload_max_filesize = 64M
post_max_size = 64M

; CRITICAL for HTTP 206 Partial Content Range requests:
; Prevents PHP zlib compression from corrupting Content-Length and Content-Range bytes.
zlib.output_compression = Off

; Session hardening (used only when member session cookies are present)
session.use_strict_mode = 1
session.use_only_cookies = 1
session.cookie_httponly = 1
session.cookie_secure = 1
session.cookie_samesite = Lax

; OPcache tuning for DomainRegistry compiled map (config/domains.cache.php)
opcache.enable = 1
opcache.memory_consumption = 128
opcache.interned_strings_buffer = 16
opcache.max_accelerated_files = 4000
opcache.revalidate_freq = 2
opcache.validate_timestamps = 1
```

> **Verify PHP extensions on IONOS**: Confirm `pdo_sqlite`, `zip`, `fileinfo`, and `Zend OPcache` are active via `php -m` (or your IONOS PHP CLI binary, e.g. `/usr/bin/php8.2-cli -m`).

---

## 4. Production `config/config.php` Cache Settings

Copy `php-src/config/config.example.php` to `php-src/config/config.php` and verify these IONOS-safe defaults:

```php
'cache' => [
    'enabled' => true,
    'storage_dir' => PAPIHOST_STORAGE_DIR . '/cache',
    'public_cache_dir' => PAPIHOST_PUBLIC_DIR . '/cache/public',
    'domains_cache_file' => PAPIHOST_CONFIG_DIR . '/domains.cache.php',
    'workspaces_dir' => PAPIHOST_STORAGE_DIR . '/workspaces',
    'public_bypass_enabled' => true,

    // MUST remain 'DELETE' on IONOS network-attached storage (avoid WAL -shm mmap corruption)
    'sqlite_journal_mode' => 'DELETE',

    // <= 64 KB stored inside SQLite BLOB (0 disk inodes); > 64 KB sharded in storage/cache/private/
    'blob_threshold_bytes' => 65536,

    // Dual-quota GC budgets tailored for IONOS shared hosting inode limits
    'max_disk_bytes' => 524288000,      // 500 MB
    'max_disk_files' => 10000,          // Hard cap on disk .bin inodes
    'max_single_entry_bytes' => 157286400, // 150 MB streaming Zip Bomb ceiling

    // Reduces SQLite writes on hot reads (updates last_accessed_at at most once per 5 min)
    'touch_throttle_sec' => 300,

    // 1% probabilistic GC fallback if cron is delayed; set to 0 if strictly cron-driven
    'probabilistic_gc_percent' => 1,
    'public_default_ttl_sec' => 3600,
    'private_cache_control' => 'private, no-cache, must-revalidate',
],
'cron_jobs' => [
    'cache_gc' => PAPIHOST_BIN_DIR . '/jobs/cache_gc.php',
    'cache_stats' => PAPIHOST_BIN_DIR . '/jobs/cache_stats.php',
],
```

---

## 5. IONOS Crontab Setup (`cache_gc`)

### Standard Crontab Command

Add an hourly garbage collection job in your IONOS SSH crontab (`crontab -e`):

```cron
0 * * * * php /path/to/php-src/bin/cron.php cache_gc >> /path/to/php-src/storage/data/cache_gc.log 2>&1
```

### IONOS Versioned PHP CLI Binary Note

On many IONOS shared hosting plans, bare `/usr/bin/php` defaults to an older PHP CLI or CGI binary while PHP 8.2+ CLI lives at `/usr/bin/php8.2-cli` or `/usr/bin/php8.3-cli`. Check `which php8.2-cli php8.3-cli php` over SSH and prefer the explicit CLI binary:

```cron
0 * * * * /usr/bin/php8.2-cli /kunden/homepages/12/d123456789/htdocs/php-src/bin/cron.php cache_gc >> /kunden/homepages/12/d123456789/htdocs/php-src/storage/data/cache_gc.log 2>&1
```

### Manual / Direct CLI Execution

You can run the GC job directly at any time without overlap risk (protected by exclusive `LOCK_EX | LOCK_NB` on `storage/cache/locks/cache_gc.lock`):

```bash
# Via PapiHost cron runner (recommended — matches crontab & /api/cron.run)
php /path/to/php-src/bin/cron.php cache_gc

# Or directly (outputs formatted JSON stats)
php /path/to/php-src/bin/jobs/cache_gc.php
```

Example JSON output:

```json
{
    "ok": true,
    "job": "cache_gc",
    "skipped": false,
    "reason": null,
    "ran_at": 1735000000,
    "duration_ms": 14,
    "expired_deleted": 12,
    "lru_deleted": 0,
    "orphans_deleted": 1,
    "locks_deleted": 3,
    "freed_bytes": 1843200,
    "remaining_entries": 148,
    "remaining_blob_entries": 112,
    "remaining_disk_files": 36,
    "remaining_bytes": 14680064,
    "max_disk_bytes": 524288000,
    "max_disk_files": 10000
}
```

---

## 6. Pre-Launch CLI Verification Suite (SSH)

Before running live HTTP smoke tests, validate syntax and run all 6 sprint suites on the target PHP 8.1+ host:

```bash
cd /path/to/php-src

# Syntax check all cache & core PHP files
find src bin tests -name '*.php' -print0 | xargs -0 -n1 php -l

# Run all 6 verification suites
for t in tests/sprint1_test.php tests/sprint2_test.php tests/sprint3_test.php tests/sprint4_test.php tests/sprint5_test.php tests/sprint6_test.php; do
  echo "=== Running $t ==="
  php "$t" || exit 1
done
```

---

## 7. Production `curl` Smoke Tests

Set environment variables for your live domain, member ID, file path inside `workspace.zip`, and member Bearer token:

```bash
export SITE_URL="https://example.com"
export MEMBER_ID="ada-dev"
export ENTRY_PATH="assets/sample.bin"   # > 2 KB file inside workspace.zip for Range test
export HTML_ENTRY="pages/report.html"   # HTML/SVG inside workspace.zip for attachment test
export MEMBER_TOKEN="ph_mcp_your_member_token"
export OTHER_MEMBER_TOKEN="ph_mcp_other_member_token"
```

### (a) Public MISS -> Apache Zero-PHP HIT (and Direct `/cache/` Block)

```bash
# 1. Cold request (after purging public/cache/public/example.com/index.html)
# Expected: HTTP/2 200, X-PapiHost-Cache: MISS, ETag: "...", Cache-Control: public, max-age=...
curl -sS -D - -o /dev/null "$SITE_URL/"

# 2. Warm request (served directly by Apache 2.4 without launching PHP)
# Expected: HTTP/2 200, X-PapiHost-Cache: HIT, X-Content-Type-Options: nosniff
curl -sS -D - -o /dev/null "$SITE_URL/"

# 3. Verify direct external access to /cache/public/{host}/... is blocked
# Expected: HTTP/2 404 (prevents cross-domain cache peeking & cookie bypass)
curl -sS -o /dev/null -w "Direct /cache/ status: %{http_code}\n" \
  "$SITE_URL/cache/public/example.com/index.html"
```

### (b) `304 Not Modified` Conditional Revalidation (`If-None-Match` & `If-Modified-Since`)

```bash
# Capture ETag and Last-Modified from an authorized private workspace request
HEADERS=$(curl -sS -D - -o /dev/null \
  -H "Authorization: Bearer $MEMBER_TOKEN" \
  "$SITE_URL/workspace/$MEMBER_ID/files/$ENTRY_PATH")

ETAG=$(printf '%s\n' "$HEADERS" | awk -F': ' 'tolower($1)=="etag" {gsub(/\r/,"",$2); print $2}')
LAST_MOD=$(printf '%s\n' "$HEADERS" | awk -F': ' 'tolower($1)=="last-modified" {gsub(/\r/,"",$2); print $2}')

# 1. Revalidate via If-None-Match -> Expected: HTTP 304, empty body
curl -sS -D - -o /dev/null \
  -H "Authorization: Bearer $MEMBER_TOKEN" \
  -H "If-None-Match: $ETAG" \
  "$SITE_URL/workspace/$MEMBER_ID/files/$ENTRY_PATH"

# 2. Revalidate via If-Modified-Since -> Expected: HTTP 304, empty body
curl -sS -D - -o /dev/null \
  -H "Authorization: Bearer $MEMBER_TOKEN" \
  -H "If-Modified-Since: $LAST_MOD" \
  "$SITE_URL/workspace/$MEMBER_ID/files/$ENTRY_PATH"
```

### (c) `206 Partial Content` Byte-Range Streaming (and `416` Out-of-Bounds)

```bash
# 1. Request first 1024 bytes -> Expected: HTTP 206, Content-Range: bytes 0-1023/<total>,
#    Content-Length: 1024, Accept-Ranges: bytes, NO Content-Encoding: gzip
curl -sS -D - -o /dev/null \
  -H "Authorization: Bearer $MEMBER_TOKEN" \
  -H "Range: bytes=0-1023" \
  "$SITE_URL/workspace/$MEMBER_ID/files/$ENTRY_PATH"

# 2. Request unsatisfiable range -> Expected: HTTP 416, Content-Range: bytes */<total>
curl -sS -D - -o /dev/null \
  -H "Authorization: Bearer $MEMBER_TOKEN" \
  -H "Range: bytes=999999999-" \
  "$SITE_URL/workspace/$MEMBER_ID/files/$ENTRY_PATH"
```

### (d) `403 Forbidden` Unauthorized Workspace Access & Private Active-Content Isolation

```bash
# 1. Unauthenticated request -> Expected: HTTP 403, Cache-Control: no-store, no-cache, must-revalidate, max-age=0
curl -sS -D - -o /dev/null \
  "$SITE_URL/workspace/$MEMBER_ID/files/$HTML_ENTRY"

# 2. Cross-member token -> Expected: HTTP 403, Cache-Control: no-store...
curl -sS -D - -o /dev/null \
  -H "Authorization: Bearer $OTHER_MEMBER_TOKEN" \
  "$SITE_URL/workspace/$MEMBER_ID/files/$HTML_ENTRY"

# 3. Authorized member requesting private HTML/SVG -> Expected: HTTP 200,
#    Cache-Control: private, no-cache, must-revalidate, Vary: Cookie, Authorization,
#    Content-Disposition: attachment; filename="report.html", X-Content-Type-Options: nosniff
curl -sS -D - -o /dev/null \
  -H "Authorization: Bearer $MEMBER_TOKEN" \
  "$SITE_URL/workspace/$MEMBER_ID/files/$HTML_ENTRY"
```

---

## 8. IONOS Troubleshooting Checklist

| Symptom | Cause | Fix |
|---|---|---|
| Public pages always return `X-PapiHost-Cache: MISS` | Domain `cache_public` is `false`, request has a query string, auth cookie is set, or IONOS `%{DOCUMENT_ROOT}` resolves differently from `public_cache_dir` | Confirm `config['cache']['public_cache_dir']` equals `php-src/public/cache/public` and inspect `ls -la public/cache/public/<host>/` |
| `Authorization: Bearer ...` returns `403` on IONOS CGI | Apache strips `Authorization` header unless forwarded | Verify `RewriteRule .* - [E=HTTP_AUTHORIZATION:%{HTTP:Authorization}]` is intact in `public/.htaccess` |
| HTTP 500 immediately after upload | `php_flag`/`php_value` added to `.htaccess`, or invalid Apache 2.4 directive | Remove any `php_*` lines from `.htaccess` and place PHP directives in `public/.user.ini` only |
| `206 Partial Content` body length mismatch | `mod_deflate` or `zlib.output_compression` compressed a byte range | Confirm `zlib.output_compression = Off` in `public/.user.ini` and `SetEnvIfNoCase Request_URI "^/workspace/" no-gzip` in `public/.htaccess` |
| `SQLITE_BUSY` under burst traffic | `sqlite_journal_mode` changed to `WAL` on network storage, or lock dir not writable | Keep `'sqlite_journal_mode' => 'DELETE'` and verify `storage/cache/locks` is `0750` and writable |
| Changes to `config['domains']` not reflected immediately | `config/domains.cache.php` needs rebuild | Delete `config/domains.cache.php` (auto-rebuilt on next request) or call `DomainRegistry::rebuild($config['domains'])` |

---

## 9. Post-Deployment Observability, Load Benchmarking & TTFB Verification

### (a) Read-Only Cache Stats (`php-src/bin/jobs/cache_stats.php`)

Inspect cache hit-tier breakdown (SQLite BLOB vs sharded disk count/bytes), dual-quota inode utilization %, oldest/newest `last_accessed_at`, orphan/stale lock estimates, and per-domain public static file counts without ever writing to SQLite or acquiring write locks (`PRAGMA query_only = ON`):

```bash
# JSON report (default — pipe to monitoring or jq)
php /path/to/php-src/bin/jobs/cache_stats.php

# Human-readable terminal summary
php /path/to/php-src/bin/jobs/cache_stats.php --summary

# Via PapiHost cron runner or signed REST API (/api/cache.stats works even in read_only=true mode)
php /path/to/php-src/bin/cron.php cache_stats
```

### (b) Standalone IONOS Load & Contention Benchmark (`php-src/tests/load_benchmark.php`)

Exercises concurrent workspace ZIP extractions (`flock()` stampede coalescing + warm hits), SQLite `DELETE`-mode `busy_timeout` contention (`touch_throttle_sec = 0` vs `300`), HTTP `206` Range streaming throughput, and dual-quota GC latency under IONOS-realistic limits (256 MB RAM ceiling, 10,000 disk inodes) in an isolated temp workspace:

```bash
# Standard benchmark (8 workers, 16 MB Range asset, 1,250 disk inodes)
php /path/to/php-src/tests/load_benchmark.php

# Full IONOS-scale stress profile (12 workers, 32 MB Range asset, 10,250 disk inodes vs 10,000 cap)
php /path/to/php-src/tests/load_benchmark.php --scale=ionos

# Quick smoke check in JSON format
php /path/to/php-src/tests/load_benchmark.php --scale=quick --json

# Verify observability & benchmark test suite
php /path/to/php-src/tests/observability_test.php
```

### (c) Cold MISS vs Apache Zero-PHP HIT TTFB Verification (`php-src/bin/verify_ttfb.sh`)

Measures TTFB (`time_starttransfer`) delta between a cold PHP `MISS` and repeated Apache 2.4 `HIT` responses across all configured domains, and verifies direct external `/cache/public/` probes return `HTTP 404`:

```bash
# Auto-discover domains from config/domains.cache.php and purge local cache before Cold MISS (over IONOS SSH)
bash /path/to/php-src/bin/verify_ttfb.sh --purge-local --runs=10

# Measure specific live domains remotely (with JSON output)
bash /path/to/php-src/bin/verify_ttfb.sh --domains="example.com,blog.example.com" --runs=10 --json

# Analyze Apache 2.4 access logs containing %{X-PapiHost-Cache}o and %D microseconds
bash /path/to/php-src/bin/verify_ttfb.sh --apache-log=/path/to/access.log
```

