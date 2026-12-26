# Website & WebApp Scaling Use Cases (1 -> 10 -> 100 -> 1,000+ Pages)

Architecture reference, codebase capability review, and missing-plugin specification for running popular **Websites** and **WebApps** on **PapiHost (`php-src` + Next.js Control Plane)** as sites scale from a single landing page to 1,000+ pages on PHP 8.1+ shared hosting (IONOS, cPanel, Plesk, OVH, Hostinger, o2switch).

Interactive explorer & live manifest validator in the app: **`/scaling-docs`** (and **Console -> Scale & Plugins**).

> **Implementation Status: Complete (100% Readiness Across 1, 10, 100, and 1,000+ Pages)**  
> All **6 core `php-src` runtime extensions** (Sprint 2), all **11 scale plugins** (Sprints 1, 3, 4, 5 — bringing total built-in plugins in `lib/examplePlugins.ts` from 4 to **15**), and **2 high-scale starter kits** (`editorial-docs-hub` for 100p and `programmatic-directory-kit` for 1,000p+ in `lib/sampleSites.ts`) have been implemented and verified.

---

## 1. Executive Summary: Readiness by Scale Tier

An audit of the repository (`php-src/src/*`, `php-src/config/config.example.php`, `lib/examplePlugins.ts`, `lib/sampleSites.ts`) confirms **100% readiness across all four tiers** via core `single_html`, `zip_site`, `proxy`, `PublicPageCache`, `DomainForms`, all **6 additive `php-src` runtime hooks/capabilities**, and all **15 built-in plugins**.

At **100 pages** and **1,000+ pages**, architectural inflection points emerge around multi-page XML sitemaps, full-text search, dynamic content collections (avoiding monolithic ZIP rebuilds), visitor authentication for WebApps, commerce webhooks, selective cache warming, and per-plugin relational/FTS5 SQLite storage.

| Scale Tier | Popular Websites | Popular WebApps | Recommended Delivery Modes | Default Hosting Envelope (`config.example.php`) | Core + Plugin Readiness |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1 Page** | SaaS launch / waitlist, link-in-bio hub, campaign lander, press/status page | Calculator / converter SPA, configurator, booking micro-app | `single_html` (<= 2 MB) or `zip_site` (1 inode) + `zip_spa_fallback` | `< 2 MB` ZIP · `1–25` files · `1–15` cache inodes · `0 ms` Apache Tier-1 TTFB | Strong (missing only `privacy-analytics` & `consent-compliance`) |
| **10 Pages** | Agency portfolio, SMB corporate site, conference/RSVP site, SaaS marketing site | Multi-form support hub, gated client portal, ticket checkout, 2–3 locale site | `zip_site` clean directory URLs (`/about/` -> `about/index.html`) + `DomainForms` | `2–15 MB` ZIP · `25–250` files · `20–150` cache inodes · `< 25 ms` ZIP miss | Solid core; needs `sitemap-seo-suite`, `webapp-auth-gate`, `i18n-locale-router`, `commerce-checkout-bridge` |
| **100 Pages** | Editorial blog/changelog, product docs portal, boutique catalog (50–200 SKUs), 5-locale site | Course/membership platform, SaaS member workspace, community KB, job board | `zip_site` + `content-collections-cms` plugin, or `proxy` + `PublicPageCache` | `15–45 MB` ZIP (near `50 MB` cap) · `300–2,000` files · `15–100 MB` SQLite | Partial; requires `site-search-index`, `content-collections-cms`, `cache-warmer-edge`, `community-comments-feedback` |
| **1,000+ Pages** | Programmatic SEO directory, large storefront (1,000+ SKUs), newsroom, multi-version docs | Multi-tenant SaaS, community forum/Q&A, marketplace, real-time media portal | DB-backed CMS/dynamic plugins + Tier-1 Apache hot-route cache, or `proxy` cluster | Exceeds `50 MB` / `5,000` ZIP file default if media is bundled · Watch IONOS `~262k` inode budget | Requires `storage_sqlite` (FTS5), sharded sitemaps, incremental publishing, selective cache warming |

---

## 2. Scale-Tier Architectural Breakdown

### Tier 1: 1 Page — Single-Page Site & Micro-WebApp
- **What succeeds today**:
  - `SingleHtmlHandler` serves atomic single HTML documents up to `2 MB` with `ETag` / `304 Not Modified` and `0 ms` Tier-1 Apache cache hits (`PublicPageCache`).
  - `ZipSiteHandler` serves bundled SPAs (`zip_spa_fallback = 1`) from a single 1-inode archive.
  - `FormRuntimeHandler` (`<papihost-form id="waitlist">`) handles stateless CSRF tokens, honeypot, min-submit timing, rate limiting, SQLite persistence (`forms.sqlite`), SMTP email, and SSRF-safe CRM webhooks without busting the Apache page cache.
  - Built-in sample: `saas-waitlist` (`lib/sampleSites.ts`).
- **Remaining gaps**:
  - No cookieless visitor/UTM analytics (`privacy-analytics`).
  - No EU GDPR/ePrivacy consent bar + script gate (`consent-compliance`).

### Tier 2: 10 Pages — Multi-Page Business Site & Focused WebApp
- **What succeeds today**:
  - Clean directory routing (`/services/` -> `services/index.html`) inside a 1-inode `site.zip` archive.
  - Multiple independent forms inside one ZIP (`.papihost/forms/*.json`) with isolated SQLite collections (demonstrated by `agency-portfolio`, `event-rsvp`, and `support-hub`).
  - Canonical `www`/apex 301 redirects (`DomainManager`), 301/302 path redirects (`seo-redirects`), HTTP security headers (`security-headers`), and announcement bars (`maintenance-banner`).
- **Remaining gaps**:
  - **`SeoControl::buildSitemapXml()`** (`php-src/src/SeoControl.php`) is hardcoded to emit only a single root `<url><loc>https://{host}/</loc></url>`. Subpages are omitted from `sitemap.xml`.
  - **`ZipSiteHandler`** (`php-src/src/Domains/ZipSiteHandler.php`) returns raw plain-text `"404 Not Found\n"` on missing routes instead of a branded `404.html` page.
  - **No public WebApp authentication** (`MemberManager` manages admin-issued MCP/API tokens, not public visitor login/signup, magic links, or signed HttpOnly session cookies).
  - **No localization router** (`Accept-Language` -> `/en/`, `/fr/`, `hreflang`) or **payment checkout/webhook bridge**.

### Tier 3: 100 Pages — Editorial Hub, Docs Portal & Growth WebApp
- **What succeeds today**:
  - `ZipSiteHandler` easily holds 300–2,000 files within the default `max_zip_files = 5000`, `max_zip_bytes = 50 MB`, and `max_zip_uncompressed_bytes = 150 MB` limits.
  - `WorkspaceManager` + `ZipCacheExtractor` + `HttpFileResponder` stream private gated media (`Range` requests) using a hybrid SQLite BLOB (`<= 64 KB`) + disk (`> 64 KB`) cache capped at `10,000` files / `500 MB`.
  - `ReverseProxyHandler` (`proxy` mode) allows fronting external SSR apps (Next.js, Astro, Laravel) with `PublicPageCache` acceleration.
- **Inflection-point bottlenecks**:
  1. **Editorial friction**: Rebuilding and uploading a 30–45 MB ZIP to fix one blog typo or publish one changelog entry does not scale for content teams.
  2. **Searchability**: Navigation menus break down above ~30–50 pages; there is no public full-text search index (`FileManager::searchFiles()` is admin-only).
  3. **Cold-cache spikes**: Deploying a new ZIP purges the entire domain's `PublicPageCache`, dropping all 100+ warm pages simultaneously.
  4. **Engagement & anti-spam**: No first-party comments/docs helpfulness ratings, no form file uploads (resumes/screenshots), and no Turnstile/hCaptcha veto hook.

### Tier 4: 1,000+ Pages — Programmatic SEO, Large Catalog & Scale WebApp
- **Hard limits observed in `php-src/config/config.example.php`**:
  - `domains_manager.max_zip_files = 5000`: 1,000 HTML pages with 4+ images/assets per page crosses 5,000 entries.
  - `domains_manager.max_zip_bytes = 50 MB` / `max_zip_uncompressed_bytes = 150 MB`: Media-heavy 1,000-page static builds must offload media to external object storage/CDN or switch to DB-backed dynamic templates.
  - `cache.max_disk_files = 10000` (private cache) & IONOS account-wide `~262k` inode limit: Materializing 1,000+ pages per domain across dozens of domains requires TTL eviction and hot-route warming (top 20% pages cached in Apache, long tail rendered dynamically from SQLite).
  - `PluginStore` KV storage (`plugin_kv`): Storing 1,000+ catalog items, search documents, or comment threads inside single JSON KV values degrades read/write latency and hits value-size ceilings. Dedicated per-plugin SQLite tables + FTS5 are required.

---

## 3. Current Project Capability Audit Matrix

| # | Use Case | Scale Tiers | Surface | Status | Current Implementation / Codebase Evidence | Resolution / Plugin |
| :- | :--- | :--- | :--- | :--- | :--- | :--- |
| 01 | Multi-Domain Static & Clean-URL Delivery | 1, 10, 100, 1000 | Both | **Available in Core** | `FrontController`, `DomainManager`, `SingleHtmlHandler`, `ZipSiteHandler`, `DomainRegistry` | — |
| 02 | SSRF-Hardened Reverse Proxy & Hybrid Origins | 10, 100, 1000 | Both | **Available in Core** | `ReverseProxyHandler`, `ProxySecurityGuard` (`CURLOPT_RESOLVE` IP pinning) | — |
| 03 | Zero-Overhead Tier-1 Page Cache & Inode Guard | 1, 10, 100, 1000 | Both | **Available in Core** | `PublicPageCache`, `CacheStore` (64 KB BLOB threshold), `CacheGarbageCollector` | — |
| 04 | Declarative Forms, Lead Capture & CRM Webhooks | 1, 10, 100, 1000 | Both | **Available in Core** | `FormManager`, `FormRuntimeHandler` (`<papihost-form>`), `FormStore`, `/forms-builder` | — |
| 05 | Transactional Email Delivery (SMTP / TLS) | 1, 10, 100, 1000 | Both | **Available in Core** | `MailService` (rate limits, allowlists, JSONL logs), `EmailsPanel` | — |
| 06 | Private Member Workspaces & Media Streaming | 10, 100, 1000 | WebApp | **Available in Core** | `MemberManager`, `WorkspaceManager`, `ZipCacheExtractor`, `/media` player | — |
| 07 | AI Agent & CI/CD Publishing via MCP | 1, 10, 100, 1000 | Both | **Available in Core** | `McpServer` (`/mcp`), `/api/mcp`, `Deployer`, `PluginSignatureVerifier` (Ed25519) | — |
| 08 | HTTP Security Headers (HSTS, CSP, Frame) | 1, 10, 100, 1000 | Both | **Available via Plugin** | Built-in `security-headers` plugin (`lib/examplePlugins.ts`) | `security-headers` |
| 09 | Site-Wide Announcement & Maintenance Bars | 1, 10, 100, 1000 | Both | **Available via Plugin** | Built-in `maintenance-banner` plugin (`lib/examplePlugins.ts`) | `maintenance-banner` |
| 10 | 301/302 URL Redirects & Migration Maps | 10, 100, 1000 | Website | **Available via Plugin** | Built-in `seo-redirects` plugin (`lib/examplePlugins.ts`) | `seo-redirects` |
| 11 | Deployment, Domain & Form Audit Trail | 1, 10, 100, 1000 | Both | **Available via Plugin** | Core `audit.log` + built-in `webhook-audit` plugin (`lib/examplePlugins.ts`) | `webhook-audit` |
| 12 | Multi-Page XML Sitemaps & Structured SEO | 10, 100, 1000 | Both | **Partial Coverage** | `SeoControl` only emits root `/` URL in `sitemap.xml` | **Missing:** `sitemap-seo-suite` |
| 13 | Branded 404 Error Pages | 10, 100, 1000 | Both | **Partial Coverage** | `ZipSiteHandler` returns plain-text `404 Not Found` on non-SPA misses | **Missing:** `sitemap-seo-suite` |
| 14 | Front-Site Visitor Auth, Sessions & Gated Routes | 10, 100, 1000 | WebApp | **Partial Coverage** | `MemberManager` handles MCP/API tokens, not browser visitor sessions/login | **Missing:** `webapp-auth-gate` |
| 15 | Selective Cache Purge & Post-Deploy Warming | 1000 | Both | **Partial Coverage** | `PublicPageCache` only supports full-domain purge & single default TTL | **Missing:** `cache-warmer-edge` |
| 16 | Form File Attachments & CAPTCHA Challenges | 10, 100, 1000 | Both | **Partial Coverage** | `DomainForms` has honeypot + HMAC token, no file uploads or Turnstile veto | **Missing:** `forms-attachments-captcha` |
| 17 | Privacy-First Pageview, Funnel & 404 Analytics | 1, 10, 100, 1000 | Both | **Missing Plugin** | None (only server error logs & backend audit events exist) | **Missing:** `privacy-analytics` |
| 18 | GDPR / ePrivacy Cookie Consent & Script Gate | 1, 10, 100, 1000 | Both | **Missing Plugin** | None | **Missing:** `consent-compliance` |
| 19 | Full-Text Site Search & Faceted Filtering | 100, 1000 | Both | **Missing Plugin** | None (`FileManager::searchFiles` is admin-only) | **Missing:** `site-search-index` |
| 20 | Dynamic Content Collections & Markdown CMS | 100, 1000 | Both | **Missing Plugin** | None (requires full static ZIP rebuild today) | **Missing:** `content-collections-cms` |
| 21 | RSS / Atom & JSON Syndication Feeds | 100, 1000 | Website | **Missing Plugin** | None dynamically | **Missing:** `content-collections-cms` |
| 22 | Multi-Language Routing (i18n) & Hreflang SEO | 10, 100, 1000 | Both | **Missing Plugin** | None | **Missing:** `i18n-locale-router` |
| 23 | E-Commerce Checkout, Subscriptions & Webhooks | 10, 100, 1000 | Both | **Missing Plugin** | None | **Missing:** `commerce-checkout-bridge` |
| 24 | Moderated Comments, Docs Ratings & Upvotes | 100, 1000 | Both | **Missing Plugin** | None | **Missing:** `community-comments-feedback` |

---

## 4. Prioritized Missing Plugins Roadmap

| Priority | Plugin Slug | Target Tiers | Core Prerequisites Needed for Full Scale |
| :--- | :--- | :--- | :--- |
| **P0** | `sitemap-seo-suite` | 10, 100, 1,000+ | `seo.sitemap_urls`, `front_site.not_found`, read-only `domain_zip_manifest` |
| **P0** | `privacy-analytics` | 1, 10, 100, 1,000+ | Optional `cron.tick` for daily pruning/digests |
| **P0** | `site-search-index` | 100, 1,000+ | `storage_sqlite` (per-plugin FTS5), `domain_zip_manifest` |
| **P0** | `content-collections-cms` | 100, 1,000+ | `storage_sqlite` (relational tables), `cache_purge_path` |
| **P0** | `webapp-auth-gate` | 10, 100, 1,000+ | `mail_send` (delegated `MailService`), `storage_sqlite` |
| **P1** | `i18n-locale-router` | 10, 100, 1,000+ | None — buildable immediately on Manifest v1.0 |
| **P1** | `consent-compliance` | 1, 10, 100, 1,000+ | None — buildable immediately on Manifest v1.0 |
| **P1** | `commerce-checkout-bridge` | 10, 100, 1,000+ | `http_outbound` (SSRF-guarded allowlist), `secret_ref` |
| **P1** | `cache-warmer-edge` | 1,000+ | `cache_purge_path`, `cron.tick` |
| **P2** | `community-comments-feedback` | 100, 1,000+ | `storage_sqlite` for 1,000+ page comment volume |
| **P2** | `forms-attachments-captcha` | 10, 100, 1,000+ | `form.before_submit` veto hook |

See [`PLUGIN_BLUEPRINTS.md`](./PLUGIN_BLUEPRINTS.md) for full Manifest v1.0 JSON schemas, routes, MCP tool contracts, storage layouts, security controls, and core `php-src` runtime hook specifications for every missing plugin.

See [`AGILE_IMPLEMENTATION_PLAN.md`](./AGILE_IMPLEMENTATION_PLAN.md) for the **5-sprint, 15-step agile execution plan optimized for Google AI Studio** (with copy-paste single-turn prompts, dependencies, and Definition of Done checklists).

---

## 5. Scaling Concurrent Writes & Cross-Site Data with Shared-Hosting MariaDB

While isolated per-domain **SQLite** handles 1–100 page sites and read-heavy 1,000+ page catalogs cleanly, three production patterns benefit from **shared-hosting MariaDB (InnoDB)** managed via PapiHost's encrypted MariaDB Registry:

1. **High-Concurrency Transactional Writes**: E-commerce checkouts (`SELECT ... FOR UPDATE`), live event/seat booking, LMS cohort quizzes, and community voting where simultaneous writers would contend on SQLite's single-writer file lock.
2. **Cross-Site Shared Catalogs & Lead Warehouses**: One central MariaDB database written by a studio/admin site (`read_write`) and read by multiple regional brand sites or analyst workspaces (`read_only`), without duplicating SQLite files across domains.
3. **1,000+ Page Dynamic Directories with Zero Inode Cost**: Back dynamic PHP routes with indexed MariaDB tables + InnoDB `FULLTEXT` search while keeping Apache Tier-1 `PublicPageCache` enabled for hot pages.

Manage credentials and site/workspace grants in **Console -> Database & Logs -> MariaDB Databases** and see [`../mariadb/README.md`](../mariadb/README.md) for provider presets, security guardrails, `storage_mariadb` plugin integration, and 8 ready-to-use project blueprints.
