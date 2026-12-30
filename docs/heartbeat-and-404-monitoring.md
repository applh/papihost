# Heartbeat Scheduling & 404 Monitoring Guide (`applh.com`)

This guide explains how PapiHost wakes background tasks on PHP shared hosting using a hardened public heartbeat route (`GET /_heartbeat`), measures GitHub Actions cron periodicity, and monitors 404 responses for both **SEO broken-link recovery** and **attack probe detection** without risking SQLite lock contention or disk exhaustion.

---

## 1. Public Heartbeat (`GET /_heartbeat`) & Free GitHub Actions

Shared PHP hosts only execute code when an external HTTP request arrives. Rather than piggybacking on `/mcp` or arbitrary 404 requests (which blurs authentication/audit logs and risks flood amplification), PapiHost exposes a dedicated, zero-secret wake-up route:

- **URL**: `GET https://applh.com/_heartbeat`
- **Public Response**: Always constant-shape `200 OK` with `{"ok":true}`, `Cache-Control: no-store`, and `X-Robots-Tag: noindex, nofollow`. Internal counters, task outcomes, and errors are **never** leaked publicly.
- **DoS & Concurrency Hardening** (`php-src/src/HeartbeatManager.php`):
  1. **Cooldown stamp**: Checks the `mtime` of `storage/data/heartbeat.stamp` (`heartbeat.cooldown_sec`, default `60` seconds). Floods return in <1 ms with zero SQLite opens.
  2. **Non-blocking mutex**: Acquires `LOCK_EX | LOCK_NB` on `storage/data/heartbeat.lock` so concurrent pings never overlap.
  3. **Atomic schedule lease claims**: `ScheduleManager::tickDueSchedules()` claims each due row via an atomic SQLite `UPDATE` before firing outbound webhooks so overlapping triggers cannot double-fire.
  4. **Bounded work**: Runs up to `schedules_limit` (default `10`) due workspace schedules, plugin cron hooks, cache GC, and 404 spool compaction.

### Hourly GitHub Actions Budget (Private Repository)

GitHub Free provides **2,000 Linux runner minutes/month** for private repositories. Running `.github/workflows/applh-heartbeat.yml` once per hour (`17 * * * *`, using a non-`:00` minute to reduce top-of-hour GitHub queue jitter) costs ~1 billed minute per run (~720–744 minutes/month, ~37% of the free tier).

- Always avoid high-frequency schedules (e.g., `*/5 * * * *` = ~8,640 min/month, exceeding the free tier).
- GitHub Actions automatically pauses scheduled workflows after 60 days of repository inactivity; trigger `workflow_dispatch` or push a commit periodically to keep it active.

### Inspecting Timestamps, Periodicity & Success Rate

- **Console UI**: Open **Database & Logs → Heartbeat & Cron** (`/console/heartbeat` or `/console/cron`) to view Success Rate, Median/Avg/Min/Max observed periodicity, interval drift chart against your target cadence, cooldown state, and recent run logs.
- **MCP Tool**: Call `papihost_heartbeat_stats` (`{"limit": 50}`).
- **GitHub CLI**:
  ```bash
  gh run list --workflow=applh-heartbeat.yml --limit 50 \
    --json createdAt,startedAt,updatedAt,conclusion,event
  ```

---

## 2. 404 Monitor: SEO Broken Links vs. Attack Probes

Monitoring 404s serves two distinct operational goals that must be kept cleanly separated:

| Signal | Category | Examples | Recommended Action |
| --- | --- | --- | --- |
| **SEO Broken Links** | `seo` | Clean URLs hit with a `Referer` header, by search crawlers (`Googlebot`, `Bingbot`, etc.), or by multiple unique sources | Add a `301` redirect, fix the internal linking page shown in **Top Broken-Link Referers**, or return `410 Gone` for intentionally removed pages |
| **Attack / Scanner Probes** | `probe` | `/.env`, `/.git`, `/wp-login.php`, `/phpmyadmin`, `*.php`/`*.sql`/`*.bak`, path traversal (`..`, `%2e`), probes under `/mcp/*` or `/api/*` | Block noisy scanners at the edge (Cloudflare Free WAF rules / rate limiting) or `.htaccess`; investigate `burst_alerts` |
| **Routine Browser Noise** | `noise` | `/favicon.ico`, `/apple-touch-icon*.png`, `/.well-known/*`, `/ads.txt` | Ignore or serve static files |
| **One-off Typos** | `unknown` | Single random path with no referer and non-crawler UA | Wait for recurrence before acting (automatically promoted to `seo` once hit by ≥2 unique sources) |

### Why Spool + Heartbeat Compaction (Never Live SQLite Writes on 404)

A scanner hitting 500 random 404 URLs/minute on shared hosting can cause SQLite `database is locked` errors or fill disk quotas if every 404 writes directly to a database. PapiHost avoids both failure modes:

1. **Fast Path (`NotFoundMonitor::record404`)**: On any 404 exit in `FrontController`, appends one small sanitized JSON line (`<1 ms`, `FILE_APPEND | LOCK_EX`) to `storage/data/notfound_spool.ndjson`. Once the spool reaches `spool_max_bytes` (default **1 MB**), new 404s are silently dropped until compaction drains the file.
2. **Compaction Path (`NotFoundMonitor::compactSpool`)**: Runs automatically inside every `/_heartbeat` (and on demand via `papihost_notfound_compact` or **Compact Spool Now**). Atomically drains the spool, aggregates counters into `storage/data/notfound_stats.json`, enforces `max_paths` (default **500**, prioritizing `seo` > `probe` > `unknown` > `noise`), prunes entries older than `retention_days` (default **30 days**), and computes 24-hour `burst_alerts`.
3. **Privacy & Hygiene by Default**:
   - Strips query strings (`?token=...`, `?utm_source=...`) from both request paths and `Referer` headers.
   - Never captures `Authorization`, `Cookie`, or POST bodies.
   - Hashes `REMOTE_ADDR` with a **daily server-salted truncated HMAC-SHA256** (12 hex chars) so unique-source counts and 24-hour scanner bursts work without storing raw personal IP addresses.

### Complementary External Tools (Recommended)

- **Cloudflare Free WAF**: Block obvious exploit patterns (`/wp-login.php`, `/.env`, `/.git`, `xmlrpc.php`) at the CDN edge before they consume PHP workers on `applh.com`.
- **Google Search Console**: Cross-check Google's *Pages → Not found (404)* report with PapiHost's `seo` category and `top_referers` list to catch both Googlebot crawl errors and live visitor broken links.

---

## 3. Configuration (`php-src/config/config.php`)

```php
'heartbeat' => [
    'enabled' => true,
    'cooldown_sec' => 60,
    'schedules_limit' => 10,
    'run_schedules' => true,
    'run_plugin_cron' => true,
    'run_cache_gc' => true,
    'run_notfound_compact' => true,
    'max_history' => 200,
],

'notfound_monitor' => [
    'enabled' => true,
    'spool_max_bytes' => 1048576, // 1 MB hard cap
    'max_paths' => 500,           // Bounded unique paths
    'retention_days' => 30,       // Rolling retention window
    'burst_threshold' => 10,      // >= 10 probe hits / 24h from one daily IP hash
],
```

---

## 4. Console UI, MCP Tools & CLI Verification

- **Console Dashboards**:
  - **Heartbeat & Cron**: `/console/database?tab=heartbeat` (aliases: `/console/heartbeat`, `/console/cron`)
  - **404 Monitor**: `/console/database?tab=notfound` (aliases: `/console/404`, `/console/notfound`)
- **MCP Tools** (Admin scope):
  - `papihost_heartbeat_stats` — Read-only heartbeat execution history, periodicity stats, and cooldown state.
  - `papihost_notfound_stats` — Read-only 404 monitor stats (supports `category`, `host`, `limit`).
  - `papihost_notfound_compact` — Mutating action to drain and compact the 404 spool immediately.
- **PHP 8.1+ CLI Test Suites** (run on your PHP host):
  ```bash
  php php-src/tests/heartbeat_test.php
  php php-src/tests/notfound_monitor_test.php
  ```
