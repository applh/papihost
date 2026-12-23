# IONOS Shared Hosting Multi-Domain Deployment Runbook

Step-by-step operations guide for serving multiple independent domains (`single_html`, `proxy`, and Phase 2 `zip_site`) from a single `php-src/public/` DocumentRoot on **IONOS shared hosting**.

---

## 1. Point Multiple Domains to the Same DocumentRoot in IONOS

1. Log in to the **IONOS Control Panel** → **Domains & SSL**.
2. For each domain (and its `www` subdomain, e.g., `launch.example.com` and `www.launch.example.com`):
   - Open **Use Domain** → **Connect to Webspace**.
   - Select the **exact same folder** as your primary PapiHost installation: `/papihost/public` (the directory containing only `index.php`, `.htaccess`, and `cache/`).
3. Wait 1–5 minutes for IONOS Apache vhost generation to propagate.

## 2. Activate Per-Domain SSL Certificates

1. In **IONOS Domains & SSL**, select each newly connected domain.
2. Activate an **IONOS SSL Starter / Wildcard / Let's Encrypt** certificate for both the apex domain and `www` alias.
3. Verify HTTPS terminates cleanly before testing PapiHost routing:
   ```bash
   curl -I https://launch.example.com/
   ```

## 3. Configure Management-Plane Isolation & ZIP Limits (`config/config.php`)

Before onboarding customer, proxied, or ZIP-hosted domains, explicitly list your administration hostname(s) and confirm `domains_manager` limits in `php-src/config/config.php`:

```php
'management_hosts' => [
    'admin.applh.com',
    'applh.com',
],

'domains_manager' => [
    'storage_dir' => $baseDir . '/storage/domains',
    'sqlite_path' => $baseDir . '/storage/data/domains.sqlite',
    'max_html_bytes' => 2 * 1024 * 1024,               // 2 MB Single-HTML cap
    'max_zip_bytes' => 50 * 1024 * 1024,               // 50 MB compressed ZIP upload cap
    'max_zip_uncompressed_bytes' => 150 * 1024 * 1024, // 150 MB uncompressed ceiling
    'max_zip_single_file_bytes' => 20 * 1024 * 1024,   // 20 MB single asset ceiling
    'max_zip_files' => 5000,                           // Max entries per ZIP archive
    'staged_zip_ttl_sec' => 3600,                      // Prune stale _staging/ uploads after 1 hour
    'allowed_zip_hosts' => [],                         // Empty = any public HTTPS URL (SSRF-guarded); or restrict e.g. ['github.com', 'codeload.github.com']
],
```

> **Safety Tip**: Test `/api/health` and `/mcp` on your management host **immediately** after saving `config.php`. If `management_hosts` is left empty `[]`, PapiHost preserves backward-compatible access on all hosts until you populate it.

## 4. Verify PHP Extensions & Directory Permissions on IONOS

Verify PHP `8.1+` has `pdo_sqlite`, `zip` (`ZipArchive`), `curl`, `openssl`, and `fileinfo` enabled (all standard on IONOS PHP 8.1/8.2/8.3):

```bash
php -m | grep -iE 'pdo_sqlite|zip|curl|fileinfo|openssl'
```

Ensure PHP workers can write to private domain storage (including `_staging/`), SQLite data, OPcache config, and public cache:

```bash
mkdir -p /kunden/homepages/.../papihost/storage/domains/_staging
chmod 750 /kunden/homepages/.../papihost/storage/data
chmod 750 /kunden/homepages/.../papihost/storage/domains
chmod 750 /kunden/homepages/.../papihost/storage/domains/_staging
chmod 750 /kunden/homepages/.../papihost/config
chmod 755 /kunden/homepages/.../papihost/public/cache/public
```

> **IONOS Inode & Upload Advantage (`zip_site`)**: Each ZIP-hosted site consumes only **1 inode** in `storage/domains/<host>/site.zip` (plus on-demand hot files in `public/cache/public/<host>/`), avoiding IONOS's 262k webspace file limit. Chunked staging (`1.5 MB` raw / `~2 MB` base64 per chunk via `domains.zip.stage`) also avoids IONOS `post_max_size` / `upload_max_filesize` caps and PHP 30 s execution timeouts.

## 5. Run Local / Server PHP CLI Verification

```bash
php -l php-src/src/Domains/*.php php-src/src/FrontController.php php-src/src/Application.php php-src/src/McpServer.php php-src/src/SeoControl.php php-src/src/Cache/PublicPageCache.php php-src/src/Cache/DomainRegistry.php
php php-src/tests/multi_domain_test.php
```

## 6. Production Smoke Tests (`curl`)

### Phase 1 Checks (`single_html` & `proxy`)
```bash
# 1. Single-HTML cold MISS followed by warm 0 ms Apache HIT
curl -i https://launch.example.com/
curl -i https://launch.example.com/

# 2. Canonical alias 301 redirect
curl -I https://www.launch.example.com/

# 3. Management-plane isolation check (must NOT expose PapiHost API/MCP on hosted domain)
curl -i https://launch.example.com/mcp
curl -i https://launch.example.com/api/health

# 4. Host-aware robots.txt
curl -s https://launch.example.com/robots.txt
```

### Phase 2 Checks (`zip_site` — Upload, GitHub Repo & Direct HTTPS URL)
```bash
# 5. ZIP Site cold MISS (X-PapiHost-Cache: MISS) followed by warm 0 ms Apache HIT (X-PapiHost-Cache: HIT)
curl -I https://site.example.com/
curl -I https://site.example.com/

# 6. Clean directory URL & static asset MIME type inside selected zip_docroot
curl -I https://site.example.com/about
curl -I https://site.example.com/assets/app.js

# 7. ETag / 304 Not Modified revalidation (must return 304 without decompressing)
ETAG=$(curl -sI https://site.example.com/ | awk -F': ' '/^etag:/I {print $2}' | tr -d '\r')
curl -I -H "If-None-Match: $ETAG" https://site.example.com/

# 8. Optional SPA fallback check (only when zip_spa_fallback=true: route returns 200, missing .js returns 404)
curl -I https://site.example.com/pricing/enterprise
curl -I https://site.example.com/assets/does-not-exist.js

# 9. Security & docroot confinement checks (ALL must return 404 — never leak sibling folders, scripts, or config)
curl -i https://site.example.com/../secret.txt
curl -i https://site.example.com/.env
curl -i https://site.example.com/web.config
curl -i https://site.example.com/index.php
```

### Phase 2 Pre-Production Audit Sign-Off Checklist
- [ ] `php -l` passes cleanly on all `php-src/src/**/*.php` files on the target PHP 8.1+ IONOS runtime.
- [ ] `php php-src/tests/multi_domain_test.php` exits `0` with zero failures (covers Phase 1 + Phase 2 legacy migration, chunked staging, GitHub/HTTPS URL redirect & private-IP guards, Zip Slip/symlink/duplicate-entry/Zip Bomb rejections, docroot confinement, Tier-1 cache warm/purge, SPA fallback, and Root-Admin MCP RBAC).
- [ ] `management_hosts` is explicitly populated in `php-src/config/config.php` so `/api`, `/mcp`, and `/workspace` are unreachable from hosted customer domains.
- [ ] Optional `domains_manager.allowed_zip_hosts` is configured if your organization restricts remote archive downloads to approved hosts (e.g. `['github.com', 'codeload.github.com', 'objects.githubusercontent.com']`).
- [ ] `storage/domains/_staging` is chmod `750` outside `public/` and never web-accessible.

## 7. Troubleshooting & Rollback

- **Wrong Subfolder Selected as Document Root (`zip_site`)**: Open the domain in the Console (or call `domains.zip.docroot` / `papihost_domains_zip_set_docroot`) and pick the right folder from the already-stored `site.zip`. Switching takes `< 10 ms`, purges `public/cache/public/<host>`, and requires **no re-upload**.
- **Re-Syncing a GitHub Repo or Direct URL Archive**: Open the domain in Edit mode and click **Re-Sync from URL** to pull the latest commit/release into `_staging/`, confirm the folder root, and publish atomically.
- **SPA Client-Side Routes Returning 404 (`zip_site`)**: Enable **SPA Fallback (`zip_spa_fallback`)** for React/Vite/Vue/Next static exports so extensionless paths (e.g., `/pricing/pro`) serve `<zip_docroot>/index.html` (`X-PapiHost-SPA-Fallback: 1`) while missing `.js`/`.css`/image files still return `404`.
- **Stale Assets After ZIP Re-Publish or HTML Update**: Click **Purge Cache** in the Console (or call `domains.cache.purge`), which clears `public/cache/public/<host>` and all aliases.
- **502 Bad Gateway on a Proxy Domain**: Run `Test Upstream` in the Console (`domains.test_proxy`) to inspect DNS resolution, blocked private IPs, TLS errors, or upstream timeout.
- **Emergency Lockout Recovery**: If a typo in `management_hosts` blocks your Console/MCP host, edit `php-src/config/config.php` via IONOS SFTP/Webspace Explorer to fix or temporarily set `'management_hosts' => []`.
