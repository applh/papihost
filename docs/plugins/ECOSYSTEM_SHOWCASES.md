# PapiHost Ecosystem Showcases: Framework + Plugins + Site Apps

This guide demonstrates how PapiHost's three layers compose cleanly on standard PHP 8.1+ shared hosting:

1. **Core Framework Primitives** — 1-inode `site.zip` delivery, Tier-1 Apache 0 ms disk cache, declarative Domain Forms (`/_forms/*`), per-domain SQLite storage, OPcache `DomainRegistry`, atomic rollbacks, and Safe Mode.
2. **Host & Domain Companion Plugins (`schema_version: "1.0"`)** — Cross-cutting capabilities (`security-headers`, `maintenance-banner`, `seo-redirects`, `sitemap-seo-suite`, `i18n-locale-router`, `site-search-index`, `privacy-analytics`, `consent-compliance`, `webapp-auth-gate`, `forms-attachments-captcha`, `webhook-audit`, `cache-warmer-edge`) scoped host-wide or per domain allowlist.
3. **Domain Site Apps (`schema_version: "1.1"`, `plugin_site` mode)** — Full-stack domain applications packing static HTML/CSS/JS inside `site/` + clean domain-mounted PHP APIs (`/api/*`, `/app-api/*`) + dynamic SSR fallbacks + per-domain SQLite databases + MCP tools.

All 5 blueprints are inspectable in the Admin Console under **Plugins -> Ecosystem Stacks** and via `GET /api/ecosystems`.

---

## 5 End-to-End Ecosystem Blueprints

| Blueprint | Mode | Site Bundle / Site App | Companion Plugins | Key Framework Synergy |
| --- | --- | --- | --- | --- |
| **1. SaaS Status & Incident Hub** | `plugin_site` | `status-portal-site` (`/api/status`, `/incident/<id>` SSR) | `security-headers`, `maintenance-banner`, `sitemap-seo-suite`, `webhook-audit`, `cache-warmer-edge` | `site/.papihost/forms/subscribe.json` -> Core `/_forms/subscribe` -> `form.submitted` hook writes directly to per-domain SQLite; `seo.sitemap_urls` auto-publishes incidents; `safe_mode_static_fallback: true`. |
| **2. Multi-Brand Docs & Knowledge Base** | `plugin_site` | `docs-kb-site` (`/api/search`, `/api/feedback`, `/docs/<slug>` SSR) | `sitemap-seo-suite`, `seo-redirects`, `i18n-locale-router`, `site-search-index`, `privacy-analytics` | 1-to-many domain binding across `docs.brand-a.example` (v1.0.0) & `docs-beta.brand-b.example` (v1.1.0), opt-in `cache_html: true` on static docs, per-domain settings overrides, and atomic domain rollbacks. |
| **3. Agency Client Portal & Brief Intake** | `plugin_site` | `client-portal-site` (custom `/app-api/*`, SPA) | `webapp-auth-gate`, `forms-attachments-captcha`, `consent-compliance`, `security-headers`, `webhook-audit` | Custom `mount_prefix: "/app-api"`, `spa_fallback: true`, `forms-attachments-captcha` -> Core `/_forms/project-brief` -> `form.submitted` SQLite sync, fail-closed Safe Mode (`safe_mode_static_fallback: false`). |
| **4. Domain Notes & Changelog Micro-App** | `plugin_site` | `site-app-starter` (`/api/items`, `/note/<id>` SSR) | `security-headers`, `privacy-analytics`, `seo-redirects` | Minimal v1.1 reference starter demonstrating 1-inode `site.zip`, per-domain SQLite CRUD, `plugin.upgraded` migrations, and read/write MCP tools. |
| **5. Zero-PHP Static Marketing Site + Plugin Layer** | `zip_site` | `saas-waitlist` (`/api/samples/saas-waitlist/zip`) | `security-headers`, `consent-compliance`, `privacy-analytics`, `sitemap-seo-suite`, `maintenance-banner` | Contrast blueprint showing when to stay in pure `zip_site` mode: 0 ms full-page Apache caching + Core `/_forms/waitlist` + zero custom PHP. |

---

## Download Endpoints

```bash
# List all 5 resolved ecosystem stack blueprints
curl -s http://localhost:3000/api/ecosystems | jq '.ecosystems[].id'

# Download the 4 Site App v1.1 showcase ZIPs
curl -O http://localhost:3000/api/plugins/examples/site-app-starter/zip
curl -O http://localhost:3000/api/plugins/examples/status-portal-site/zip
curl -O http://localhost:3000/api/plugins/examples/docs-kb-site/zip
curl -O http://localhost:3000/api/plugins/examples/client-portal-site/zip

# Download the contrasting pure static zip_site bundle
curl -O http://localhost:3000/api/samples/saas-waitlist/zip
```
