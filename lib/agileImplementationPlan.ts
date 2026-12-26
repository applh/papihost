import {
  CORE_RUNTIME_GAPS,
  MISSING_PLUGINS,
  SCALE_TIERS,
  SCALING_USE_CASES,
  type ScaleTierId,
} from './scalingUseCases';

export type AgileStepTrack = 'plugin' | 'core_php' | 'samples_qa';

export type AgileSprintId = 'sprint-1' | 'sprint-2' | 'sprint-3' | 'sprint-4' | 'sprint-5';

export interface AgileStep {
  id: string;
  sprintId: AgileSprintId;
  order: number;
  title: string;
  track: AgileStepTrack;
  priority: 'P0' | 'P1' | 'P2';
  turnBudget: string;
  estimatedFiles: number;
  summary: string;
  dependsOn: string[];
  targetFiles: string[];
  deliversPluginSlugs: string[];
  resolvesCoreGapIds: string[];
  resolvesUseCaseIds: string[];
  acceptanceCriteria: string[];
  verificationCommand: string;
  aiStudioPrompt: string;
}

export interface AgileSprint {
  id: AgileSprintId;
  number: number;
  name: string;
  goal: string;
  targetOutcome: string;
  aiStudioStrategy: string;
  steps: AgileStep[];
}

export interface AgilePlanFilterOptions {
  sprintId?: AgileSprintId | 'all';
  track?: AgileStepTrack | 'all';
  priority?: 'P0' | 'P1' | 'P2' | 'all';
  query?: string;
}

export interface ProjectedTierReadiness {
  tierId: ScaleTierId;
  pageCountLabel: string;
  baselinePercent: number;
  projectedPercent: number;
  resolvedUseCasesCount: number;
  totalUseCasesCount: number;
}

export interface AgilePlanProgressSummary {
  totalSteps: number;
  completedSteps: number;
  completionPercent: number;
  remainingSteps: number;
  unlockedPluginSlugs: string[];
  totalMissingPlugins: number;
  resolvedCoreGapIds: string[];
  totalCoreGaps: number;
  projectedTiers: ProjectedTierReadiness[];
}

export interface AiStudioPlaybookRule {
  id: string;
  title: string;
  detail: string;
}

export const AGILE_TRACK_LABELS: Record<AgileStepTrack, string> = {
  plugin: 'Plugin Slice',
  core_php: 'Core PHP Runtime',
  samples_qa: 'Samples & Scale QA',
};

export const AI_STUDIO_PLAYBOOK_RULES: AiStudioPlaybookRule[] = [
  {
    id: 'one-step-per-turn',
    title: 'One Atomic Step = One AI Studio Turn',
    detail:
      'Execute a single step ID (2–6 files) per prompt instead of asking for multiple plugins at once. This keeps token context focused, avoids partial edits, and makes every turn rollback-safe.',
  },
  {
    id: 'ground-in-blueprints',
    title: 'Anchor Prompts to Repo Specs & Schemas',
    detail:
      'Every prompt below references docs/scaling-use-cases/PLUGIN_BLUEPRINTS.md and lib/pluginManifest.ts so generated manifests stay 100% compliant with Plugin Manifest v1.0.',
  },
  {
    id: 'dual-runtime-checks',
    title: 'Enforce Dual TypeScript + PHP Gates',
    detail:
      'Finish every turn with npx --yes tsx --test, npm run lint, npm run build, and PHP syntax checks (php -l on edited php-src files when available) before advancing to the next step.',
  },
  {
    id: 'quick-wins-first',
    title: 'Ship Zero-Prerequisite Plugins Before Core PHP Changes',
    detail:
      'Sprint 1 ships 3 production plugins on the existing Manifest v1.0 runtime immediately—raising 1-page readiness to 100% before touching core php-src hooks in Sprint 2.',
  },
  {
    id: 'backwards-compat-contract',
    title: 'Keep Core PHP Extensions Strictly Additive',
    detail:
      'All Sprint 2 runtime upgrades (storage_sqlite, seo.sitemap_urls, front_site.not_found, cron.tick, cache_purge_path, form.before_submit) preserve 100% compatibility with existing plugins and IONOS shared hosting.',
  },
];

export const AGILE_SPRINTS: AgileSprint[] = [
  {
    id: 'sprint-1',
    number: 1,
    name: 'Sprint 1 · Zero-Prerequisite Quick Wins',
    goal: 'Deliver immediate value for 1–10+ page sites using only existing Plugin Manifest v1.0 hooks—zero core PHP changes required.',
    targetOutcome:
      'Raises 1-Page readiness from 80% to 100% and ships 3 installable example plugins with tests.',
    aiStudioStrategy:
      'Each step creates one self-contained plugin definition in lib/examplePlugins.ts (or modular plugin file imported there) plus a node:test suite validating its manifest and generated PHP.',
    steps: [
      {
        id: 'S1.1',
        sprintId: 'sprint-1',
        order: 1,
        title: 'Build `privacy-analytics` Plugin (Cookieless Telemetry & 404 Monitor)',
        track: 'plugin',
        priority: 'P0',
        turnBudget: '1 AI Studio turn',
        estimatedFiles: 4,
        summary:
          'Implement the cookieless beacon, POST /collect rollup endpoint, admin /summary API, and MCP tools using existing front_site.html_filter + plugin_kv storage.',
        dependsOn: [],
        targetFiles: [
          'lib/plugins/privacyAnalyticsPlugin.ts',
          'lib/examplePlugins.ts',
          'lib/examplePlugins.test.ts',
          'lib/scalingUseCases.ts',
        ],
        deliversPluginSlugs: ['privacy-analytics'],
        resolvesCoreGapIds: [],
        resolvesUseCaseIds: ['privacy-analytics-telemetry'],
        acceptanceCriteria: [
          'Manifest passes validatePluginManifest() with 0 errors and schema_version "1.0".',
          'Beacon JS is < 1.5 KB, deferred, cookieless, and preserves 0 ms Apache PublicPageCache hits.',
          'POST /_plugins/privacy-analytics/collect validates payload <= 2 KB, filters bots when configured, and rolls up daily KV counters.',
          'MCP tools plugin_privacy_analytics_summary and plugin_privacy_analytics_prune are registered and tested.',
        ],
        verificationCommand:
          'npx --yes tsx --test lib/examplePlugins.test.ts lib/pluginManifest.test.ts && npm run lint && npm run build',
        aiStudioPrompt: [
          'Implement Sprint Step S1.1 from docs/scaling-use-cases/PLUGIN_BLUEPRINTS.md: build the `privacy-analytics` built-in plugin.',
          'Requirements:',
          '1. Create lib/plugins/privacyAnalyticsPlugin.ts exporting an ExamplePluginDefinition matching the exact Manifest v1.0 schema in lib/scalingUseCases.ts for `privacy-analytics`.',
          '2. Write complete PHP 8.1+ `plugin.php` code using existing PluginContext APIs (front_site.html_filter beacon injection < 1.5 KB, public POST /collect with 2 KB cap + daily salted non-PII counters in plugin_kv, admin GET /summary, and MCP tools `plugin_privacy_analytics_summary` & `plugin_privacy_analytics_prune`).',
          '3. Register it in lib/examplePlugins.ts so it can be downloaded/installed directly from the Plugins Panel.',
          '4. Add unit tests in lib/examplePlugins.test.ts verifying manifest validity, ZIP packaging, and required PHP handlers.',
          'Verify with: npx --yes tsx --test lib/examplePlugins.test.ts && npm run lint && npm run build.',
        ].join('\n'),
      },
      {
        id: 'S1.2',
        sprintId: 'sprint-1',
        order: 2,
        title: 'Build `consent-compliance` Plugin (GDPR Banner & Script Gate)',
        track: 'plugin',
        priority: 'P1',
        turnBudget: '1 AI Studio turn',
        estimatedFiles: 4,
        summary:
          'Implement the zero-dependency GDPR/ePrivacy consent bar, category-based third-party script gate, and anonymized opt-in receipt logger.',
        dependsOn: [],
        targetFiles: [
          'lib/plugins/consentCompliancePlugin.ts',
          'lib/examplePlugins.ts',
          'lib/examplePlugins.test.ts',
          'lib/scalingUseCases.ts',
        ],
        deliversPluginSlugs: ['consent-compliance'],
        resolvesCoreGapIds: [],
        resolvesUseCaseIds: ['gdpr-consent-compliance'],
        acceptanceCriteria: [
          'Injects lightweight accessible banner + script gate for <script type="text/plain" data-consent-category="..."> tags.',
          'Escapes all banner strings against XSS and sets SameSite=Lax first-party consent preference cookies.',
          'POST /_plugins/consent-compliance/receipt records versioned anonymous consent totals; GET /stats is admin-only.',
          'Manifest v1.0 and ZIP packaging pass unit tests.',
        ],
        verificationCommand:
          'npx --yes tsx --test lib/examplePlugins.test.ts lib/pluginManifest.test.ts && npm run lint && npm run build',
        aiStudioPrompt: [
          'Implement Sprint Step S1.2 from docs/scaling-use-cases/PLUGIN_BLUEPRINTS.md: build the `consent-compliance` built-in plugin.',
          'Requirements:',
          '1. Create lib/plugins/consentCompliancePlugin.ts matching the validated Manifest v1.0 spec for `consent-compliance`.',
          '2. Implement PHP 8.1+ `plugin.php` with front_site.html_filter injection (zero-dependency accessible banner + script-gate activating data-consent-category scripts only after explicit opt-in), public POST /receipt, admin GET /stats, and MCP tool `plugin_consent_compliance_summary`.',
          '3. Ensure all user-configured policy strings and URLs are escaped with htmlspecialchars(ENT_QUOTES | ENT_SUBSTITUTE, "UTF-8").',
          '4. Export in lib/examplePlugins.ts and extend lib/examplePlugins.test.ts.',
          'Verify with: npx --yes tsx --test lib/examplePlugins.test.ts && npm run lint && npm run build.',
        ].join('\n'),
      },
      {
        id: 'S1.3',
        sprintId: 'sprint-1',
        order: 3,
        title: 'Build `i18n-locale-router` Plugin (Accept-Language & Hreflang)',
        track: 'plugin',
        priority: 'P1',
        turnBudget: '1 AI Studio turn',
        estimatedFiles: 4,
        summary:
          'Implement BCP-47 locale negotiation on root routes, Vary headers, language preference cookies, and automatic <link rel="alternate" hreflang> head injection.',
        dependsOn: [],
        targetFiles: [
          'lib/plugins/i18nLocaleRouterPlugin.ts',
          'lib/examplePlugins.ts',
          'lib/examplePlugins.test.ts',
          'lib/scalingUseCases.ts',
        ],
        deliversPluginSlugs: ['i18n-locale-router'],
        resolvesCoreGapIds: [],
        resolvesUseCaseIds: ['i18n-localization-hreflang'],
        acceptanceCriteria: [
          'Strictly allowlists configured BCP-47 locale codes to prevent open redirects or path traversal.',
          'Emits Vary: Accept-Language, Cookie via http.response_headers to prevent cache poisoning.',
          'Injects valid <link rel="alternate" hreflang="..."> + x-default tags via front_site.html_filter.',
          'Exposes read-only MCP tool plugin_i18n_locale_router_config.',
        ],
        verificationCommand:
          'npx --yes tsx --test lib/examplePlugins.test.ts lib/pluginManifest.test.ts && npm run lint && npm run build',
        aiStudioPrompt: [
          'Implement Sprint Step S1.3 from docs/scaling-use-cases/PLUGIN_BLUEPRINTS.md: build the `i18n-locale-router` built-in plugin.',
          'Requirements:',
          '1. Create lib/plugins/i18nLocaleRouterPlugin.ts matching the Manifest v1.0 spec for `i18n-locale-router`.',
          '2. Implement PHP 8.1+ `plugin.php` handling front_site.before_render (302 redirect from "/" to "/<locale>/" based on cookie or Accept-Language with strict allowlist), http.response_headers (Vary: Accept-Language, Cookie), front_site.html_filter (hreflang + x-default injection), and MCP tool `plugin_i18n_locale_router_config`.',
          '3. Register in lib/examplePlugins.ts and add unit tests in lib/examplePlugins.test.ts.',
          'Verify with: npx --yes tsx --test lib/examplePlugins.test.ts && npm run lint && npm run build.',
        ].join('\n'),
      },
    ],
  },
  {
    id: 'sprint-2',
    number: 2,
    name: 'Sprint 2 · Core PHP 8.1+ Runtime Foundations',
    goal: 'Add the 6 strictly additive hooks, storage primitives, and capabilities in php-src + lib/pluginManifest.ts that unblock 100–1,000+ page scale.',
    targetOutcome:
      'Resolves all 6 core PHP runtime gaps while keeping 100% backwards compatibility with Manifest v1.0 plugins and IONOS shared hosting limits.',
    aiStudioStrategy:
      'Keep each PHP engine upgrade tightly scoped to 2 related primitives per turn so FrontController, PluginContext, and PluginManifestValidator stay clean and verifiable.',
    steps: [
      {
        id: 'S2.1',
        sprintId: 'sprint-2',
        order: 4,
        title: 'Add SEO/404 Hooks & Read-Only ZIP Route Manifest in Core PHP',
        track: 'core_php',
        priority: 'P0',
        turnBudget: '1 AI Studio turn',
        estimatedFiles: 6,
        summary:
          'Extend SeoControl, ZipSiteHandler, FrontController, and PluginContext with `seo.sitemap_urls`, `seo.robots_txt`, `front_site.not_found`, and read-only `domain_zip_manifest`.',
        dependsOn: [],
        targetFiles: [
          'php-src/src/SeoControl.php',
          'php-src/src/Domains/ZipSiteHandler.php',
          'php-src/src/FrontController.php',
          'php-src/src/Plugins/PluginManifestValidator.php',
          'php-src/src/Plugins/PluginContext.php',
          'lib/pluginManifest.ts',
        ],
        deliversPluginSlugs: [],
        resolvesCoreGapIds: ['core-seo-404-hooks'],
        resolvesUseCaseIds: [],
        acceptanceCriteria: [
          'ALLOWED_PLUGIN_HOOKS includes seo.sitemap_urls, seo.robots_txt, and front_site.not_found in both PHP and lib/pluginManifest.ts.',
          'SeoControl::buildSitemapXml() merges plugin-supplied URL entries cleanly and falls back to root "/" when no plugins subscribe.',
          'ZipSiteHandler checks for branded 404.html or dispatches front_site.not_found with HTTP 404 status before falling back to plain text.',
          'PluginContext::listDomainRoutes($host) enumerates servable *.html paths inside site.zip only when `domain_zip_manifest` capability is granted.',
        ],
        verificationCommand:
          'npx --yes tsx --test lib/pluginManifest.test.ts lib/scalingUseCases.test.ts && npm run lint && npm run build',
        aiStudioPrompt: [
          'Implement Sprint Step S2.1: add core PHP SEO/404 hooks and read-only ZIP manifest listing as specified in docs/scaling-use-cases/PLUGIN_BLUEPRINTS.md.',
          'Scope (strictly additive & backwards-compatible):',
          '1. Update php-src/src/Plugins/PluginManifestValidator.php and lib/pluginManifest.ts to allow hooks `seo.sitemap_urls`, `seo.robots_txt`, `front_site.not_found`, and capability `domain_zip_manifest`.',
          '2. Update php-src/src/SeoControl.php so buildSitemapXml() and buildRobotsTxt() dispatch those hooks via PluginRuntime while preserving existing root "/" output by default.',
          '3. Update php-src/src/Domains/ZipSiteHandler.php & FrontController.php so 404 misses dispatch `front_site.not_found` (or serve archive `/404.html`) with proper 404 status.',
          '4. Add capability-gated `$ctx->listDomainRoutes(string $host): array` in php-src/src/Plugins/PluginContext.php.',
          '5. Update lib/pluginManifest.test.ts to cover the new hooks and capability.',
          'Verify with: npx --yes tsx --test lib/pluginManifest.test.ts && npm run lint && npm run build.',
        ].join('\n'),
      },
      {
        id: 'S2.2',
        sprintId: 'sprint-2',
        order: 5,
        title: 'Add Per-Plugin SQLite FTS5 (`storage_sqlite`) & Granular `cache_purge_path`',
        track: 'core_php',
        priority: 'P0',
        turnBudget: '1 AI Studio turn',
        estimatedFiles: 5,
        summary:
          'Expose sandboxed per-plugin SQLite PDO handles (`storage/plugins/data/<slug>.sqlite`, DELETE journal mode) and single-URI / prefix invalidation in PublicPageCache.',
        dependsOn: ['S2.1'],
        targetFiles: [
          'php-src/src/Plugins/PluginStore.php',
          'php-src/src/Plugins/PluginContext.php',
          'php-src/src/Cache/PublicPageCache.php',
          'php-src/src/Plugins/PluginManifestValidator.php',
          'lib/pluginManifest.ts',
        ],
        deliversPluginSlugs: [],
        resolvesCoreGapIds: ['core-storage-sqlite', 'core-zip-manifest-cache-api'],
        resolvesUseCaseIds: [],
        acceptanceCriteria: [
          'Capability `storage_sqlite` opens an isolated SQLite DB at storage/plugins/data/<slug>.sqlite with PRAGMA journal_mode=DELETE, foreign_keys=ON, busy_timeout=5000.',
          'Capability `cache_purge_path` exposes $ctx->purgePublicCachePath($host, $uriPath) and $ctx->purgePublicCachePrefix($host, $prefix) safely confined inside the domain cache directory.',
          'Plugin uninstall automatically cleans up storage/plugins/data/<slug>.sqlite when purge_data is enabled.',
          'PHP and TypeScript manifest validators stay synchronized.',
        ],
        verificationCommand:
          'npx --yes tsx --test lib/pluginManifest.test.ts lib/scalingUseCases.test.ts && npm run lint && npm run build',
        aiStudioPrompt: [
          'Implement Sprint Step S2.2: add sandboxed per-plugin SQLite (`storage_sqlite`) and granular cache invalidation (`cache_purge_path`).',
          'Scope:',
          '1. Register capabilities `storage_sqlite` and `cache_purge_path` in php-src/src/Plugins/PluginManifestValidator.php and lib/pluginManifest.ts.',
          '2. Add `$ctx->getSqlite(): \\PDO` in php-src/src/Plugins/PluginContext.php creating an isolated `storage/plugins/data/<slug>.sqlite` database configured with IONOS-safe `PRAGMA journal_mode=DELETE`, `busy_timeout=5000`, and strict slug path confinement.',
          '3. Add `purgePath(string $host, string $uriPath): int` and `purgePrefix(string $host, string $prefix): int` in php-src/src/Cache/PublicPageCache.php and expose via `$ctx->purgePublicCachePath(...)`.',
          '4. Update lib/pluginManifest.test.ts with coverage for both capabilities.',
          'Verify with: npx --yes tsx --test lib/pluginManifest.test.ts && npm run lint && npm run build.',
        ].join('\n'),
      },
      {
        id: 'S2.3',
        sprintId: 'sprint-2',
        order: 6,
        title: 'Add `cron.tick`, `form.before_submit`, Delegated Mail & Outbound HTTP/Secrets',
        track: 'core_php',
        priority: 'P1',
        turnBudget: '1 AI Studio turn',
        estimatedFiles: 6,
        summary:
          'Complete the remaining core PHP primitives: scheduled plugin cron job, pre-submit form veto hook, delegated MailService, SSRF-guarded outbound HTTP, and named secret refs.',
        dependsOn: ['S2.2'],
        targetFiles: [
          'php-src/bin/cron.php',
          'php-src/src/Forms/FormRuntimeHandler.php',
          'php-src/src/Plugins/PluginContext.php',
          'php-src/src/Plugins/PluginManifestValidator.php',
          'php-src/config/config.example.php',
          'lib/pluginManifest.ts',
        ],
        deliversPluginSlugs: [],
        resolvesCoreGapIds: [
          'core-cron-hook',
          'core-mail-outbound-secrets',
          'core-form-veto-hook',
        ],
        resolvesUseCaseIds: [],
        acceptanceCriteria: [
          'bin/cron.php supports allowlisted `plugin_cron` job dispatching `cron.tick` inside per-plugin Throwable circuit-breaker boundaries.',
          'FormRuntimeHandler dispatches `form.before_submit` before SQLite persistence and rejects submissions when a plugin returns an error veto.',
          'PluginContext exposes capability-gated `$ctx->sendMail()`, `$ctx->httpRequest()` (via ProxySecurityGuard SSRF check), and `$ctx->getSecret($alias)` from config.php `plugin_secrets`.',
          'config.example.php documents `plugin_secrets` with safe empty placeholders (no hardcoded secrets).',
        ],
        verificationCommand:
          'npx --yes tsx --test lib/pluginManifest.test.ts lib/scalingUseCases.test.ts && npm run lint && npm run build',
        aiStudioPrompt: [
          'Implement Sprint Step S2.3: add `cron.tick`, `form.before_submit`, and capability-gated `mail_send`, `http_outbound`, and `secret_ref` helpers.',
          'Scope:',
          '1. Register hooks `cron.tick` & `form.before_submit` and capabilities `mail_send`, `http_outbound`, `secret_ref` in php-src/src/Plugins/PluginManifestValidator.php and lib/pluginManifest.ts.',
          '2. Add allowlisted `plugin_cron` job in php-src/bin/cron.php dispatching `cron.tick` safely through PluginRuntime.',
          '3. Dispatch `form.before_submit` in php-src/src/Forms/FormRuntimeHandler.php before saving submissions, honoring `{ reject: true, message: string }` responses.',
          '4. Add `$ctx->sendMail()`, `$ctx->httpRequest()` (SSRF-guarded via ProxySecurityGuard), and `$ctx->getSecret($alias)` in PluginContext.php, and document `plugin_secrets` in php-src/config/config.example.php.',
          'Verify with: npx --yes tsx --test lib/pluginManifest.test.ts && npm run lint && npm run build.',
        ].join('\n'),
      },
    ],
  },
  {
    id: 'sprint-3',
    number: 3,
    name: 'Sprint 3 · P0 Discovery, Search & Content Scale (10 -> 1,000p+)',
    goal: 'Eliminate the 3 biggest content and SEO bottlenecks between 10 and 1,000+ pages: multi-page sitemaps, FTS5 search, and SQLite-backed dynamic CMS collections.',
    targetOutcome:
      'Unlocks 100-page blogs, docs portals, and 1,000+ page programmatic SEO directories without monolithic ZIP rebuilds.',
    aiStudioStrategy:
      'Build one P0 plugin per turn directly against the Sprint 2 core APIs and verify every manifest + PHP generator with unit tests.',
    steps: [
      {
        id: 'S3.1',
        sprintId: 'sprint-3',
        order: 7,
        title: 'Build `sitemap-seo-suite` Plugin (Sharded Sitemaps, JSON-LD & 404.html)',
        track: 'plugin',
        priority: 'P0',
        turnBudget: '1 AI Studio turn',
        estimatedFiles: 4,
        summary:
          'Auto-enumerate routes via domain_zip_manifest on domain.published, serve sharded XML sitemaps, inject canonical/OG/JSON-LD tags, and render branded 404.html responses.',
        dependsOn: ['S2.1'],
        targetFiles: [
          'lib/plugins/sitemapSeoSuitePlugin.ts',
          'lib/examplePlugins.ts',
          'lib/examplePlugins.test.ts',
          'lib/scalingUseCases.ts',
        ],
        deliversPluginSlugs: ['sitemap-seo-suite'],
        resolvesCoreGapIds: [],
        resolvesUseCaseIds: ['multi-page-sitemaps-seo', 'custom-404-error-pages'],
        acceptanceCriteria: [
          'Automatically indexes servable HTML paths on domain.published and shards sitemaps once URL count exceeds shard_size.',
          'Escapes all XML values with ENT_XML1 and validates canonical hostnames against the managed domain.',
          'Serves custom 404.html on front_site.not_found with HTTP 404 status.',
          'Exposes MCP tools plugin_sitemap_seo_suite_inspect and plugin_sitemap_seo_suite_register_urls.',
        ],
        verificationCommand:
          'npx --yes tsx --test lib/examplePlugins.test.ts lib/scalingUseCases.test.ts && npm run lint && npm run build',
        aiStudioPrompt: [
          'Implement Sprint Step S3.1 from docs/scaling-use-cases/PLUGIN_BLUEPRINTS.md: build the `sitemap-seo-suite` plugin.',
          'Requirements:',
          '1. Create lib/plugins/sitemapSeoSuitePlugin.ts matching the `sitemap-seo-suite` blueprint (using Sprint 2 hooks `seo.sitemap_urls`, `front_site.not_found`, and capability `domain_zip_manifest`).',
          '2. Implement XML sitemap sharding (ENT_XML1 escaping), canonical + OpenGraph + JSON-LD head injection via front_site.html_filter, branded `/404.html` rendering, and MCP tools.',
          '3. Register in lib/examplePlugins.ts and add unit tests in lib/examplePlugins.test.ts.',
          'Verify with: npx --yes tsx --test lib/examplePlugins.test.ts && npm run lint && npm run build.',
        ].join('\n'),
      },
      {
        id: 'S3.2',
        sprintId: 'sprint-3',
        order: 8,
        title: 'Build `site-search-index` Plugin (SQLite FTS5 Search & Ctrl+K Palette)',
        track: 'plugin',
        priority: 'P0',
        turnBudget: '1 AI Studio turn',
        estimatedFiles: 4,
        summary:
          'Create an FTS5 BM25 full-text and faceted search engine with public GET /query API, auto-reindexing on publish, and an optional lightweight Ctrl+K dialog.',
        dependsOn: ['S2.2'],
        targetFiles: [
          'lib/plugins/siteSearchIndexPlugin.ts',
          'lib/examplePlugins.ts',
          'lib/examplePlugins.test.ts',
          'lib/scalingUseCases.ts',
        ],
        deliversPluginSlugs: ['site-search-index'],
        resolvesCoreGapIds: [],
        resolvesUseCaseIds: ['full-text-faceted-search'],
        acceptanceCriteria: [
          'Creates SQLite FTS5 virtual table (with safe LIKE fallback if FTS5 extension is disabled on a shared host).',
          'GET /_plugins/site-search-index/query enforces query <= 120 chars, facet filters, XSS-safe highlighted snippets, and burst rate limits.',
          'Injects accessible Ctrl+K search palette when inject_widget is enabled.',
          'Exposes MCP tools plugin_site_search_index_upsert_docs and plugin_site_search_index_query.',
        ],
        verificationCommand:
          'npx --yes tsx --test lib/examplePlugins.test.ts lib/scalingUseCases.test.ts && npm run lint && npm run build',
        aiStudioPrompt: [
          'Implement Sprint Step S3.2 from docs/scaling-use-cases/PLUGIN_BLUEPRINTS.md: build the `site-search-index` plugin.',
          'Requirements:',
          '1. Create lib/plugins/siteSearchIndexPlugin.ts using `storage_sqlite` (FTS5 BM25 table with automatic fallback if FTS5 is unavailable) and `domain_zip_manifest`.',
          '2. Implement public GET /query (q, category/tag facets, max_results cap, escaped snippets), admin POST /reindex, optional lightweight Ctrl+K modal injection, and MCP tools `plugin_site_search_index_upsert_docs` & `plugin_site_search_index_query`.',
          '3. Register in lib/examplePlugins.ts and add unit tests in lib/examplePlugins.test.ts.',
          'Verify with: npx --yes tsx --test lib/examplePlugins.test.ts && npm run lint && npm run build.',
        ].join('\n'),
      },
      {
        id: 'S3.3',
        sprintId: 'sprint-3',
        order: 9,
        title: 'Build `content-collections-cms` Plugin (SQLite Markdown CMS & RSS/Atom)',
        track: 'plugin',
        priority: 'P0',
        turnBudget: '1 AI Studio turn',
        estimatedFiles: 4,
        summary:
          'Serve templated Markdown/JSON content entries, paginated archives, tag indices, and RSS/Atom feeds from SQLite with selective single-URL cache purge on publish.',
        dependsOn: ['S2.2'],
        targetFiles: [
          'lib/plugins/contentCollectionsCmsPlugin.ts',
          'lib/examplePlugins.ts',
          'lib/examplePlugins.test.ts',
          'lib/scalingUseCases.ts',
        ],
        deliversPluginSlugs: ['content-collections-cms'],
        resolvesCoreGapIds: [],
        resolvesUseCaseIds: ['dynamic-content-collections-cms', 'rss-atom-feeds'],
        acceptanceCriteria: [
          'Stores structured collections (slug, title, status, tags, body_md, published_at) in per-plugin SQLite with indexed pagination.',
          'Sanitizes Markdown-to-HTML output strictly (no raw <script> or inline event handlers).',
          'Emits valid /rss.xml and /atom.xml syndication feeds and calls purgePublicCachePath() on publish.',
          'Exposes MCP tools plugin_content_collections_cms_list and plugin_content_collections_cms_publish.',
        ],
        verificationCommand:
          'npx --yes tsx --test lib/examplePlugins.test.ts lib/scalingUseCases.test.ts && npm run lint && npm run build',
        aiStudioPrompt: [
          'Implement Sprint Step S3.3 from docs/scaling-use-cases/PLUGIN_BLUEPRINTS.md: build the `content-collections-cms` plugin.',
          'Requirements:',
          '1. Create lib/plugins/contentCollectionsCmsPlugin.ts using `storage_sqlite` and `cache_purge_path`.',
          '2. Implement front_site.before_render dynamic routing for configured route_prefix (/blog, /docs), paginated archive rendering, safe Markdown sanitization, /rss.xml + /atom.xml feed generation, and selective cache purge on publish.',
          '3. Expose public GET /items, admin POST /items, and MCP tools `plugin_content_collections_cms_list` & `plugin_content_collections_cms_publish`.',
          '4. Register in lib/examplePlugins.ts and add tests in lib/examplePlugins.test.ts.',
          'Verify with: npx --yes tsx --test lib/examplePlugins.test.ts && npm run lint && npm run build.',
        ].join('\n'),
      },
    ],
  },
  {
    id: 'sprint-4',
    number: 4,
    name: 'Sprint 4 · WebApp Auth, Commerce & Scale Caching',
    goal: 'Unlock interactive SaaS WebApps, gated membership portals, monetized catalogs, and 1,000+ page hot-route caching policies.',
    targetOutcome:
      'Brings 10-page and 100-page WebApps to full production parity with first-party auth, Stripe/Lemon Squeezy/Paddle webhooks, and selective cache warming.',
    aiStudioStrategy:
      'Focus on strict security boundaries per turn: Argon2id/HMAC sessions, raw-body webhook signature checks, and bounded CPU warming budgets.',
    steps: [
      {
        id: 'S4.1',
        sprintId: 'sprint-4',
        order: 10,
        title: 'Build `webapp-auth-gate` Plugin (Front-Site Login, Magic Links & RBAC)',
        track: 'plugin',
        priority: 'P0',
        turnBudget: '1 AI Studio turn',
        estimatedFiles: 4,
        summary:
          'Add end-user signup/login, magic-link sign-in via delegated MailService, signed HttpOnly cookies, brute-force throttling, and role-gated route prefixes.',
        dependsOn: ['S2.2', 'S2.3'],
        targetFiles: [
          'lib/plugins/webappAuthGatePlugin.ts',
          'lib/examplePlugins.ts',
          'lib/examplePlugins.test.ts',
          'lib/scalingUseCases.ts',
        ],
        deliversPluginSlugs: ['webapp-auth-gate'],
        resolvesCoreGapIds: [],
        resolvesUseCaseIds: ['end-user-auth-rbac'],
        acceptanceCriteria: [
          'Hashes passwords with password_hash(PASSWORD_DEFAULT) and verifies signed cookies with hash_equals().',
          'Sets Secure, HttpOnly, SameSite=Lax cookies and Cache-Control: private, no-store on all protected prefixes.',
          'Enforces per-IP and per-email brute-force lockouts stored in per-plugin SQLite.',
          'Exposes /login, /logout, /session, admin /users, and MCP role-management tools.',
        ],
        verificationCommand:
          'npx --yes tsx --test lib/examplePlugins.test.ts lib/scalingUseCases.test.ts && npm run lint && npm run build',
        aiStudioPrompt: [
          'Implement Sprint Step S4.1 from docs/scaling-use-cases/PLUGIN_BLUEPRINTS.md: build the `webapp-auth-gate` plugin.',
          'Requirements:',
          '1. Create lib/plugins/webappAuthGatePlugin.ts using `storage_sqlite` and `mail_send`.',
          '2. Implement front_site.before_render route gating for `protected_prefixes`, http.response_headers (`Cache-Control: private, no-store`), password_hash() + magic-link login via `$ctx->sendMail()`, signed HttpOnly SameSite=Lax cookies, brute-force throttling, and MCP tools `plugin_webapp_auth_gate_list_users` & `plugin_webapp_auth_gate_set_role`.',
          '3. Register in lib/examplePlugins.ts and add unit tests in lib/examplePlugins.test.ts.',
          'Verify with: npx --yes tsx --test lib/examplePlugins.test.ts && npm run lint && npm run build.',
        ].join('\n'),
      },
      {
        id: 'S4.2',
        sprintId: 'sprint-4',
        order: 11,
        title: 'Build `commerce-checkout-bridge` Plugin (Checkout & Verified Webhooks)',
        track: 'plugin',
        priority: 'P1',
        turnBudget: '1 AI Studio turn',
        estimatedFiles: 4,
        summary:
          'Connect static storefronts and SaaS apps to Stripe, Lemon Squeezy, or Paddle with server-side secret_ref lookups, raw-body HMAC verification, and idempotent order ledgers.',
        dependsOn: ['S2.2', 'S2.3'],
        targetFiles: [
          'lib/plugins/commerceCheckoutBridgePlugin.ts',
          'lib/examplePlugins.ts',
          'lib/examplePlugins.test.ts',
          'lib/scalingUseCases.ts',
        ],
        deliversPluginSlugs: ['commerce-checkout-bridge'],
        resolvesCoreGapIds: [],
        resolvesUseCaseIds: ['commerce-payments-webhooks'],
        acceptanceCriteria: [
          'Reads API keys and webhook signing secrets exclusively via $ctx->getSecret() — never from plugin settings JSON or client payloads.',
          'Verifies raw-body HMAC signatures with hash_equals() and deduplicates event IDs in SQLite.',
          'Uses $ctx->httpRequest() allowlisted outbound HTTPS for provider checkout creation.',
          'Exposes MCP tools plugin_commerce_checkout_bridge_orders and plugin_commerce_checkout_bridge_upsert_sku.',
        ],
        verificationCommand:
          'npx --yes tsx --test lib/examplePlugins.test.ts lib/scalingUseCases.test.ts && npm run lint && npm run build',
        aiStudioPrompt: [
          'Implement Sprint Step S4.2 from docs/scaling-use-cases/PLUGIN_BLUEPRINTS.md: build the `commerce-checkout-bridge` plugin.',
          'Requirements:',
          '1. Create lib/plugins/commerceCheckoutBridgePlugin.ts using `storage_sqlite`, `http_outbound`, and `secret_ref`.',
          '2. Implement POST /checkout (SKU lookup -> server-side provider checkout session), POST /webhook (raw-body HMAC signature verification with hash_equals() + idempotency ledger), admin GET /orders, and MCP tools.',
          '3. Never store or log raw payment secrets in settings or SQLite.',
          '4. Register in lib/examplePlugins.ts and add unit tests in lib/examplePlugins.test.ts.',
          'Verify with: npx --yes tsx --test lib/examplePlugins.test.ts && npm run lint && npm run build.',
        ].join('\n'),
      },
      {
        id: 'S4.3',
        sprintId: 'sprint-4',
        order: 12,
        title: 'Build `cache-warmer-edge` Plugin (Path Cache Policies & Hot-Route Warming)',
        track: 'plugin',
        priority: 'P1',
        turnBudget: '1 AI Studio turn',
        estimatedFiles: 4,
        summary:
          'Apply per-path Cache-Control / stale-while-revalidate headers, Link preload hints, selective prefix purge, and bounded cron/post-deploy pre-warming for 1,000+ page sites.',
        dependsOn: ['S2.2', 'S2.3'],
        targetFiles: [
          'lib/plugins/cacheWarmerEdgePlugin.ts',
          'lib/examplePlugins.ts',
          'lib/examplePlugins.test.ts',
          'lib/scalingUseCases.ts',
        ],
        deliversPluginSlugs: ['cache-warmer-edge'],
        resolvesCoreGapIds: [],
        resolvesUseCaseIds: ['selective-cache-warming-policies'],
        acceptanceCriteria: [
          'Applies immutable asset headers vs stale-while-revalidate HTML headers in http.response_headers.',
          'Bounds warming runs strictly to max_warm_routes and the active local domain host (zero SSRF risk).',
          'Supports progressive batch warming across cron.tick runs to stay safely within PHP max_execution_time.',
          'Exposes POST /warm, GET /status, and MCP warming/status tools.',
        ],
        verificationCommand:
          'npx --yes tsx --test lib/examplePlugins.test.ts lib/scalingUseCases.test.ts && npm run lint && npm run build',
        aiStudioPrompt: [
          'Implement Sprint Step S4.3 from docs/scaling-use-cases/PLUGIN_BLUEPRINTS.md: build the `cache-warmer-edge` plugin.',
          'Requirements:',
          '1. Create lib/plugins/cacheWarmerEdgePlugin.ts using `cache_purge_path` and `cron.tick`.',
          '2. Implement http.response_headers policy matching (HTML vs hashed assets), domain.published selective warming queue, bounded batch pre-warmer on `cron.tick` & POST /warm, and MCP tools `plugin_cache_warmer_edge_status` & `plugin_cache_warmer_edge_warm`.',
          '3. Register in lib/examplePlugins.ts and add unit tests in lib/examplePlugins.test.ts.',
          'Verify with: npx --yes tsx --test lib/examplePlugins.test.ts && npm run lint && npm run build.',
        ].join('\n'),
      },
    ],
  },
  {
    id: 'sprint-5',
    number: 5,
    name: 'Sprint 5 · Community, Advanced Forms & High-Scale Starter Kits',
    goal: 'Close the remaining P2 engagement plugins and ship 100-page & 1,000-page sample blueprints so all four scale tiers reach 100% readiness.',
    targetOutcome:
      'All 11 plugins shipped, all 6 core PHP gaps closed, and 100% readiness across 1, 10, 100, and 1,000+ page tiers.',
    aiStudioStrategy:
      'Finish with two compact P2 plugins followed by a final QA & sample-kit turn that reconciles lib/scalingUseCases.ts audit statuses against the newly shipped codebase.',
    steps: [
      {
        id: 'S5.1',
        sprintId: 'sprint-5',
        order: 13,
        title: 'Build `community-comments-feedback` Plugin (Comments, Ratings & Upvotes)',
        track: 'plugin',
        priority: 'P2',
        turnBudget: '1 AI Studio turn',
        estimatedFiles: 4,
        summary:
          'Deliver a cache-safe Light-DOM widget for page comments, documentation helpfulness ratings, and directory upvotes backed by SQLite moderation queues and MCP triage.',
        dependsOn: ['S2.2'],
        targetFiles: [
          'lib/plugins/communityCommentsPlugin.ts',
          'lib/examplePlugins.ts',
          'lib/examplePlugins.test.ts',
          'lib/scalingUseCases.ts',
        ],
        deliversPluginSlugs: ['community-comments-feedback'],
        resolvesCoreGapIds: [],
        resolvesUseCaseIds: ['community-comments-ratings'],
        acceptanceCriteria: [
          'Serves cache-friendly widget JS at /_plugins/community-comments-feedback/widget.js without busting host HTML cache.',
          'Protects POST /submit with honeypot, stateless HMAC token, rate limits, and pre-moderation default toggle.',
          'Escapes all comment text strictly against XSS and stores threads in per-plugin SQLite.',
          'Exposes MCP moderation tools to list and approve/reject pending submissions.',
        ],
        verificationCommand:
          'npx --yes tsx --test lib/examplePlugins.test.ts lib/scalingUseCases.test.ts && npm run lint && npm run build',
        aiStudioPrompt: [
          'Implement Sprint Step S5.1 from docs/scaling-use-cases/PLUGIN_BLUEPRINTS.md: build the `community-comments-feedback` plugin.',
          'Requirements:',
          '1. Create lib/plugins/communityCommentsPlugin.ts using `storage_sqlite`.',
          '2. Implement GET /threads, GET /widget.js (Light-DOM accessible embed), rate-limited + honeypot-protected POST /submit, admin POST /moderate, and MCP tools `plugin_community_comments_feedback_queue` & `plugin_community_comments_feedback_moderate`.',
          '3. Register in lib/examplePlugins.ts and add unit tests in lib/examplePlugins.test.ts.',
          'Verify with: npx --yes tsx --test lib/examplePlugins.test.ts && npm run lint && npm run build.',
        ].join('\n'),
      },
      {
        id: 'S5.2',
        sprintId: 'sprint-5',
        order: 14,
        title: 'Build `forms-attachments-captcha` Plugin (MIME Uploads & Anti-Bot Veto)',
        track: 'plugin',
        priority: 'P2',
        turnBudget: '1 AI Studio turn',
        estimatedFiles: 4,
        summary:
          'Add MIME-sniffed private file uploads (PDF/PNG/JPG) outside webroot and Turnstile/hCaptcha verification via the Sprint 2 `form.before_submit` veto hook.',
        dependsOn: ['S2.3'],
        targetFiles: [
          'lib/plugins/formsAttachmentsCaptchaPlugin.ts',
          'lib/examplePlugins.ts',
          'lib/examplePlugins.test.ts',
          'lib/scalingUseCases.ts',
        ],
        deliversPluginSlugs: ['forms-attachments-captcha'],
        resolvesCoreGapIds: [],
        resolvesUseCaseIds: ['forms-attachments-captcha'],
        acceptanceCriteria: [
          'Validates uploaded files with finfo MIME sniffing (never trusting filename extensions) and stores randomized UUID blobs outside public webroot.',
          'Verifies Turnstile/hCaptcha tokens server-side via $ctx->httpRequest() + $ctx->getSecret() inside `form.before_submit`.',
          'Serves downloads only via authenticated admin route GET /download with Content-Disposition: attachment and nosniff.',
          'Passes manifest v1.0 validation and unit tests.',
        ],
        verificationCommand:
          'npx --yes tsx --test lib/examplePlugins.test.ts lib/scalingUseCases.test.ts && npm run lint && npm run build',
        aiStudioPrompt: [
          'Implement Sprint Step S5.2 from docs/scaling-use-cases/PLUGIN_BLUEPRINTS.md: build the `forms-attachments-captcha` plugin.',
          'Requirements:',
          '1. Create lib/plugins/formsAttachmentsCaptchaPlugin.ts using `form.before_submit`, `http_outbound`, and `secret_ref`.',
          '2. Implement finfo MIME-verified upload intake (POST /upload) writing UUID blobs outside public webroot, admin-only GET /download with X-Content-Type-Options: nosniff, and Turnstile/hCaptcha verification in `form.before_submit`.',
          '3. Register in lib/examplePlugins.ts and add unit tests in lib/examplePlugins.test.ts.',
          'Verify with: npx --yes tsx --test lib/examplePlugins.test.ts && npm run lint && npm run build.',
        ].join('\n'),
      },
      {
        id: 'S5.3',
        sprintId: 'sprint-5',
        order: 15,
        title: 'Add 100p & 1,000p Sample Kits + Reconcile Readiness Audit to 100%',
        track: 'samples_qa',
        priority: 'P1',
        turnBudget: '1 AI Studio turn',
        estimatedFiles: 4,
        summary:
          'Ship a 100-page docs/blog starter and a 1,000-page programmatic directory template in lib/sampleSites.ts, update scaling audit statuses to reflect shipped plugins, and run full end-to-end verification.',
        dependsOn: ['S1.1', 'S1.2', 'S1.3', 'S3.1', 'S3.2', 'S3.3', 'S4.1', 'S4.2', 'S4.3', 'S5.1', 'S5.2'],
        targetFiles: [
          'lib/sampleSites.ts',
          'lib/scalingUseCases.ts',
          'lib/scalingUseCases.test.ts',
          'docs/scaling-use-cases/README.md',
        ],
        deliversPluginSlugs: [],
        resolvesCoreGapIds: [],
        resolvesUseCaseIds: [],
        acceptanceCriteria: [
          'lib/sampleSites.ts includes an Editorial Docs Portal (100p pattern) and a Programmatic Directory Starter (1,000p CMS/search pattern).',
          'All 24 audited use cases in lib/scalingUseCases.ts reflect their newly shipped core/plugin status (100% readiness across 1p, 10p, 100p, 1,000p+).',
          'Full test suite, eslint, Next.js production build, and Playwright verification on /scaling-docs & /console pass cleanly.',
        ],
        verificationCommand:
          'npx --yes tsx --test lib/*.test.ts && npm run lint && npm run build',
        aiStudioPrompt: [
          'Implement Sprint Step S5.3: add 100-page and 1,000-page starter blueprints to lib/sampleSites.ts and reconcile the scaling audit.',
          'Requirements:',
          '1. Add two new sample site generators in lib/sampleSites.ts: `editorial-docs-hub` (multi-section docs/blog layout wired for search, sitemap, and CMS) and `programmatic-directory-kit` (1,000+ page CMS + faceted search + cache-warmer blueprint).',
          '2. Update coverage statuses in lib/scalingUseCases.ts and docs/scaling-use-cases/README.md to reflect every shipped core hook and plugin from Sprints 1–5.',
          '3. Run all unit tests (`npx --yes tsx --test lib/*.test.ts`), `npm run lint`, and `npm run build` and verify `/scaling-docs` renders 100% readiness cleanly.',
        ].join('\n'),
      },
    ],
  },
];

export const ALL_AGILE_STEPS: AgileStep[] = AGILE_SPRINTS.flatMap((sprint) => sprint.steps);

export function getAgileStepById(stepId: string): AgileStep | undefined {
  const normalized = stepId.trim().toUpperCase();
  return ALL_AGILE_STEPS.find((step) => step.id.toUpperCase() === normalized);
}

export function getAgileStepForPlugin(pluginSlug: string): AgileStep | undefined {
  const clean = pluginSlug.trim().toLowerCase();
  return ALL_AGILE_STEPS.find((step) => step.deliversPluginSlugs.includes(clean));
}

export function filterAgileSteps(options: AgilePlanFilterOptions = {}): AgileStep[] {
  const sprintId = options.sprintId ?? 'all';
  const track = options.track ?? 'all';
  const priority = options.priority ?? 'all';
  const query = (options.query ?? '').trim().toLowerCase();

  return ALL_AGILE_STEPS.filter((step) => {
    if (sprintId !== 'all' && step.sprintId !== sprintId) return false;
    if (track !== 'all' && step.track !== track) return false;
    if (priority !== 'all' && step.priority !== priority) return false;
    if (!query) return true;

    const haystack = [
      step.id,
      step.title,
      step.summary,
      ...step.targetFiles,
      ...step.deliversPluginSlugs,
      ...step.resolvesCoreGapIds,
      ...step.resolvesUseCaseIds,
      ...step.acceptanceCriteria,
    ]
      .join(' ')
      .toLowerCase();

    return haystack.includes(query);
  });
}

export function computePlanProgress(completedStepIds: Iterable<string>): AgilePlanProgressSummary {
  const validIds = new Set(ALL_AGILE_STEPS.map((s) => s.id));
  const completedSet = new Set<string>();
  for (const id of completedStepIds) {
    if (validIds.has(id)) {
      completedSet.add(id);
    }
  }

  const unlockedPlugins = new Set<string>();
  const resolvedCoreGaps = new Set<string>();
  const resolvedUseCases = new Set<string>();

  for (const step of ALL_AGILE_STEPS) {
    if (!completedSet.has(step.id)) continue;
    for (const slug of step.deliversPluginSlugs) unlockedPlugins.add(slug);
    for (const gapId of step.resolvesCoreGapIds) resolvedCoreGaps.add(gapId);
    for (const ucId of step.resolvesUseCaseIds) resolvedUseCases.add(ucId);
  }

  const projectedTiers: ProjectedTierReadiness[] = SCALE_TIERS.map((tier) => {
    const tierCases = SCALING_USE_CASES.filter((uc) => uc.tiers.includes(tier.id));
    let baselineWeighted = 0;
    let projectedWeighted = 0;
    let resolvedCount = 0;

    for (const uc of tierCases) {
      const baseWeight =
        uc.coverageStatus === 'available_core' || uc.coverageStatus === 'available_plugin'
          ? 1
          : uc.coverageStatus === 'partial'
            ? 0.5
            : 0;
      baselineWeighted += baseWeight;

      const isNowReady =
        uc.coverageStatus === 'available_core' ||
        uc.coverageStatus === 'available_plugin' ||
        resolvedUseCases.has(uc.id);

      if (isNowReady) {
        projectedWeighted += 1;
        resolvedCount += 1;
      } else {
        projectedWeighted += baseWeight;
      }
    }

    const total = tierCases.length;
    return {
      tierId: tier.id,
      pageCountLabel: tier.pageCountLabel,
      baselinePercent: total > 0 ? Math.round((baselineWeighted / total) * 100) : 0,
      projectedPercent: total > 0 ? Math.round((projectedWeighted / total) * 100) : 0,
      resolvedUseCasesCount: resolvedCount,
      totalUseCasesCount: total,
    };
  });

  const totalSteps = ALL_AGILE_STEPS.length;
  const completedSteps = completedSet.size;

  return {
    totalSteps,
    completedSteps,
    completionPercent: totalSteps > 0 ? Math.round((completedSteps / totalSteps) * 100) : 0,
    remainingSteps: totalSteps - completedSteps,
    unlockedPluginSlugs: Array.from(unlockedPlugins),
    totalMissingPlugins: MISSING_PLUGINS.length,
    resolvedCoreGapIds: Array.from(resolvedCoreGaps),
    totalCoreGaps: CORE_RUNTIME_GAPS.length,
    projectedTiers,
  };
}

export function validatePlanIntegrity(): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  const stepOrderById = new Map<string, number>();

  for (const step of ALL_AGILE_STEPS) {
    if (stepOrderById.has(step.id)) {
      errors.push(`Duplicate agile step ID: ${step.id}`);
    }
    stepOrderById.set(step.id, step.order);
  }

  // Validate dependency DAG (every dependency exists and precedes dependent step)
  for (const step of ALL_AGILE_STEPS) {
    for (const depId of step.dependsOn) {
      const depOrder = stepOrderById.get(depId);
      if (depOrder === undefined) {
        errors.push(`Step ${step.id} depends on unknown step ${depId}`);
      } else if (depOrder >= step.order) {
        errors.push(`Step ${step.id} (order ${step.order}) depends on non-preceding step ${depId} (order ${depOrder})`);
      }
    }
  }

  // Validate 100% coverage of MISSING_PLUGINS
  const coveredPlugins = new Set(ALL_AGILE_STEPS.flatMap((s) => s.deliversPluginSlugs));
  for (const plugin of MISSING_PLUGINS) {
    if (!coveredPlugins.has(plugin.slug)) {
      errors.push(`Missing plugin "${plugin.slug}" is not scheduled in any agile step`);
    }
  }

  // Validate 100% coverage of CORE_RUNTIME_GAPS
  const coveredCoreGaps = new Set(ALL_AGILE_STEPS.flatMap((s) => s.resolvesCoreGapIds));
  for (const gap of CORE_RUNTIME_GAPS) {
    if (!coveredCoreGaps.has(gap.id)) {
      errors.push(`Core runtime gap "${gap.id}" is not scheduled in any agile step`);
    }
  }

  // Validate every partial/missing use case is resolved by at least one step
  const coveredUseCases = new Set(ALL_AGILE_STEPS.flatMap((s) => s.resolvesUseCaseIds));
  for (const uc of SCALING_USE_CASES) {
    if (
      (uc.coverageStatus === 'missing_plugin' || uc.coverageStatus === 'partial') &&
      !coveredUseCases.has(uc.id)
    ) {
      errors.push(`Gap use case "${uc.id}" (${uc.coverageStatus}) is not resolved by any agile step`);
    }
  }

  return { ok: errors.length === 0, errors };
}

export function buildStepPromptMarkdown(step: AgileStep): string {
  const deps = step.dependsOn.length > 0 ? step.dependsOn.join(', ') : 'None (can start immediately)';
  return [
    `# ${step.id}: ${step.title}`,
    '',
    `- **Sprint**: ${step.sprintId}`,
    `- **Track**: ${AGILE_TRACK_LABELS[step.track]}`,
    `- **Priority**: ${step.priority}`,
    `- **AI Studio Turn Budget**: ${step.turnBudget} (~${step.estimatedFiles} files)`,
    `- **Dependencies**: ${deps}`,
    '',
    '## Target Files',
    ...step.targetFiles.map((file) => `- \`${file}\``),
    '',
    '## Acceptance Criteria (Definition of Done)',
    ...step.acceptanceCriteria.map((item) => `- [ ] ${item}`),
    '',
    '## Verification Command',
    '```bash',
    step.verificationCommand,
    '```',
    '',
    '## Ready-to-Paste Google AI Studio Prompt',
    '```text',
    step.aiStudioPrompt,
    '```',
    '',
  ].join('\n');
}

export function buildFullAgilePlanMarkdown(): string {
  const lines: string[] = [
    '# Agile Implementation Plan (Optimized for Google AI Studio)',
    '',
    'Step-by-step agile execution plan to implement all **6 core PHP runtime extensions**, **11 missing plugins**, and **100–1,000+ page starter kits** in Remix PapiHost.',
    '',
    '## Google AI Studio Execution Protocol',
    ...AI_STUDIO_PLAYBOOK_RULES.map((rule, idx) => `${idx + 1}. **${rule.title}**: ${rule.detail}`),
    '',
  ];

  for (const sprint of AGILE_SPRINTS) {
    lines.push(`## ${sprint.name}`);
    lines.push('');
    lines.push(`- **Goal**: ${sprint.goal}`);
    lines.push(`- **Outcome**: ${sprint.targetOutcome}`);
    lines.push(`- **AI Studio Strategy**: ${sprint.aiStudioStrategy}`);
    lines.push('');

    for (const step of sprint.steps) {
      lines.push(`### ${step.id} · ${step.title}`);
      lines.push('');
      lines.push(
        `Track: **${AGILE_TRACK_LABELS[step.track]}** · Priority: **${step.priority}** · Budget: **${step.turnBudget}** · Depends on: **${step.dependsOn.length > 0 ? step.dependsOn.join(', ') : 'None'}**`
      );
      lines.push('');
      lines.push(step.summary);
      lines.push('');
      lines.push('**Target files**: ' + step.targetFiles.map((f) => `\`${f}\``).join(', '));
      lines.push('');
      lines.push('**Definition of Done**:');
      for (const criterion of step.acceptanceCriteria) {
        lines.push(`- [ ] ${criterion}`);
      }
      lines.push('');
      lines.push('**Verify**: `' + step.verificationCommand + '`');
      lines.push('');
      lines.push('**Google AI Studio Prompt**:');
      lines.push('```text');
      lines.push(step.aiStudioPrompt);
      lines.push('```');
      lines.push('');
    }
  }

  return lines.join('\n');
}
