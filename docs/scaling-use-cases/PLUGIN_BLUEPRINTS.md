# Missing Plugin Blueprints & Core Runtime Prerequisites (Manifest v1.0)

Detailed technical specifications for the **11 missing PapiHost ZIP plugins** identified by the 1 -> 10 -> 100 -> 1,000+ page scaling review, plus the **6 core `php-src` runtime upgrades** recommended to unlock 1,000+ page scale cleanly on PHP 8.1+ shared hosting.

Every `plugin.json` below is validated against [`../plugins/PLUGIN_MANIFEST_V1.json`](../plugins/PLUGIN_MANIFEST_V1.json) via `validatePluginManifest()` in `lib/pluginManifest.ts` (verified automatically by `lib/scalingUseCases.test.ts`).

---

## 1. Core `php-src` Runtime Prerequisites (v1.1 Plugin Engine)

While several plugins (`i18n-locale-router`, `consent-compliance`, `privacy-analytics` MVP) can ship immediately on Plugin Manifest v1.0, reaching 1,000+ pages cleanly benefits from six additive extensions to `PluginContext`, `PluginRuntime`, `SeoControl`, `PublicPageCache`, and `FormRuntimeHandler`:

1. **`storage_sqlite` (Per-Plugin Sandboxed SQLite + FTS5)**:
   - *Current*: `PluginStore` provides `plugin_kv` JSON blobs inside `storage/data/plugins.sqlite`.
   - *Upgrade*: Provide `$ctx->sqlite()` backed by `storage/plugins/data/<slug>.sqlite` (`PRAGMA journal_mode = DELETE`, `busy_timeout = 5000`) with FTS5 enabled. Unblocks `site-search-index`, `content-collections-cms`, `webapp-auth-gate`, and `community-comments-feedback`.
2. **`seo.sitemap_urls`, `seo.robots_txt`, and `front_site.not_found` Hooks**:
   - *Current*: `SeoControl::buildSitemapXml()` emits only `/` and `ZipSiteHandler` returns plain-text `404 Not Found`.
   - *Upgrade*: Dispatch these hooks natively in `SeoControl` and `FrontController`. Unblocks `sitemap-seo-suite` and `privacy-analytics` 404 tracking.
3. **`cron.tick` Hook**:
   - *Current*: `php-src/bin/cron.php` runs static allowlisted scripts (`cache_gc`, `cache_stats`).
   - *Upgrade*: Add an allowlisted `plugin_cron` job dispatching `cron.tick` inside `Throwable` circuit-breaker guards. Unblocks `privacy-analytics`, `cache-warmer-edge`, and scheduled publishing in `content-collections-cms`.
4. **Read-Only `domain_zip_manifest` & `cache_purge_path` Capabilities**:
   - *Current*: Plugins cannot enumerate servable HTML paths in `site.zip` or purge individual URIs from `PublicPageCache`.
   - *Upgrade*: Expose `$ctx->listDomainRoutes($host)` and `$ctx->purgePublicCachePath($host, $uri)`. Unblocks `sitemap-seo-suite`, `site-search-index`, `cache-warmer-edge`, and `content-collections-cms`.
5. **Delegated `mail_send`, `http_outbound`, and `secret_ref` Capabilities**:
   - *Current*: Raw `curl_exec()` raises medium scanner warnings; plugins lack safe access to `MailService` and server-only env secrets.
   - *Upgrade*: Mirror `plugins.git_credentials` with named server-side secret profiles and SSRF-pinned `$ctx->httpRequest()`. Unblocks `webapp-auth-gate`, `commerce-checkout-bridge`, and `forms-attachments-captcha`.
6. **`form.before_submit` Veto Hook**:
   - *Current*: `form.submitted` fires only after persistence and email/webhook actions.
   - *Upgrade*: Allow pre-submit verification to reject invalid Turnstile/hCaptcha challenges before storing submissions. Unblocks `forms-attachments-captcha`.

---

## 2. P0 Missing Plugin Specifications (Build First)

### 2.1 `sitemap-seo-suite` — Multi-Page Sitemap & Technical SEO Suite
- **Scale Tiers**: 10, 100, 1,000+ pages
- **Resolves**: Multi-page XML sitemaps, sitemap index sharding, canonical/OG/JSON-LD meta injection, branded `404.html` responses
- **Routes**: `GET /_plugins/sitemap-seo-suite/status` (admin), `POST /_plugins/sitemap-seo-suite/rebuild` (admin)
- **MCP Tools**: `plugin_sitemap_seo_suite_inspect` (read-only), `plugin_sitemap_seo_suite_register_urls` (write)

```json
{
  "schema_version": "1.0",
  "slug": "sitemap-seo-suite",
  "name": "Multi-Page Sitemap & Technical SEO Suite",
  "version": "1.0.0",
  "description": "Generates multi-page XML sitemaps and sitemap indexes, injects canonical/OG/JSON-LD tags, and serves branded 404 pages for 10 to 1,000+ page sites.",
  "author": "PapiHost Ecosystem Spec",
  "license": "MIT",
  "min_php": "8.1",
  "entry": "plugin.php",
  "capabilities": ["hooks", "front_site_inject", "http_routes", "storage", "mcp_tools"],
  "hooks": ["front_site.before_render", "front_site.html_filter", "domain.published"],
  "routes": [
    { "method": "GET", "path": "/status", "public": false },
    { "method": "POST", "path": "/rebuild", "public": false }
  ],
  "mcp_tools": [
    {
      "name": "plugin_sitemap_seo_suite_inspect",
      "description": "Inspect indexed URLs, sitemap shard count, and canonical SEO settings for a domain.",
      "read_only": true
    },
    {
      "name": "plugin_sitemap_seo_suite_register_urls",
      "description": "Register or refresh sitemap URL entries (loc, lastmod, priority) for a managed domain.",
      "read_only": false
    }
  ],
  "settings_schema": [
    { "key": "shard_size", "label": "URLs per Sitemap Shard", "type": "number", "default": 1000 },
    { "key": "inject_canonical", "label": "Auto-Inject Canonical Link", "type": "boolean", "default": true },
    { "key": "custom_404_path", "label": "Custom 404 Page Path", "type": "string", "default": "/404.html" }
  ],
  "default_settings": {
    "shard_size": 1000,
    "inject_canonical": true,
    "custom_404_path": "/404.html"
  }
}
```

### 2.2 `privacy-analytics` — Privacy-First Analytics & 404 Monitor
- **Scale Tiers**: 1, 10, 100, 1,000+ pages
- **Resolves**: Cookieless pageview, referrer, UTM attribution, and broken-link (404) monitoring compatible with 0 ms Apache cached static pages
- **Routes**: `POST /_plugins/privacy-analytics/collect` (public, rate-limited, `< 2 KB` body), `GET /_plugins/privacy-analytics/summary` (admin)
- **MCP Tools**: `plugin_privacy_analytics_summary` (read-only), `plugin_privacy_analytics_prune` (write)
- **Storage & Security**: Daily aggregated rollups (`stats:YYYY-MM-DD`) using rotating daily salted hashes (zero raw IP retention, zero visitor cookies).

### 2.3 `site-search-index` — Full-Text Site Search & Faceted Index
- **Scale Tiers**: 100, 1,000+ pages
- **Resolves**: Instant keyword + faceted search API and lightweight `Ctrl+K` command-palette widget for docs, blogs, directories, and product catalogs
- **Routes**: `GET /_plugins/site-search-index/query` (public, rate-limited), `POST /_plugins/site-search-index/reindex` (admin)
- **MCP Tools**: `plugin_site_search_index_upsert_docs` (write), `plugin_site_search_index_query` (read-only)
- **Scale Path**: Sharded prefix buckets in `plugin_kv` for 100 pages; dedicated SQLite FTS5 BM25 table (`storage_sqlite`) at 1,000+ pages.

### 2.4 `content-collections-cms` — Dynamic Content Collections, Markdown & Feeds CMS
- **Scale Tiers**: 100, 1,000+ pages
- **Resolves**: SQLite-backed Markdown/JSON articles, docs, directory items, pagination, and automatic `/rss.xml` & `/atom.xml` feeds without rebuilding monolithic static ZIPs
- **Routes**: `GET /_plugins/content-collections-cms/items` (public JSON feed), `POST /_plugins/content-collections-cms/items` (admin)
- **MCP Tools**: `plugin_content_collections_cms_list` (read-only), `plugin_content_collections_cms_publish` (write)
- **Scale Path**: Pair with `PublicPageCache` so hot collection routes serve at `0 ms` while single-item publishes purge only the edited URL + index page.

### 2.5 `webapp-auth-gate` — Front-Site WebApp Auth & Role Gate
- **Scale Tiers**: 10, 100, 1,000+ pages (WebApps, courses, client portals)
- **Resolves**: Public browser signup/login, magic-link sign-in, Argon2id/bcrypt password hashing, signed HttpOnly SameSite=Lax cookies, and RBAC route gating in `front_site.before_render`
- **Routes**: `POST /login` (public), `POST /logout` (public), `GET /session` (public), `GET /users` (admin)
- **MCP Tools**: `plugin_webapp_auth_gate_list_users` (read-only), `plugin_webapp_auth_gate_set_role` (write)
- **Security**: Forces `Cache-Control: private, no-store` on gated prefixes so private views never materialize into `PublicPageCache`.

---

## 3. P1 & P2 Missing Plugin Specifications

### 3.1 `i18n-locale-router` (P1 — 10, 100, 1,000+ pages)
- **Capabilities**: `hooks`, `http_headers`, `front_site_inject`, `storage`, `mcp_tools`
- **Behavior**: Negotiates `Accept-Language` and locale cookies on `/`, redirects safely to allowlisted BCP-47 prefixes (`/en/`, `/fr/`, `/de/`), sets `Vary: Accept-Language, Cookie`, and injects `<link rel="alternate" hreflang="...">` tags. Ready to build immediately on Manifest v1.0.

### 3.2 `consent-compliance` (P1 — 1, 10, 100, 1,000+ pages)
- **Capabilities**: `front_site_inject`, `hooks`, `http_routes`, `storage`, `mcp_tools`
- **Behavior**: Injects a zero-dependency GDPR/ePrivacy consent bar, blocks `data-consent-category` third-party scripts until opt-in, and records anonymized versioned consent receipts at `POST /_plugins/consent-compliance/receipt`. Ready to build immediately on Manifest v1.0.

### 3.3 `commerce-checkout-bridge` (P1 — 10, 100, 1,000+ pages)
- **Capabilities**: `http_routes`, `storage`, `mcp_tools`
- **Behavior**: Maps SKU slugs to Stripe / Lemon Squeezy / Paddle hosted checkout sessions (`POST /checkout`), verifies raw-body HMAC webhook signatures (`POST /webhook`) with idempotency deduplication, and tracks orders/digital entitlements via `plugin_commerce_checkout_bridge_orders`.

### 3.4 `cache-warmer-edge` (P1 — 100, 1,000+ pages)
- **Capabilities**: `http_headers`, `hooks`, `http_routes`, `storage`, `mcp_tools`
- **Behavior**: Emits distinct `Cache-Control` profiles for HTML (`stale-while-revalidate`) vs hashed assets (`immutable`), adds `Link: rel=preload` hints, and executes bounded post-deploy pre-warming over top-N priority routes (`POST /warm`, `plugin_cache_warmer_edge_warm`).

### 3.5 `community-comments-feedback` (P2 — 100, 1,000+ pages)
- **Capabilities**: `http_routes`, `storage`, `mcp_tools`
- **Behavior**: Cache-friendly Light-DOM embed for page comments, docs "Was this helpful?" ratings, and upvote counters with pre-moderation defaults and MCP triage (`plugin_community_comments_feedback_queue`, `plugin_community_comments_feedback_moderate`).

### 3.6 `forms-attachments-captcha` (P2 — 10, 100, 1,000+ pages)
- **Capabilities**: `hooks`, `http_routes`, `storage`, `mcp_tools`
- **Behavior**: Adds MIME-verified (`finfo`) non-public file upload staging (`POST /upload`, `<= 5 MB`) and Turnstile/hCaptcha bot verification to PapiHost Domain Forms.

---

## 4. Verification & Interactive Inspection

- Run the automated specification & manifest schema test suite:
  ```bash
  npx --yes tsx --test lib/scalingUseCases.test.ts
  ```
- Inspect live readiness scores, filter the codebase review matrix, and copy schema-validated `plugin.json` manifests at **`/scaling-docs`** or inside **PapiHost Console -> Scale & Plugins**.
