# Agile Implementation Plan (Optimized for Google AI Studio)

Actionable **5-sprint, 15-step** agile execution plan to deliver all **6 core `php-src` runtime extensions**, all **11 missing plugins**, and **100–1,000+ page starter blueprints** in **Remix PapiHost**—structured specifically for **Google AI Studio Build** single-turn vertical slices.

Interactive checklist, live projected readiness simulator, and 1-click copyable prompts in the app: **`/scaling-docs`** (tab **Agile Plan**) and **Host Console -> Scale & Plugins**.

> **Execution Status: All 5 Sprints / 15 Steps Implemented (`S1.1` – `S5.3`)**  
> Every core `php-src` runtime extension (`S2.1`–`S2.3`), all 11 built-in plugins (`lib/plugins/*`, exported via `lib/examplePlugins.ts` as 15 total built-in plugins), and both high-scale starter kits (`editorial-docs-hub` and `programmatic-directory-kit` in `lib/sampleSites.ts`) are now implemented.

---

## 1. Google AI Studio Execution Protocol

To keep AI Studio sessions fast, deterministic, and regression-free across this dual-runtime (`Next.js 15` + `php-src` PHP 8.1+) repository:

1. **One Atomic Step = One AI Studio Turn**: Execute a single Step ID (`S1.1` through `S5.3`, ~4–6 files each) per prompt instead of bundling multiple plugins together.
2. **Ground Every Prompt in Repo Blueprints**: Every step prompt references `docs/scaling-use-cases/PLUGIN_BLUEPRINTS.md` and `lib/pluginManifest.ts` so generated manifests pass `validatePluginManifest()` with zero errors.
3. **Ship Zero-Prerequisite Wins First**: Sprint 1 delivers 3 production plugins immediately on the existing Manifest v1.0 runtime—taking **1-Page readiness from 80% -> 100%** before any core PHP edits begin.
4. **Keep Core PHP Extensions Strictly Additive**: Sprint 2 adds `seo.sitemap_urls`, `front_site.not_found`, `domain_zip_manifest`, `storage_sqlite`, `cache_purge_path`, `cron.tick`, `form.before_submit`, `mail_send`, `http_outbound`, and `secret_ref` without breaking existing plugins or IONOS shared hosting constraints.
5. **Enforce Dual Verification Gates**: End every turn by passing unit tests (`npx --yes tsx --test`), `npm run lint`, and `npm run build` before advancing to the next step.

---

## 2. Sprint Overview & Dependency Map

| Sprint | Focus | Steps | Delivers | Readiness Milestone |
| :--- | :--- | :--- | :--- | :--- |
| **Sprint 1** | Zero-Prerequisite Quick Wins | `S1.1` – `S1.3` | `privacy-analytics`, `consent-compliance`, `i18n-locale-router` | **1p -> 100%** (10p -> 79%) |
| **Sprint 2** | Core PHP 8.1+ Runtime Foundations | `S2.1` – `S2.3` | All 6 `php-src` runtime hooks & capabilities | Unblocks all P0/P1/P2 scale plugins |
| **Sprint 3** | P0 Discovery, Search & Content Scale | `S3.1` – `S3.3` | `sitemap-seo-suite`, `site-search-index`, `content-collections-cms` | **100p -> 83%** · **1,000p+ -> 79%** |
| **Sprint 4** | WebApp Auth, Commerce & Scale Caching | `S4.1` – `S4.3` | `webapp-auth-gate`, `commerce-checkout-bridge`, `cache-warmer-edge` | **10p -> 97%** · **100p -> 93%** · **1,000p+ -> 94%** |
| **Sprint 5** | Community, Advanced Forms & Starter Kits | `S5.1` – `S5.3` | `community-comments-feedback`, `forms-attachments-captcha`, 100p/1,000p samples | **100% across 1p, 10p, 100p, 1,000p+** |

Dependency chain:
- `S1.1`, `S1.2`, `S1.3` -> independent (start immediately in any order)
- `S2.1` -> `S2.2` -> `S2.3` (sequential core PHP foundation)
- `S3.1` depends on `S2.1`; `S3.2` and `S3.3` depend on `S2.2`
- `S4.1`, `S4.2`, `S4.3` depend on `S2.2` + `S2.3`
- `S5.1` depends on `S2.2`; `S5.2` depends on `S2.3`; `S5.3` reconciles everything at the end

---

## 3. Sprint 1 · Zero-Prerequisite Quick Wins (1 -> 10p Immediate Lift)

### S1.1 · Build `privacy-analytics` Plugin (P0 · 1 Turn · 4 Files)
- **Depends on**: None
- **Target files**: `lib/plugins/privacyAnalyticsPlugin.ts`, `lib/examplePlugins.ts`, `lib/examplePlugins.test.ts`, `lib/scalingUseCases.ts`
- **Definition of Done**:
  - [ ] Manifest passes `validatePluginManifest()` with 0 errors (`schema_version: "1.0"`).
  - [ ] Deferred cookieless beacon JS `< 1.5 KB` preserves `0 ms` Apache `PublicPageCache` hits.
  - [ ] `POST /_plugins/privacy-analytics/collect` caps payloads `<= 2 KB`, skips crawlers when enabled, and aggregates daily non-PII KV counters.
  - [ ] MCP tools `plugin_privacy_analytics_summary` and `plugin_privacy_analytics_prune` pass unit tests.
- **Verify**: `npx --yes tsx --test lib/examplePlugins.test.ts lib/pluginManifest.test.ts && npm run lint && npm run build`
- **Google AI Studio Prompt**:
```text
Implement Sprint Step S1.1 from docs/scaling-use-cases/PLUGIN_BLUEPRINTS.md: build the `privacy-analytics` built-in plugin.
Requirements:
1. Create lib/plugins/privacyAnalyticsPlugin.ts exporting an ExamplePluginDefinition matching the exact Manifest v1.0 schema in lib/scalingUseCases.ts for `privacy-analytics`.
2. Write complete PHP 8.1+ `plugin.php` code using existing PluginContext APIs (front_site.html_filter beacon injection < 1.5 KB, public POST /collect with 2 KB cap + daily salted non-PII counters in plugin_kv, admin GET /summary, and MCP tools `plugin_privacy_analytics_summary` & `plugin_privacy_analytics_prune`).
3. Register it in lib/examplePlugins.ts so it can be downloaded/installed directly from the Plugins Panel.
4. Add unit tests in lib/examplePlugins.test.ts verifying manifest validity, ZIP packaging, and required PHP handlers.
Verify with: npx --yes tsx --test lib/examplePlugins.test.ts && npm run lint && npm run build.
```

### S1.2 · Build `consent-compliance` Plugin (P1 · 1 Turn · 4 Files)
- **Depends on**: None
- **Target files**: `lib/plugins/consentCompliancePlugin.ts`, `lib/examplePlugins.ts`, `lib/examplePlugins.test.ts`, `lib/scalingUseCases.ts`
- **Definition of Done**:
  - [ ] Accessible banner + script gate for `<script type="text/plain" data-consent-category="...">`.
  - [ ] All configured strings escaped against XSS; first-party `SameSite=Lax` cookie.
  - [ ] Public `POST /receipt` and admin-only `GET /stats` + MCP tool `plugin_consent_compliance_summary`.
- **Verify**: `npx --yes tsx --test lib/examplePlugins.test.ts lib/pluginManifest.test.ts && npm run lint && npm run build`
- **Google AI Studio Prompt**:
```text
Implement Sprint Step S1.2 from docs/scaling-use-cases/PLUGIN_BLUEPRINTS.md: build the `consent-compliance` built-in plugin.
Requirements:
1. Create lib/plugins/consentCompliancePlugin.ts matching the validated Manifest v1.0 spec for `consent-compliance`.
2. Implement PHP 8.1+ `plugin.php` with front_site.html_filter injection (zero-dependency accessible banner + script-gate activating data-consent-category scripts only after explicit opt-in), public POST /receipt, admin GET /stats, and MCP tool `plugin_consent_compliance_summary`.
3. Ensure all user-configured policy strings and URLs are escaped with htmlspecialchars(ENT_QUOTES | ENT_SUBSTITUTE, "UTF-8").
4. Export in lib/examplePlugins.ts and extend lib/examplePlugins.test.ts.
Verify with: npx --yes tsx --test lib/examplePlugins.test.ts && npm run lint && npm run build.
```

### S1.3 · Build `i18n-locale-router` Plugin (P1 · 1 Turn · 4 Files)
- **Depends on**: None
- **Target files**: `lib/plugins/i18nLocaleRouterPlugin.ts`, `lib/examplePlugins.ts`, `lib/examplePlugins.test.ts`, `lib/scalingUseCases.ts`
- **Definition of Done**:
  - [ ] Strict BCP-47 locale allowlist prevents open redirects.
  - [ ] Emits `Vary: Accept-Language, Cookie` via `http.response_headers`.
  - [ ] Injects `<link rel="alternate" hreflang="...">` + `x-default` via `front_site.html_filter`.
- **Verify**: `npx --yes tsx --test lib/examplePlugins.test.ts lib/pluginManifest.test.ts && npm run lint && npm run build`
- **Google AI Studio Prompt**:
```text
Implement Sprint Step S1.3 from docs/scaling-use-cases/PLUGIN_BLUEPRINTS.md: build the `i18n-locale-router` built-in plugin.
Requirements:
1. Create lib/plugins/i18nLocaleRouterPlugin.ts matching the Manifest v1.0 spec for `i18n-locale-router`.
2. Implement PHP 8.1+ `plugin.php` handling front_site.before_render (302 redirect from "/" to "/<locale>/" based on cookie or Accept-Language with strict allowlist), http.response_headers (Vary: Accept-Language, Cookie), front_site.html_filter (hreflang + x-default injection), and MCP tool `plugin_i18n_locale_router_config`.
3. Register in lib/examplePlugins.ts and add unit tests in lib/examplePlugins.test.ts.
Verify with: npx --yes tsx --test lib/examplePlugins.test.ts && npm run lint && npm run build.
```

---

## 4. Sprint 2 · Core PHP 8.1+ Runtime Foundations

### S2.1 · Add SEO/404 Hooks & Read-Only ZIP Route Manifest (P0 · 1 Turn · 6 Files)
- **Depends on**: None
- **Target files**: `php-src/src/SeoControl.php`, `php-src/src/Domains/ZipSiteHandler.php`, `php-src/src/FrontController.php`, `php-src/src/Plugins/PluginManifestValidator.php`, `php-src/src/Plugins/PluginContext.php`, `lib/pluginManifest.ts`
- **Definition of Done**:
  - [ ] Hooks `seo.sitemap_urls`, `seo.robots_txt`, `front_site.not_found` and capability `domain_zip_manifest` synced between PHP and TS validators.
  - [ ] `SeoControl::buildSitemapXml()` merges plugin URLs cleanly while preserving default `/` output.
  - [ ] `ZipSiteHandler` serves branded `/404.html` or dispatches `front_site.not_found` with HTTP `404`.
  - [ ] `$ctx->listDomainRoutes($host)` enumerates servable `*.html` paths read-only.
- **Verify**: `npx --yes tsx --test lib/pluginManifest.test.ts lib/scalingUseCases.test.ts && npm run lint && npm run build`

### S2.2 · Add Per-Plugin SQLite FTS5 (`storage_sqlite`) & Granular `cache_purge_path` (P0 · 1 Turn · 5 Files)
- **Depends on**: `S2.1`
- **Target files**: `php-src/src/Plugins/PluginStore.php`, `php-src/src/Plugins/PluginContext.php`, `php-src/src/Cache/PublicPageCache.php`, `php-src/src/Plugins/PluginManifestValidator.php`, `lib/pluginManifest.ts`
- **Definition of Done**:
  - [ ] `$ctx->getSqlite()` opens `storage/plugins/data/<slug>.sqlite` in IONOS-safe `DELETE` journal mode.
  - [ ] `PublicPageCache::purgePath()` and `purgePrefix()` invalidate single routes without full-domain cache wipes.
  - [ ] Plugin uninstall removes plugin SQLite file when `purge_data` is set.
- **Verify**: `npx --yes tsx --test lib/pluginManifest.test.ts lib/scalingUseCases.test.ts && npm run lint && npm run build`

### S2.3 · Add `cron.tick`, `form.before_submit`, Delegated Mail & Outbound HTTP/Secrets (P1 · 1 Turn · 6 Files)
- **Depends on**: `S2.2`
- **Target files**: `php-src/bin/cron.php`, `php-src/src/Forms/FormRuntimeHandler.php`, `php-src/src/Plugins/PluginContext.php`, `php-src/src/Plugins/PluginManifestValidator.php`, `php-src/config/config.example.php`, `lib/pluginManifest.ts`
- **Definition of Done**:
  - [ ] `bin/cron.php plugin_cron` dispatches `cron.tick` inside circuit-breaker boundaries.
  - [ ] `FormRuntimeHandler` dispatches `form.before_submit` before SQLite writes and honors veto responses.
  - [ ] `$ctx->sendMail()`, `$ctx->httpRequest()` (SSRF-guarded via `ProxySecurityGuard`), and `$ctx->getSecret($alias)` bound to `config.php`.
- **Verify**: `npx --yes tsx --test lib/pluginManifest.test.ts lib/scalingUseCases.test.ts && npm run lint && npm run build`

---

## 5. Sprint 3 · P0 Discovery, Search & Content Scale (10 -> 1,000p+)

- **`S3.1` · `sitemap-seo-suite`** *(depends on `S2.1`)*: Auto-discovers `site.zip` routes on `domain.published`, emits sharded XML sitemaps (`ENT_XML1`), injects canonical/OG/JSON-LD, and serves branded `404.html`.
- **`S3.2` · `site-search-index`** *(depends on `S2.2`)*: SQLite FTS5 BM25 full-text & faceted search API (`GET /query`, `POST /reindex`) + optional Ctrl+K palette modal.
- **`S3.3` · `content-collections-cms`** *(depends on `S2.2`)*: SQLite Markdown/JSON content collections, paginated archives, `/rss.xml` + `/atom.xml` feeds, and selective single-URL cache purge on publish.

---

## 6. Sprint 4 · WebApp Auth, Commerce & Scale Caching

- **`S4.1` · `webapp-auth-gate`** *(depends on `S2.2`, `S2.3`)*: End-user signup/login (`password_hash` + magic links via `$ctx->sendMail()`), signed `HttpOnly` `SameSite=Lax` cookies, brute-force lockouts, and RBAC route prefixes with `Cache-Control: private, no-store`.
- **`S4.2` · `commerce-checkout-bridge`** *(depends on `S2.2`, `S2.3`)*: Server-side Stripe/Lemon Squeezy/Paddle checkout sessions (`$ctx->httpRequest()` + `$ctx->getSecret()`), raw-body HMAC webhook verification (`hash_equals()`), and idempotent SQLite order/entitlement ledger.
- **`S4.3` · `cache-warmer-edge`** *(depends on `S2.2`, `S2.3`)*: Per-path `Cache-Control` / `stale-while-revalidate` / immutable asset rules plus bounded `cron.tick` & post-deploy hot-route pre-warming.

---

## 7. Sprint 5 · Community, Advanced Forms & High-Scale Starter Kits

- **`S5.1` · `community-comments-feedback`** *(depends on `S2.2`)*: Cache-safe Light-DOM widget (`GET /widget.js`), moderated page comments, docs helpfulness ratings, upvotes, and MCP moderation queue.
- **`S5.2` · `forms-attachments-captcha`** *(depends on `S2.3`)*: `finfo` MIME-verified private file uploads outside public webroot + Turnstile/hCaptcha challenge enforcement via `form.before_submit`.
- **`S5.3` · High-Scale Sample Kits & 100% Readiness Audit** *(depends on all prior plugin steps)*: Adds `editorial-docs-hub` (100p) and `programmatic-directory-kit` (1,000p+) to `lib/sampleSites.ts`, reconciles `lib/scalingUseCases.ts` to 100% readiness across all 4 tiers, and runs full test/build verification.

---

## Further Reading

- [`README.md`](./README.md) — 1 -> 10 -> 100 -> 1,000+ pages scaling architecture & 24-use-case audit
- [`PLUGIN_BLUEPRINTS.md`](./PLUGIN_BLUEPRINTS.md) — Full Manifest v1.0 JSON schemas & runtime specs for all 11 missing plugins
- Source of truth & interactive prompts: `/lib/agileImplementationPlan.ts` and `/scaling-docs`
