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
     └─ mode='static'      -> Existing public_root static delivery (backward compatible)
  4. Default Fallback:
     LandingPage on '/' (management hosts) or 404 Not Found.
```

## 2. Persistence & Compilation Strategy

- **Source of Truth (`storage/data/domains.sqlite`)**:
  - Uses `PRAGMA busy_timeout = 5000` and `PRAGMA journal_mode = DELETE` (IONOS NFS-safe).
  - Table `domains` stores: `host` (PK), `enabled`, `mode` (`single_html` | `proxy`), `aliases_json`, `canonical_redirect`, `cache_public`, `cache_ttl_sec`, `seo_allow_bots`, `html_sha256`, `html_size_bytes`, `html_updated_at`, `proxy_target_url`, `proxy_path_mode` (`passthrough` | `root_only`), `proxy_rewrite_redirects`, `proxy_timeout_sec`, `proxy_max_bytes`, `notes`, `created_at`, `updated_at`.
- **Single-HTML Payload Storage (`storage/domains/<host>/index.html`)**:
  - Confined strictly outside `public/` using `SafePath::sanitizeHost()` and canonical boundary verification.
  - Written atomically via hidden dot-temp file + `LOCK_EX` + `rename()`.
  - Default max size: `2 MB` (configurable via `domains_manager.max_html_bytes`).
- **OPcache Runtime Map (`config/domains.cache.php`)**:
  - Rebuilt atomically by `DomainManager` via `DomainRegistry::rebuild()` after every mutation (merging static `config['domains']` with dynamic SQLite rows, with dynamic rows taking deterministic precedence).

## 3. Hardened PHP cURL Reverse Proxy (`ProxySecurityGuard` + `ReverseProxyHandler`)

- **Outbound Target Validation**:
  - Only `http://` and `https://` schemes; rejects embedded credentials (`user:pass@host`) and non-standard ports outside `80`/`443` unless explicitly enabled.
  - Resolves DNS (`A` & `AAAA`) prior to connecting and rejects all loopback, private LAN, link-local, carrier-grade NAT, multicast, and cloud metadata ranges (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `100.64.0.0/10`, `0.0.0.0/8`, `::1`, `fc00::/7`, `fe80::/10`, IPv4-mapped IPv6).
  - Pins the validated IP using `CURLOPT_RESOLVE` so connections cannot suffer DNS rebinding.
  - Rejects proxying to any hostname managed by the same PapiHost instance and checks `Via: papihost-proxy` to block proxy loops.
- **HTTP Policy & Worker Limits**:
  - Initial mode enforces read-only `GET` and `HEAD` (returns `405 Method Not Allowed` for mutations).
  - Connect timeout `5s`, bounded total timeout `1–25s` (default `12s`), max response body up to `10 MB` enforced incrementally via `CURLOPT_WRITEFUNCTION`.
  - Strips hop-by-hop headers (`Connection`, `Transfer-Encoding`, `Keep-Alive`, `Proxy-Authenticate`, `Proxy-Authorization`, `TE`, `Trailers`, `Upgrade`) and `Set-Cookie` on read-only proxied responses.
  - Rewrites upstream `Location` redirects pointing to the origin host back to the hosted domain when `proxy_rewrite_redirects` is enabled; leaves HTML bodies untouched for streaming speed.
  - Optionally caches `200 OK` GET responses (when upstream does not emit `no-store`/`private`) into `PublicPageCache`.

## 4. Root Admin RBAC & Endpoints

- **Signed REST API (`/api/domains.*`)**: `domains.list`, `domains.get`, `domains.upsert`, `domains.delete`, `domains.html.get`, `domains.html.set`, `domains.cache.purge`, `domains.test_proxy`.
- **Direct PHP MCP (`/mcp`)**: `papihost_domains_list`, `papihost_domains_get`, `papihost_domains_upsert`, `papihost_domains_delete`, `papihost_domains_get_html`, `papihost_domains_set_html`, `papihost_domains_purge_cache`, `papihost_domains_test_proxy` — all strictly inside `ROOT_ADMIN_ONLY_TOOLS` (denied to `admin` and `member` scopes).
- **Console UI**: `DomainsPanel` integrated into `PapiHostApp` using the authenticated `/api/hosts/[id]/proxy` bridge.
