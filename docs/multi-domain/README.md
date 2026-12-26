# PapiHost Multi-Domain Management Documentation (IONOS Shared Hosting)

Complete architecture, security specification, agile Google AI Studio roadmap, and IONOS deployment runbook for managing multiple independent domains from a single shared DocumentRoot (`php-src/public/index.php`).

## Objectives

1. **Root Admin Multi-Domain Control (Single Document Root)**
   - Allow the **Root Admin** (via HMAC REST API `/api/domains.*`, `root_admin`-only `/mcp` tools, or the Next.js **Domains** console panel) to create, configure, enable/disable, and delete multiple domains served through one `public/index.php` front controller.
   - Persist dynamic domain configurations in IONOS-safe SQLite (`PRAGMA journal_mode = DELETE`, `busy_timeout = 5000`) and atomically recompile `config/domains.cache.php` for sub-millisecond OPcache host lookup.

2. **Four Composable Domain Modes**
   - **Single HTML (`single_html`)** *(Phase 1 — Implemented)*: Atomically stores a single HTML document outside `public/` (`storage/domains/<host>/index.html`), serves it with `ETag`/`304 Not Modified`, warms `PublicPageCache` for 0 ms Apache `.htaccess` hits, and instantly purges caches on edits.
   - **Site Proxy (`proxy`)** *(Phase 1 — Implemented)*: Hardened PHP cURL reverse proxy (`GET`/`HEAD` read-only pass-through) with DNS pre-resolution IP pinning (`CURLOPT_RESOLVE`), loopback/private/link-local/metadata IP blocking (IPv4 & IPv6), proxy-loop detection, hop-by-hop header stripping, `Location` redirect rewriting, streaming byte caps, timeouts, and optional `PublicPageCache` acceleration.
   - **ZIP Archive Site (`zip_site`)** *(Phase 2 — Implemented)*: Strictly static-only site `.zip` hosting via local upload, GitHub repository URL, or direct HTTPS `.zip` URL. Serves files lazily from private storage (`storage/domains/<host>/site.zip`) at **1 inode per site**, with interactive folder-tree docroot selection, instant docroot switching, and Tier-1 `PublicPageCache` acceleration. Never executes PHP.
   - **Site App (`plugin_site`)** *(Phase 3 — Implemented)*: Unified hybrid deployment of a validated Plugin Manifest v1.1 ZIP (`site_app` capability) to a domain — supporting both 1-to-1 bespoke Site App ZIP deploys (`domains.plugin_site.deploy`) and 1-to-many reusable app bindings (`domains.plugin_site.bind`) with per-domain SemVer pinning, strict static/PHP separation (1-inode `site.zip`), clean `/api/*` mount (`Cache-Control: no-store`), opt-in dynamic SSR fallback, per-domain isolated SQLite (`storage/domains/<host>/data/<slug>.sqlite`) & KV storage, pre-upgrade `.sqlite.bak` snapshots, and atomic 1-click domain rollback (`domains.plugin_site.rollback`).

3. **Management-Plane Isolation & Host-Aware SEO**
   - Restrict `/api/*`, `/mcp`, and `/workspace/*` to configured `management_hosts` so hosted, proxied, or `plugin_site` customer domains never expose management endpoints or collide with site routes.
   - Scope `robots.txt`, `sitemap.xml`, and `X-Robots-Tag` dynamically per managed domain.

## Documentation Index

| Document | Purpose |
| :--- | :--- |
| [`ARCHITECTURE.md`](./ARCHITECTURE.md) | Request lifecycle, additive mode-extension best practices, SQLite schema & migrations, Single-HTML, Reverse-Proxy, ZIP-Site & Site App (`plugin_site`) engines, security matrix, and IONOS tuning |
| [`../plugins/SITE_APP_IMPLEMENTATION_PLAN.md`](../plugins/SITE_APP_IMPLEMENTATION_PLAN.md) | Complete Site App (`plugin_site`) hybrid architecture, Manifest v1.1 `site` block, storage layout, cache coherence, and rollout specification |
| [`AGILE_IMPLEMENTATION_PLAN.md`](./AGILE_IMPLEMENTATION_PLAN.md) | Phase 1 (Sprints 1–6, completed) & Phase 2 (`zip_site`, Sprints 7–12) agile roadmap with deliverables, acceptance criteria, and ready-to-paste Google AI Studio prompts |
| [`AI_STUDIO_PLAYBOOK.md`](./AI_STUDIO_PLAYBOOK.md) | Multi-conversation operating manual, best practices for extending multi-domain features, and the mandatory **Solutions / Pros / Cons / Recommendation** Agent Questioning Protocol |
| [`IONOS_DEPLOYMENT.md`](./IONOS_DEPLOYMENT.md) | Step-by-step IONOS Domain Center shared DocumentRoot setup, per-domain SSL, PHP `zip` & chunked upload tuning, `curl` smoke tests, and rollback/docroot-switch recovery |
| [`PROJECT_STATE.md`](./PROJECT_STATE.md) | Living handoff log tracking implemented classes/signatures, decision gates, and sprint checklist |
