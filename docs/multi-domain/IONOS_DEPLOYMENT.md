# IONOS Shared Hosting Multi-Domain Deployment Runbook

Step-by-step operations guide for serving multiple independent domains from a single `php-src/public/` DocumentRoot on **IONOS shared hosting**.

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

## 3. Configure Management-Plane Isolation (`config/config.php`)

Before onboarding customer or proxied domains, explicitly list your administration hostname(s) in `php-src/config/config.php`:

```php
'management_hosts' => [
    'admin.applh.com',
    'applh.com',
],
```

> **Safety Tip**: Test `/api/health` and `/mcp` on your management host **immediately** after saving `config.php`. If `management_hosts` is left empty `[]`, PapiHost preserves backward-compatible access on all hosts until you populate it.

## 4. Verify Directory Permissions on IONOS

Ensure PHP workers can write to private domain storage, SQLite data, OPcache config, and public cache:

```bash
chmod 750 /kunden/homepages/.../papihost/storage/data
chmod 750 /kunden/homepages/.../papihost/storage/domains
chmod 750 /kunden/homepages/.../papihost/config
chmod 755 /kunden/homepages/.../papihost/public/cache/public
```

## 5. Run Local / Server PHP CLI Verification

```bash
php -l php-src/src/Domains/*.php php-src/src/FrontController.php php-src/src/Application.php php-src/src/McpServer.php php-src/src/SeoControl.php
php php-src/tests/multi_domain_test.php
```

## 6. Production Smoke Tests (`curl`)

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

## 7. Troubleshooting & Rollback

- **502 Bad Gateway on a Proxy Domain**: Run `Test Upstream` in the Console (`domains.test_proxy`) to inspect DNS resolution, blocked private IPs, TLS errors, or upstream timeout.
- **Stale HTML After Update**: Click **Purge Cache** in the Console (or call `domains.cache.purge`), which clears `public/cache/public/<host>` and all aliases.
- **Emergency Lockout Recovery**: If a typo in `management_hosts` blocks your Console/MCP host, edit `php-src/config/config.php` via IONOS SFTP/Webspace Explorer to fix or temporarily set `'management_hosts' => []`.
