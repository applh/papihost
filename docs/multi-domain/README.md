# PapiHost Multi-Domain Management Documentation (IONOS Shared Hosting)

Complete architecture, security specification, agile Google AI Studio roadmap, and IONOS deployment runbook for managing multiple independent domains from a single shared DocumentRoot (`php-src/public/index.php`).

## Objectives

1. **Root Admin Multi-Domain Control (Single Document Root)**
   - Allow the **Root Admin** (via HMAC REST API `/api/domains.*`, `root_admin`-only `/mcp` tools, or the Next.js **Domains** console panel) to create, configure, enable/disable, and delete multiple domains served through one `public/index.php` front controller.
   - Persist dynamic domain configurations in IONOS-safe SQLite (`PRAGMA journal_mode = DELETE`, `busy_timeout = 5000`) and atomically recompile `config/domains.cache.php` for sub-millisecond OPcache host lookup.

2. **Two Streamlined Initial Domain Modes**
   - **Single HTML (`single_html`)**: Atomically stores a single HTML document outside `public/` (`storage/domains/<host>/index.html`), serves it with `ETag`/`304 Not Modified`, warms `PublicPageCache` for 0 ms Apache `.htaccess` hits, and instantly purges caches on edits.
   - **Site Proxy (`proxy`)**: Hardened PHP cURL reverse proxy (`GET`/`HEAD` read-only pass-through) with DNS pre-resolution IP pinning (`CURLOPT_RESOLVE`), loopback/private/link-local/metadata IP blocking (IPv4 & IPv6), proxy-loop detection, hop-by-hop header stripping, `Location` redirect rewriting, streaming byte caps, timeouts, and optional `PublicPageCache` acceleration.

3. **Management-Plane Isolation & Host-Aware SEO**
   - Restrict `/api/*`, `/mcp`, and `/workspace/*` to configured `management_hosts` so parked or proxied customer domains never expose management endpoints or collide with upstream `/api` routes.
   - Scope `robots.txt`, `sitemap.xml`, and `X-Robots-Tag` dynamically per managed domain.

## Documentation Index

| Document | Purpose |
| :--- | :--- |
| [`ARCHITECTURE.md`](./ARCHITECTURE.md) | Request lifecycle, SQLite schema, Single-HTML & Reverse-Proxy engines, security safeguards, and IONOS tuning |
| [`AGILE_IMPLEMENTATION_PLAN.md`](./AGILE_IMPLEMENTATION_PLAN.md) | 6-sprint agile roadmap with exact deliverables, acceptance criteria, and ready-to-paste AI Studio prompts |
| [`AI_STUDIO_PLAYBOOK.md`](./AI_STUDIO_PLAYBOOK.md) | Multi-conversation operating manual including the mandatory **Solutions / Pros / Cons / Recommendation** Agent Questioning Protocol |
| [`IONOS_DEPLOYMENT.md`](./IONOS_DEPLOYMENT.md) | Step-by-step IONOS Domain Center shared DocumentRoot setup, per-domain SSL activation, `curl` smoke tests, and rollback guide |
| [`PROJECT_STATE.md`](./PROJECT_STATE.md) | Living handoff log tracking implemented classes, public method signatures, and verification checklists |
