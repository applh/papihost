# PapiHost Multi-Domain Management Documentation (IONOS Shared Hosting)

Complete architecture, security specification, agile Google AI Studio roadmap, and IONOS deployment runbook for managing multiple independent domains from a single shared DocumentRoot (`php-src/public/index.php`).

## Objectives

1. **Root Admin Multi-Domain Control (Single Document Root)**
   - Allow the **Root Admin** (via HMAC REST API `/api/domains.*`, `root_admin`-only `/mcp` tools, or the Next.js **Domains** console panel) to create, configure, enable/disable, and delete multiple domains served through one `public/index.php` front controller.
   - Persist dynamic domain configurations in IONOS-safe SQLite (`PRAGMA journal_mode = DELETE`, `busy_timeout = 5000`) and atomically recompile `config/domains.cache.php` for sub-millisecond OPcache host lookup.

2. **Three Composable Domain Modes**
   - **Single HTML (`single_html`)** *(Phase 1 — Implemented)*: Atomically stores a single HTML document outside `public/` (`storage/domains/<host>/index.html`), serves it with `ETag`/`304 Not Modified`, warms `PublicPageCache` for 0 ms Apache `.htaccess` hits, and instantly purges caches on edits.
   - **Site Proxy (`proxy`)** *(Phase 1 — Implemented)*: Hardened PHP cURL reverse proxy (`GET`/`HEAD` read-only pass-through) with DNS pre-resolution IP pinning (`CURLOPT_RESOLVE`), loopback/private/link-local/metadata IP blocking (IPv4 & IPv6), proxy-loop detection, hop-by-hop header stripping, `Location` redirect rewriting, streaming byte caps, timeouts, and optional `PublicPageCache` acceleration.
   - **ZIP Archive Site (`zip_site`)** *(Phase 2 — In Progress, Sprints 7–12)*: Admin provides a static site `.zip` archive via **local upload** (chunked base64 staging), a **GitHub repository URL** (auto-resolving `https://github.com/owner/repo`, `/tree/<branch>`, `/tree/<branch>/<subfolder>`, or release asset URLs), or any **direct HTTPS `.zip` URL** (SSRF-hardened with `CURLOPT_RESOLVE` IP pinning). The admin inspects its internal folder tree, selects any subfolder (or archive root) as the domain's document root, and serves files lazily from private storage (`storage/domains/<host>/site.zip`) while materializing hot static assets into `PublicPageCache` for 0 ms Apache `.htaccess` hits—using **1 inode per site archive** and enabling instant document-root switching or 1-click re-sync from the saved source URL.

3. **Management-Plane Isolation & Host-Aware SEO**
   - Restrict `/api/*`, `/mcp`, and `/workspace/*` to configured `management_hosts` so hosted or proxied customer domains never expose management endpoints or collide with site routes.
   - Scope `robots.txt`, `sitemap.xml`, and `X-Robots-Tag` dynamically per managed domain.

## Documentation Index

| Document | Purpose |
| :--- | :--- |
| [`ARCHITECTURE.md`](./ARCHITECTURE.md) | Request lifecycle, additive mode-extension best practices, SQLite schema & migrations, Single-HTML, Reverse-Proxy & ZIP-Site engines, security matrix, and IONOS tuning |
| [`AGILE_IMPLEMENTATION_PLAN.md`](./AGILE_IMPLEMENTATION_PLAN.md) | Phase 1 (Sprints 1–6, completed) & Phase 2 (`zip_site`, Sprints 7–12) agile roadmap with deliverables, acceptance criteria, and ready-to-paste Google AI Studio prompts |
| [`AI_STUDIO_PLAYBOOK.md`](./AI_STUDIO_PLAYBOOK.md) | Multi-conversation operating manual, best practices for extending multi-domain features, and the mandatory **Solutions / Pros / Cons / Recommendation** Agent Questioning Protocol |
| [`IONOS_DEPLOYMENT.md`](./IONOS_DEPLOYMENT.md) | Step-by-step IONOS Domain Center shared DocumentRoot setup, per-domain SSL, PHP `zip` & chunked upload tuning, `curl` smoke tests, and rollback/docroot-switch recovery |
| [`PROJECT_STATE.md`](./PROJECT_STATE.md) | Living handoff log tracking Phase 1 implemented classes/signatures and Phase 2 decision gates & sprint checklist |
