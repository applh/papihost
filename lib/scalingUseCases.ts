import {
  validatePluginManifest,
  type PluginManifest,
} from './pluginManifest';

export type ScaleTierId = '1' | '10' | '100' | '1000';

export type AppSurfaceType = 'website' | 'webapp' | 'both';

export type CoverageStatus =
  | 'available_core'
  | 'available_plugin'
  | 'partial'
  | 'missing_plugin';

export type UseCaseCategory =
  | 'delivery-routing'
  | 'seo-discovery'
  | 'forms-capture'
  | 'content-media'
  | 'search-navigation'
  | 'auth-members'
  | 'commerce-payments'
  | 'i18n-localization'
  | 'security-compliance'
  | 'observability-performance'
  | 'automation-mcp';

export interface ScaleTierProfile {
  id: ScaleTierId;
  pageCountLabel: string;
  shortLabel: string;
  title: string;
  tagline: string;
  popularWebsites: string[];
  popularWebApps: string[];
  recommendedModes: string[];
  hostingBudget: {
    zipArchiveSize: string;
    fileEntries: string;
    publicCacheInodes: string;
    sqliteFootprint: string;
    targetTtfb: string;
  };
  architecturalShift: string;
  primaryBottlenecks: string[];
  existingSamples: string[];
}

export interface ScalingUseCase {
  id: string;
  title: string;
  category: UseCaseCategory;
  appType: AppSurfaceType;
  tiers: ScaleTierId[];
  introducedAt: ScaleTierId;
  criticalAt: ScaleTierId[];
  summary: string;
  whyNeededAtScale: string;
  coverageStatus: CoverageStatus;
  existingImplementation: string;
  codebaseRefs: string[];
  existingPluginSlugs?: string[];
  missingPluginSlugs?: string[];
  gapNotes?: string;
}

export interface CoreRuntimePrerequisite {
  area: 'hook' | 'capability' | 'config' | 'storage';
  name: string;
  rationale: string;
}

export interface MissingPluginBlueprint {
  slug: string;
  name: string;
  priority: 'P0' | 'P1' | 'P2';
  category:
    | 'seo'
    | 'analytics'
    | 'search'
    | 'i18n'
    | 'compliance'
    | 'auth'
    | 'cms'
    | 'commerce'
    | 'performance'
    | 'community';
  targetTiers: ScaleTierId[];
  appType: AppSurfaceType;
  summary: string;
  problemSolved: string;
  architectureNotes: string;
  storageDesign: string;
  securityNotes: string;
  manifest: PluginManifest;
  corePrerequisites: CoreRuntimePrerequisite[];
  resolvesUseCaseIds: string[];
}

export interface TierReadinessSummary {
  tierId: ScaleTierId;
  totalUseCases: number;
  availableCoreCount: number;
  availablePluginCount: number;
  partialCount: number;
  missingPluginCount: number;
  readyCount: number;
  readinessPercent: number;
  requiredMissingPlugins: MissingPluginBlueprint[];
}

export interface UseCaseFilterOptions {
  tier?: ScaleTierId | 'all';
  appType?: AppSurfaceType | 'all';
  category?: UseCaseCategory | 'all';
  status?: CoverageStatus | 'all';
  query?: string;
}

export const USE_CASE_CATEGORY_LABELS: Record<UseCaseCategory, string> = {
  'delivery-routing': 'Delivery & Routing',
  'seo-discovery': 'SEO & Discovery',
  'forms-capture': 'Forms & Lead Capture',
  'content-media': 'Content & Media',
  'search-navigation': 'Search & Navigation',
  'auth-members': 'Auth & Memberships',
  'commerce-payments': 'Commerce & Payments',
  'i18n-localization': 'Localization (i18n)',
  'security-compliance': 'Security & Compliance',
  'observability-performance': 'Observability & Speed',
  'automation-mcp': 'AI & MCP Automation',
};

export const COVERAGE_STATUS_LABELS: Record<CoverageStatus, string> = {
  available_core: 'Available in Core',
  available_plugin: 'Available via Plugin',
  partial: 'Partial Coverage',
  missing_plugin: 'Missing Plugin',
};

export const SCALE_TIERS: ScaleTierProfile[] = [
  {
    id: '1',
    pageCountLabel: '1 Page',
    shortLabel: '1p',
    title: 'Single-Page Site & Micro-WebApp',
    tagline: 'Instant-loading launch pages, waitlists, link-in-bio hubs, and client-side single-page utilities.',
    popularWebsites: [
      'SaaS product launch & waitlist page',
      'Personal bio / creator link hub',
      'Coming-soon & campaign landing page',
      'Single-event announcement or press page',
    ],
    popularWebApps: [
      'Interactive calculator or converter SPA',
      'Client-side configurator or studio preview tool',
      'Booking / lead qualification micro-app',
      'Status banner & incident landing screen',
    ],
    recommendedModes: ['single_html (up to 2 MB)', 'zip_site (1-inode archive + assets)', 'zip_spa_fallback = true for SPAs'],
    hostingBudget: {
      zipArchiveSize: '< 2 MB',
      fileEntries: '1 – 25 files',
      publicCacheInodes: '1 – 15 files',
      sqliteFootprint: '< 1 MB (forms.sqlite)',
      targetTtfb: '0 ms (Apache Tier-1 hit)',
    },
    architecturalShift:
      'Zero build complexity: ship a single HTML document or tiny ZIP archive, keep warm responses in Apache PublicPageCache, and offload forms to stateless /_forms/* endpoints.',
    primaryBottlenecks: [
      'No built-in privacy analytics or conversion tracking without third-party scripts',
      'No native GDPR/ePrivacy consent manager for EU visitors',
      'SPA fallback routes intentionally bypass Apache Tier-1 file cache',
    ],
    existingSamples: ['saas-waitlist (1 page, waitlist form)'],
  },
  {
    id: '10',
    pageCountLabel: '10 Pages',
    shortLabel: '10p',
    title: 'Multi-Page Business Site & Focused WebApp',
    tagline: 'Agency portfolios, SMB corporate sites, multi-step event sites, and early-stage SaaS apps.',
    popularWebsites: [
      'Agency / studio portfolio (Home, Services, Case Studies, Contact)',
      'Local business / clinic / restaurant site with booking inquiries',
      'Conference or workshop site with schedule, speakers, and RSVP',
      'SaaS marketing site (Features, Pricing, About, Legal, Contact)',
    ],
    popularWebApps: [
      'Customer support & feedback portal (multiple forms)',
      'Gated client portal or beta preview WebApp',
      'Digital product / workshop ticket checkout micro-app',
      'Multi-language marketing site (2–3 locales)',
    ],
    recommendedModes: ['zip_site (clean directory URLs)', 'proxy (upstream origin pass-through)', 'Per-domain Domain Forms + Plugins'],
    hostingBudget: {
      zipArchiveSize: '2 – 15 MB',
      fileEntries: '25 – 250 files',
      publicCacheInodes: '20 – 150 files',
      sqliteFootprint: '1 – 15 MB',
      targetTtfb: '0 ms cached / < 25 ms ZIP miss',
    },
    architecturalShift:
      'Clean directory routing (/services/ -> services/index.html), multiple isolated forms per domain, canonical domain redirects, and structured SEO metadata become mandatory.',
    primaryBottlenecks: [
      'SeoControl::buildSitemapXml() only lists the root "/" URL — subpages are omitted from sitemap.xml',
      'ZipSiteHandler returns plain-text "404 Not Found" instead of a branded 404.html page',
      'No front-site visitor authentication, locale negotiation, or payment webhook plugin',
    ],
    existingSamples: [
      'agency-portfolio (3 pages, contact form)',
      'event-rsvp (2 pages, PRG redirect)',
      'support-hub (3 pages, 2 forms)',
    ],
  },
  {
    id: '100',
    pageCountLabel: '100 Pages',
    shortLabel: '100p',
    title: 'Editorial Hub, Docs Portal & Growth WebApp',
    tagline: 'Content-driven blogs, product documentation, online courses, SMB catalogs, and multi-tenant workspaces.',
    popularWebsites: [
      'Company blog, changelog & resource center (50–150 articles)',
      'Product documentation & developer API portal',
      'Boutique e-commerce catalog (50–200 SKUs)',
      'Multi-region corporate site (3–5 languages x 20–30 pages)',
    ],
    popularWebApps: [
      'Course & membership learning platform (lessons + gated media)',
      'SaaS dashboard with authenticated member workspaces',
      'Community knowledge base with ratings and moderated comments',
      'Job board or curated vendor directory',
    ],
    recommendedModes: ['zip_site + content-collections-cms plugin', 'proxy to SSR/headless origin', 'Workspaces VFS for gated media'],
    hostingBudget: {
      zipArchiveSize: '15 – 45 MB (near 50 MB default cap)',
      fileEntries: '300 – 2,000 files (within 5,000 cap)',
      publicCacheInodes: '150 – 1,200 files',
      sqliteFootprint: '15 – 100 MB (SQLite DELETE/WAL)',
      targetTtfb: '0 ms cached / 15–40 ms dynamic plugin',
    },
    architecturalShift:
      'Re-uploading a full static ZIP for a single article edit becomes painful. Sites need full-text search, dynamic content collections or incremental publishing, RSS/Atom feeds, selective cache purge, and user feedback loops.',
    primaryBottlenecks: [
      'No built-in full-text search engine for docs, blogs, or product catalogs',
      'Full-domain cache purge on every deploy drops all 100+ warm pages at once (cold-cache spike)',
      'No headless CMS / Markdown collection runtime or RSS/Atom feed generator',
      'Domain Forms lack file-upload attachments and CAPTCHA/Turnstile challenge hooks for high traffic',
    ],
    existingSamples: ['None yet — current built-in samples top out at 3 pages'],
  },
  {
    id: '1000',
    pageCountLabel: '1,000+ Pages',
    shortLabel: '1000p+',
    title: 'Programmatic SEO, Large Catalog & Scale WebApp',
    tagline: 'High-volume directories, enterprise docs, multi-vendor marketplaces, newsrooms, and multi-tenant SaaS.',
    popularWebsites: [
      'Programmatic SEO directory (cities, integrations, comparisons, templates)',
      'Large e-commerce storefront (1,000+ SKUs, filters, categories)',
      'Media publication / newsroom with archives and author pages',
      'Enterprise multi-version technical documentation (v1/v2/v3)',
    ],
    popularWebApps: [
      'Multi-tenant SaaS application with per-customer custom domains',
      'Community forum / Q&A / review platform with moderation',
      'Marketplace or booking platform with checkout & webhooks',
      'Real-time content & media platform with faceted search',
    ],
    recommendedModes: [
      'Dynamic DB/CMS plugin + Tier-1 Apache cache for hot routes',
      'proxy to dedicated app cluster with PublicPageCache shield',
      'Sharded static ZIPs / external media CDN for assets > 50 MB',
    ],
    hostingBudget: {
      zipArchiveSize: 'Exceeds 50 MB ZIP default if media is bundled — externalize media or use DB-backed CMS',
      fileEntries: '2,000 – 15,000+ entries (default max_zip_files = 5,000 ceiling)',
      publicCacheInodes: '1,500 – 15,000+ files (watch IONOS ~262k account inode limit)',
      sqliteFootprint: '100 – 500 MB+ (requires indexed SQLite tables / FTS5, not single KV JSON blobs)',
      targetTtfb: '0 ms hot top-20% pages / < 60 ms long-tail SSR',
    },
    architecturalShift:
      'Static ZIP bundling hits structural limits (50 MB archive / 5,000 entries / 150 MB uncompressed). Production 1,000+ page properties require DB-backed templated rendering, sitemap index sharding, selective cache warming, FTS5 search, and strict inode/storage governance.',
    primaryBottlenecks: [
      'Default domains_manager.max_zip_files (5,000) and max_zip_bytes (50 MB) constrain media-rich 1,000+ page ZIPs',
      'Plugin KV store (plugin_kv) stores JSON blobs per key — insufficient for 1,000+ searchable records without dedicated SQLite tables/FTS5',
      'No sitemap index chunking, no automated post-deploy cache warmer, no scheduled cron.tick plugin hook',
      'No CDN/image optimization pipeline or faceted search index',
    ],
    existingSamples: ['None yet — requires DB-backed CMS / dynamic plugin or proxy architecture'],
  },
];

export const MISSING_PLUGINS: MissingPluginBlueprint[] = [
  {
    slug: 'sitemap-seo-suite',
    name: 'Multi-Page Sitemap & Technical SEO Suite',
    priority: 'P0',
    category: 'seo',
    targetTiers: ['10', '100', '1000'],
    appType: 'both',
    summary:
      'Auto-discovers every HTML route in zip_site archives or registered content collections, emits sharded XML sitemaps, injects canonical/OpenGraph/JSON-LD tags, and serves branded 404.html pages.',
    problemSolved:
      'Core SeoControl::buildSitemapXml() currently outputs only the root "/" URL and ZipSiteHandler returns plain text on 404s. At 10–1,000+ pages, search engines cannot reliably discover deep pages or structured schema.',
    architectureNotes:
      'Maintains a cached route manifest per domain refreshed on domain.published. Intercepts /sitemap.xml, /sitemap-*.xml, and /robots.txt overrides in front_site.before_render (or native seo.* hooks once added) and injects canonical + OG + JSON-LD via front_site.html_filter.',
    storageDesign:
      'Stores per-domain sitemap URL manifests, exclusion globs, default OG metadata, and custom 404 HTML templates in isolated plugin_kv keyed by domain.',
    securityNotes:
      'Escapes all XML entities with ENT_XML1, validates canonical hostnames against the active managed domain, strips control characters, and caps generated sitemap entries per shard (e.g. 5,000 URLs/shard).',
    manifest: {
      schema_version: '1.0',
      slug: 'sitemap-seo-suite',
      name: 'Multi-Page Sitemap & Technical SEO Suite',
      version: '1.0.0',
      description:
        'Generates multi-page XML sitemaps and sitemap indexes, injects canonical/OG/JSON-LD tags, and serves branded 404 pages for 10 to 1,000+ page sites.',
      author: 'PapiHost Ecosystem Spec',
      license: 'MIT',
      min_php: '8.1',
      entry: 'plugin.php',
      capabilities: ['hooks', 'front_site_inject', 'http_routes', 'storage', 'mcp_tools'],
      hooks: ['front_site.before_render', 'front_site.html_filter', 'domain.published'],
      routes: [
        { method: 'GET', path: '/status', public: false },
        { method: 'POST', path: '/rebuild', public: false },
      ],
      mcp_tools: [
        {
          name: 'plugin_sitemap_seo_suite_inspect',
          description: 'Inspect indexed URLs, sitemap shard count, and canonical SEO settings for a domain.',
          read_only: true,
        },
        {
          name: 'plugin_sitemap_seo_suite_register_urls',
          description: 'Register or refresh sitemap URL entries (loc, lastmod, priority) for a managed domain.',
          read_only: false,
        },
      ],
      settings_schema: [
        {
          key: 'shard_size',
          label: 'URLs per Sitemap Shard',
          type: 'number',
          description: 'Maximum URLs emitted per sitemap XML file before switching to a sitemap index.',
          default: 1000,
        },
        {
          key: 'inject_canonical',
          label: 'Auto-Inject Canonical Link',
          type: 'boolean',
          description: 'Insert a clean <link rel="canonical"> when missing in HTML head.',
          default: true,
        },
        {
          key: 'custom_404_path',
          label: 'Custom 404 Page Path',
          type: 'string',
          description: 'Path inside the site archive or KV template used for branded 404 responses.',
          default: '/404.html',
        },
      ],
      default_settings: {
        shard_size: 1000,
        inject_canonical: true,
        custom_404_path: '/404.html',
      },
    },
    corePrerequisites: [
      {
        area: 'hook',
        name: 'seo.sitemap_urls & front_site.not_found',
        rationale:
          'Allows native integration with SeoControl::buildSitemapXml() and ZipSiteHandler 404 responses without hijacking requests in front_site.before_render.',
      },
      {
        area: 'capability',
        name: 'domain_zip_manifest (read-only)',
        rationale:
          'Lets the plugin enumerate servable *.html paths inside storage/domains/<host>/site.zip automatically on domain.published.',
      },
    ],
    resolvesUseCaseIds: ['multi-page-sitemaps-seo', 'custom-404-error-pages'],
  },
  {
    slug: 'privacy-analytics',
    name: 'Privacy-First Analytics & 404 Monitor',
    priority: 'P0',
    category: 'analytics',
    targetTiers: ['1', '10', '100', '1000'],
    appType: 'both',
    summary:
      'Cookieless pageview, referrer, UTM campaign, and broken-link (404) telemetry with zero third-party trackers and instant MCP traffic summaries.',
    problemSolved:
      'Every website from 1 to 1,000+ pages needs traffic and conversion visibility without bloating pages or triggering invasive cookie banners. Current webhook-audit only logs backend lifecycle events.',
    architectureNotes:
      'Injects a < 1.5 KB deferred beacon script via front_site.html_filter (compatible with 0 ms Apache cached HTML pages). Receives lightweight POST beacons at /_plugins/privacy-analytics/collect and rolls up daily counters per path, referrer host, and UTM source.',
    storageDesign:
      'Stores daily aggregated counters (no raw IP addresses; uses rotating daily salted hash for unique visitor estimates) in isolated plugin_kv buckets (stats:YYYY-MM-DD) with automatic retention pruning.',
    securityNotes:
      'Strict payload size cap (< 2 KB), per-IP rate limiting, origin/host validation against active domain, zero PII or persistent visitor cookies, and admin-only reporting routes.',
    manifest: {
      schema_version: '1.0',
      slug: 'privacy-analytics',
      name: 'Privacy-First Analytics & 404 Monitor',
      version: '1.0.0',
      description:
        'Cookieless pageview, UTM attribution, and 404 broken-link monitoring compatible with Tier-1 Apache cached static pages.',
      author: 'PapiHost Ecosystem Spec',
      license: 'MIT',
      min_php: '8.1',
      entry: 'plugin.php',
      capabilities: ['front_site_inject', 'hooks', 'http_routes', 'storage', 'mcp_tools'],
      hooks: ['front_site.html_filter'],
      routes: [
        { method: 'POST', path: '/collect', public: true },
        { method: 'GET', path: '/summary', public: false },
      ],
      mcp_tools: [
        {
          name: 'plugin_privacy_analytics_summary',
          description: 'Return top pages, referrers, UTM campaigns, and top 404 paths for a date window.',
          read_only: true,
        },
        {
          name: 'plugin_privacy_analytics_prune',
          description: 'Prune aggregated analytics buckets older than the configured retention window.',
          read_only: false,
        },
      ],
      settings_schema: [
        {
          key: 'inject_beacon',
          label: 'Auto-Inject Beacon Script',
          type: 'boolean',
          description: 'Append the lightweight cookieless beacon to HTML responses.',
          default: true,
        },
        {
          key: 'retention_days',
          label: 'Retention Window (Days)',
          type: 'number',
          description: 'Number of daily summary buckets kept in SQLite storage.',
          default: 90,
        },
        {
          key: 'ignore_bots',
          label: 'Filter Known Crawlers',
          type: 'boolean',
          description: 'Skip known search and monitoring user-agents when counting views.',
          default: true,
        },
      ],
      default_settings: {
        inject_beacon: true,
        retention_days: 90,
        ignore_bots: true,
      },
    },
    corePrerequisites: [
      {
        area: 'hook',
        name: 'cron.tick (optional)',
        rationale: 'Enables scheduled daily bucket pruning and weekly traffic digest emails via bin/cron.php.',
      },
    ],
    resolvesUseCaseIds: ['privacy-analytics-telemetry'],
  },
  {
    slug: 'site-search-index',
    name: 'Full-Text Site Search & Faceted Index',
    priority: 'P0',
    category: 'search',
    targetTiers: ['100', '1000'],
    appType: 'both',
    summary:
      'Fast full-text and faceted search API + command-palette UI widget for 100–1,000+ page docs, blogs, directories, and catalogs.',
    problemSolved:
      'Once a site crosses ~30–100 pages, navigation menus alone fail visitors. PapiHost has no built-in search index for static zip_site pages or dynamic collections.',
    architectureNotes:
      'Builds an inverted token index (title, headings, tags, category facets, excerpt) via MCP or domain.published hook. Serves ranked JSON matches at GET /_plugins/site-search-index/query?q=...&category=... and optionally injects a lightweight Ctrl+K search modal.',
    storageDesign:
      'For 100 pages, stores sharded prefix buckets in plugin_kv. At 1,000+ pages, upgrades cleanly to a dedicated SQLite FTS5 virtual table once plugin-scoped SQLite databases are exposed.',
    securityNotes:
      'Public read-only query endpoint enforces query length limits (<= 120 chars), escapes highlighted snippets against XSS, and applies per-IP burst throttling.',
    manifest: {
      schema_version: '1.0',
      slug: 'site-search-index',
      name: 'Full-Text Site Search & Faceted Index',
      version: '1.0.0',
      description:
        'Provides sub-50ms full-text and faceted search APIs plus an embeddable Ctrl+K search bar for 100 to 1,000+ page websites and docs.',
      author: 'PapiHost Ecosystem Spec',
      license: 'MIT',
      min_php: '8.1',
      entry: 'plugin.php',
      capabilities: ['front_site_inject', 'hooks', 'http_routes', 'storage', 'mcp_tools'],
      hooks: ['front_site.html_filter', 'domain.published'],
      routes: [
        { method: 'GET', path: '/query', public: true },
        { method: 'POST', path: '/reindex', public: false },
      ],
      mcp_tools: [
        {
          name: 'plugin_site_search_index_upsert_docs',
          description: 'Index or update a batch of page documents (url, title, body, tags, facets) for search.',
          read_only: false,
        },
        {
          name: 'plugin_site_search_index_query',
          description: 'Test a search query and inspect relevance scores and facet counts.',
          read_only: true,
        },
      ],
      settings_schema: [
        {
          key: 'max_results',
          label: 'Max Results per Query',
          type: 'number',
          description: 'Upper bound on search hits returned per API request (5–50).',
          default: 12,
        },
        {
          key: 'inject_widget',
          label: 'Inject Command-K Search Widget',
          type: 'boolean',
          description: 'Automatically add the lightweight search trigger and dialog to HTML pages.',
          default: true,
        },
      ],
      default_settings: {
        max_results: 12,
        inject_widget: true,
      },
    },
    corePrerequisites: [
      {
        area: 'storage',
        name: 'storage_sqlite (per-plugin SQLite FTS5)',
        rationale:
          'At 1,000+ pages, JSON KV blobs become slow to scan; a sandboxed per-plugin SQLite PDO handle unlocks native FTS5 BM25 ranking.',
      },
      {
        area: 'capability',
        name: 'domain_zip_manifest (read-only)',
        rationale: 'Allows automatic HTML text extraction from site.zip on domain.published.',
      },
    ],
    resolvesUseCaseIds: ['full-text-faceted-search'],
  },
  {
    slug: 'content-collections-cms',
    name: 'Dynamic Content Collections, Markdown & Feeds CMS',
    priority: 'P0',
    category: 'cms',
    targetTiers: ['100', '1000'],
    appType: 'both',
    summary:
      'SQLite-backed Markdown/JSON content collections (articles, docs, directory items, SKUs) with server-side templates, pagination, tags, and RSS/Atom feeds—eliminating full-ZIP rebuilds at 100–1,000+ pages.',
    problemSolved:
      'Rebuilding and uploading a 50 MB ZIP archive for every typo or new article breaks editorial velocity at 100+ pages and hits the 5,000-file ZIP cap at 1,000+ pages.',
    architectureNotes:
      'Intercepts configured collection prefixes (e.g. /blog/*, /docs/*, /directory/*, /rss.xml) via front_site.before_render, renders clean HTML templates with ETag caching, and exposes CRUD + publishing tools over MCP and admin routes.',
    storageDesign:
      'Stores collection schemas, slug indexes, paginated lists, and Markdown/JSON entries per domain; recommends dedicated SQLite tables for 1,000+ records with published/draft/scheduled states.',
    securityNotes:
      'Strict Markdown-to-HTML sanitization (disallowing raw <script>/onerror attributes), slug confinement, draft preview authentication, and automatic cache invalidation on publish.',
    manifest: {
      schema_version: '1.0',
      slug: 'content-collections-cms',
      name: 'Dynamic Content Collections, Markdown & Feeds CMS',
      version: '1.0.0',
      description:
        'Serves templated Markdown/JSON pages, paginated archives, category indices, and RSS/Atom feeds from SQLite without rebuilding static ZIP archives.',
      author: 'PapiHost Ecosystem Spec',
      license: 'MIT',
      min_php: '8.1',
      entry: 'plugin.php',
      capabilities: ['hooks', 'http_routes', 'storage', 'mcp_tools'],
      hooks: ['front_site.before_render'],
      routes: [
        { method: 'GET', path: '/items', public: true },
        { method: 'POST', path: '/items', public: false },
      ],
      mcp_tools: [
        {
          name: 'plugin_content_collections_cms_list',
          description: 'List collections and paginated content entries by status (draft, published).',
          read_only: true,
        },
        {
          name: 'plugin_content_collections_cms_publish',
          description: 'Create, update, or publish a Markdown/JSON content entry and refresh its feed/index.',
          read_only: false,
        },
      ],
      settings_schema: [
        {
          key: 'route_prefix',
          label: 'Primary Collection Prefix',
          type: 'string',
          description: 'URL prefix handled dynamically by the collection renderer (e.g. /blog or /docs).',
          default: '/blog',
        },
        {
          key: 'items_per_page',
          label: 'Archive Page Size',
          type: 'number',
          description: 'Number of entries displayed per paginated archive page.',
          default: 20,
        },
        {
          key: 'enable_rss_feed',
          label: 'Publish RSS & Atom Feeds',
          type: 'boolean',
          description: 'Serve /rss.xml and /atom.xml automatically for published items.',
          default: true,
        },
      ],
      default_settings: {
        route_prefix: '/blog',
        items_per_page: 20,
        enable_rss_feed: true,
      },
    },
    corePrerequisites: [
      {
        area: 'storage',
        name: 'storage_sqlite (per-plugin relational tables)',
        rationale: 'Required for efficient ORDER BY published_at, tag joins, and pagination across 1,000+ documents.',
      },
      {
        area: 'capability',
        name: 'cache_purge_path',
        rationale: 'Allows publishing a single post to purge only that post URL and its index page in PublicPageCache.',
      },
    ],
    resolvesUseCaseIds: ['dynamic-content-collections-cms', 'rss-atom-feeds'],
  },
  {
    slug: 'webapp-auth-gate',
    name: 'Front-Site WebApp Auth & Role Gate',
    priority: 'P0',
    category: 'auth',
    targetTiers: ['10', '100', '1000'],
    appType: 'webapp',
    summary:
      'End-user signup/login (magic links + Argon2id passwords), signed HttpOnly session cookies, CSRF protection, and role-based route gating for hosted WebApps and member portals.',
    problemSolved:
      'Core MemberManager authenticates MCP/API workspace tokens, not public browser visitors. Courses, SaaS dashboards, and gated portals need first-party login flows on hosted domains.',
    architectureNotes:
      'Evaluates signed session cookies on protected path prefixes (e.g. /app/*, /courses/*) in front_site.before_render, redirecting unauthenticated requests to /_plugins/webapp-auth-gate/login. Exposes JSON session & login/logout endpoints for SPAs.',
    storageDesign:
      'Persists hashed user credentials (password_hash PASSWORD_DEFAULT), single-use magic-link token hashes, session revocation lists, and role assignments scoped per domain.',
    securityNotes:
      'Enforces Secure + HttpOnly + SameSite=Lax cookies, constant-time HMAC verification, per-IP and per-email login brute-force throttling, and automatic Cache-Control: private, no-store on gated routes.',
    manifest: {
      schema_version: '1.0',
      slug: 'webapp-auth-gate',
      name: 'Front-Site WebApp Auth & Role Gate',
      version: '1.0.0',
      description:
        'Adds end-user authentication, magic-link sign-in, signed HttpOnly sessions, and RBAC route protection for hosted WebApps and membership portals.',
      author: 'PapiHost Ecosystem Spec',
      license: 'MIT',
      min_php: '8.1',
      entry: 'plugin.php',
      capabilities: ['hooks', 'http_headers', 'http_routes', 'storage', 'mcp_tools'],
      hooks: ['front_site.before_render', 'http.response_headers'],
      routes: [
        { method: 'POST', path: '/login', public: true },
        { method: 'POST', path: '/logout', public: true },
        { method: 'GET', path: '/session', public: true },
        { method: 'GET', path: '/users', public: false },
      ],
      mcp_tools: [
        {
          name: 'plugin_webapp_auth_gate_list_users',
          description: 'List registered end-users, roles, and active session counts for a hosted WebApp domain.',
          read_only: true,
        },
        {
          name: 'plugin_webapp_auth_gate_set_role',
          description: 'Assign or revoke a role (e.g. member, pro, editor) for a WebApp user.',
          read_only: false,
        },
      ],
      settings_schema: [
        {
          key: 'protected_prefixes',
          label: 'Protected Route Prefixes (JSON Array)',
          type: 'json',
          description: 'URL prefixes requiring an active signed visitor session.',
          default: ['/app', '/portal'],
        },
        {
          key: 'session_ttl_hours',
          label: 'Session Lifetime (Hours)',
          type: 'number',
          description: 'Rolling session duration before re-authentication is required.',
          default: 168,
        },
        {
          key: 'allow_self_signup',
          label: 'Allow Public Self-Signup',
          type: 'boolean',
          description: 'Permit visitors to create new accounts without an admin invite.',
          default: true,
        },
      ],
      default_settings: {
        protected_prefixes: ['/app', '/portal'],
        session_ttl_hours: 168,
        allow_self_signup: true,
      },
    },
    corePrerequisites: [
      {
        area: 'capability',
        name: 'mail_send (delegated MailService)',
        rationale: 'Allows sending magic-link and password-reset emails safely through core MailService rate limits.',
      },
      {
        area: 'storage',
        name: 'storage_sqlite (indexed users/sessions)',
        rationale: 'Ensures O(1) email/session lookups when WebApps scale beyond a few hundred users.',
      },
    ],
    resolvesUseCaseIds: ['end-user-auth-rbac'],
  },
  {
    slug: 'i18n-locale-router',
    name: 'Multi-Language i18n & Hreflang Router',
    priority: 'P1',
    category: 'i18n',
    targetTiers: ['10', '100', '1000'],
    appType: 'both',
    summary:
      'Negotiates visitor Accept-Language / locale cookies, routes between /en/, /fr/, /de/ subtrees, and injects SEO-compliant hreflang alternate tags.',
    problemSolved:
      'Global marketing sites, docs, and SaaS apps quickly multiply from 10 to 100+ pages when localized across 3–10 languages. Core PapiHost has no locale negotiation or hreflang emitter.',
    architectureNotes:
      'Uses front_site.before_render on root "/" or unprefixed paths to redirect visitors (302 with Vary: Accept-Language) to their preferred locale prefix, and injects <link rel="alternate" hreflang="..."> tags via front_site.html_filter.',
    storageDesign:
      'Stores configured locale map, fallback locale, and route translation slug tables in plugin_kv (with per-domain overrides via plugin_domain_overrides).',
    securityNotes:
      'Allowlists configured BCP-47 locale codes strictly to prevent open redirects or path injection; emits Vary: Accept-Language, Cookie headers to avoid cache poisoning.',
    manifest: {
      schema_version: '1.0',
      slug: 'i18n-locale-router',
      name: 'Multi-Language i18n & Hreflang Router',
      version: '1.0.0',
      description:
        'Handles Accept-Language locale routing, user language preference cookies, and automatic hreflang link tags across localized site subtrees.',
      author: 'PapiHost Ecosystem Spec',
      license: 'MIT',
      min_php: '8.1',
      entry: 'plugin.php',
      capabilities: ['hooks', 'http_headers', 'front_site_inject', 'storage', 'mcp_tools'],
      hooks: ['front_site.before_render', 'http.response_headers', 'front_site.html_filter'],
      routes: [],
      mcp_tools: [
        {
          name: 'plugin_i18n_locale_router_config',
          description: 'Inspect configured locales, fallback language, and hreflang mapping status.',
          read_only: true,
        },
      ],
      settings_schema: [
        {
          key: 'default_locale',
          label: 'Default Locale',
          type: 'string',
          description: 'Fallback BCP-47 language prefix (e.g. en).',
          required: true,
          default: 'en',
        },
        {
          key: 'supported_locales',
          label: 'Supported Locales (JSON Array)',
          type: 'json',
          description: 'List of active locale prefixes present in the site.',
          default: ['en', 'fr', 'de'],
        },
        {
          key: 'auto_redirect_root',
          label: 'Auto-Redirect Root by Accept-Language',
          type: 'boolean',
          description: 'Redirect "/" to "/<locale>/" based on cookie or browser preference.',
          default: true,
        },
      ],
      default_settings: {
        default_locale: 'en',
        supported_locales: ['en', 'fr', 'de'],
        auto_redirect_root: true,
      },
    },
    corePrerequisites: [],
    resolvesUseCaseIds: ['i18n-localization-hreflang'],
  },
  {
    slug: 'consent-compliance',
    name: 'GDPR Consent Manager & Script Gate',
    priority: 'P1',
    category: 'compliance',
    targetTiers: ['1', '10', '100', '1000'],
    appType: 'both',
    summary:
      'Zero-dependency GDPR/ePrivacy consent banner, category-based third-party script gating, and verifiable opt-in receipt storage.',
    problemSolved:
      'Any EU-facing website or WebApp embedding third-party widgets, chat, or marketing tags requires prior consent and an auditable preference record.',
    architectureNotes:
      'Injects a tiny preference banner and script-gate loader via front_site.html_filter. Persists optional anonymous consent receipt hashes at POST /_plugins/consent-compliance/receipt.',
    storageDesign:
      'Stores consent policy version, category labels, and rolling anonymized consent receipts in plugin_kv.',
    securityNotes:
      'XSS-escapes all banner text, strictly enforces SameSite=Lax first-party preference cookies, and blocks execution of data-consent-category scripts until explicit opt-in.',
    manifest: {
      schema_version: '1.0',
      slug: 'consent-compliance',
      name: 'GDPR Consent Manager & Script Gate',
      version: '1.0.0',
      description:
        'Adds a lightweight GDPR/ePrivacy consent bar, blocks non-essential scripts until opt-in, and records versioned consent receipts.',
      author: 'PapiHost Ecosystem Spec',
      license: 'MIT',
      min_php: '8.1',
      entry: 'plugin.php',
      capabilities: ['front_site_inject', 'hooks', 'http_routes', 'storage', 'mcp_tools'],
      hooks: ['front_site.html_filter'],
      routes: [
        { method: 'POST', path: '/receipt', public: true },
        { method: 'GET', path: '/stats', public: false },
      ],
      mcp_tools: [
        {
          name: 'plugin_consent_compliance_summary',
          description: 'Inspect consent policy version and aggregate opt-in rates by category.',
          read_only: true,
        },
      ],
      settings_schema: [
        {
          key: 'policy_version',
          label: 'Policy Version',
          type: 'string',
          description: 'Bump this value to re-prompt visitors after privacy policy changes.',
          default: '2026-01',
        },
        {
          key: 'privacy_url',
          label: 'Privacy Policy URL',
          type: 'string',
          description: 'Relative or https:// link to your privacy notice.',
          default: '/privacy/',
        },
      ],
      default_settings: {
        policy_version: '2026-01',
        privacy_url: '/privacy/',
      },
    },
    corePrerequisites: [],
    resolvesUseCaseIds: ['gdpr-consent-compliance'],
  },
  {
    slug: 'commerce-checkout-bridge',
    name: 'Checkout, Subscriptions & Webhook Fulfillment',
    priority: 'P1',
    category: 'commerce',
    targetTiers: ['10', '100', '1000'],
    appType: 'both',
    summary:
      'Connects static storefronts and SaaS WebApps to Stripe, Lemon Squeezy, or Paddle via signed server-side checkout creation, verified webhooks, and digital entitlement/order logs.',
    problemSolved:
      'Popular e-commerce catalogs, paid newsletters, courses, and SaaS WebApps need secure checkout sessions and signed webhook fulfillment without exposing payment secret keys in static HTML.',
    architectureNotes:
      'Exposes public POST /_plugins/commerce-checkout-bridge/checkout (maps catalog SKU slugs to provider checkout URLs/sessions) and POST /_plugins/commerce-checkout-bridge/webhook (verifies HMAC provider signatures, records orders, and unlocks WebApp roles or digital downloads).',
    storageDesign:
      'Stores product SKU catalog metadata, idempotency event IDs, order ledger entries, and generated license/download entitlements in isolated SQLite storage.',
    securityNotes:
      'Reads payment API keys & webhook signing secrets exclusively from server environment variables (never plugin settings JSON or frontend HTML), verifies raw-body HMAC signatures with hash_equals(), and deduplicates webhook deliveries.',
    manifest: {
      schema_version: '1.0',
      slug: 'commerce-checkout-bridge',
      name: 'Checkout, Subscriptions & Webhook Fulfillment',
      version: '1.0.0',
      description:
        'Server-side checkout session creation, HMAC-verified payment webhooks, and digital order/entitlement ledger for storefronts and SaaS apps.',
      author: 'PapiHost Ecosystem Spec',
      license: 'MIT',
      min_php: '8.1',
      entry: 'plugin.php',
      capabilities: ['http_routes', 'storage', 'mcp_tools'],
      hooks: [],
      routes: [
        { method: 'POST', path: '/checkout', public: true },
        { method: 'POST', path: '/webhook', public: true },
        { method: 'GET', path: '/orders', public: false },
      ],
      mcp_tools: [
        {
          name: 'plugin_commerce_checkout_bridge_orders',
          description: 'List recent verified orders, subscription statuses, and fulfillment states.',
          read_only: true,
        },
        {
          name: 'plugin_commerce_checkout_bridge_upsert_sku',
          description: 'Create or update a sellable SKU mapping (slug, price_id, fulfillment_mode).',
          read_only: false,
        },
      ],
      settings_schema: [
        {
          key: 'provider',
          label: 'Payment Provider',
          type: 'select',
          description: 'Hosted checkout and webhook signature verification adapter.',
          options: ['stripe', 'lemonsqueezy', 'paddle'],
          default: 'stripe',
        },
        {
          key: 'success_url',
          label: 'Checkout Success Path',
          type: 'string',
          description: 'Relative path shown after completed payment.',
          default: '/checkout/success/',
        },
        {
          key: 'cancel_url',
          label: 'Checkout Cancel Path',
          type: 'string',
          description: 'Relative path shown when checkout is cancelled.',
          default: '/pricing/',
        },
      ],
      default_settings: {
        provider: 'stripe',
        success_url: '/checkout/success/',
        cancel_url: '/pricing/',
      },
    },
    corePrerequisites: [
      {
        area: 'capability',
        name: 'http_outbound (SSRF-guarded allowlist)',
        rationale: 'Cleanly permits outbound HTTPS calls to api.stripe.com / api.lemonsqueezy.com without triggering static scanner medium warnings on raw curl_exec().',
      },
      {
        area: 'capability',
        name: 'secret_ref (server-side env lookup)',
        rationale: 'Lets plugins reference named server secrets from config.php without exposing keys in settings_json.',
      },
    ],
    resolvesUseCaseIds: ['commerce-payments-webhooks'],
  },
  {
    slug: 'cache-warmer-edge',
    name: 'Selective Cache Warmer & HTTP Caching Policies',
    priority: 'P1',
    category: 'performance',
    targetTiers: ['1000'],
    appType: 'both',
    summary:
      'Path-level cache policy profiles (immutable assets, stale-while-revalidate HTML, Early Hints Link headers), selective path purge, and post-deploy hot-route pre-warming.',
    problemSolved:
      'At 100–1,000+ pages, purging an entire domain cache on deploy causes cold-start spikes and unnecessary ZIP reads, while static HTML/JS/image routes need distinct Cache-Control lifetimes.',
    architectureNotes:
      'Applies regex/prefix Cache-Control and Link preload headers in http.response_headers. Tracks hot routes and runs batched pre-warming of top-N landing/category pages after domain.published.',
    storageDesign:
      'Stores path cache policy rules, pinned warm-route lists, and last warm-run telemetry in plugin_kv.',
    securityNotes:
      'Warming requests stay confined to the local domain host, cap concurrency and execution time to stay well within PHP max_execution_time on shared hosting, and reject arbitrary external URLs.',
    manifest: {
      schema_version: '1.0',
      slug: 'cache-warmer-edge',
      name: 'Selective Cache Warmer & HTTP Caching Policies',
      version: '1.0.0',
      description:
        'Configures per-path Cache-Control / stale-while-revalidate headers, Link preload hints, and post-deploy cache warming for 100–1,000+ page sites.',
      author: 'PapiHost Ecosystem Spec',
      license: 'MIT',
      min_php: '8.1',
      entry: 'plugin.php',
      capabilities: ['http_headers', 'hooks', 'http_routes', 'storage', 'mcp_tools'],
      hooks: ['http.response_headers', 'domain.published'],
      routes: [
        { method: 'POST', path: '/warm', public: false },
        { method: 'GET', path: '/status', public: false },
      ],
      mcp_tools: [
        {
          name: 'plugin_cache_warmer_edge_status',
          description: 'Inspect path caching rules, warm-route queue size, and last pre-warm duration.',
          read_only: true,
        },
        {
          name: 'plugin_cache_warmer_edge_warm',
          description: 'Trigger a bounded pre-warm pass over top priority routes for a domain.',
          read_only: false,
        },
      ],
      settings_schema: [
        {
          key: 'html_cache_control',
          label: 'HTML Cache-Control Header',
          type: 'string',
          description: 'Cache policy emitted for HTML documents.',
          default: 'public, max-age=300, stale-while-revalidate=86400',
        },
        {
          key: 'asset_cache_control',
          label: 'Hashed Asset Cache-Control',
          type: 'string',
          description: 'Long-lived immutable policy for versioned CSS/JS/font/image assets.',
          default: 'public, max-age=31536000, immutable',
        },
        {
          key: 'max_warm_routes',
          label: 'Max Routes per Warm Pass',
          type: 'number',
          description: 'Bounded route count pre-warmed per run to protect shared-hosting CPU.',
          default: 50,
        },
      ],
      default_settings: {
        html_cache_control: 'public, max-age=300, stale-while-revalidate=86400',
        asset_cache_control: 'public, max-age=31536000, immutable',
        max_warm_routes: 50,
      },
    },
    corePrerequisites: [
      {
        area: 'capability',
        name: 'cache_purge_path (PublicPageCache granular API)',
        rationale: 'Exposes single-URI and prefix invalidation instead of full-domain cache wipes.',
      },
      {
        area: 'hook',
        name: 'cron.tick',
        rationale: 'Allows progressive batch warming of 1,000+ URLs across scheduled cron runs.',
      },
    ],
    resolvesUseCaseIds: ['selective-cache-warming-policies'],
  },
  {
    slug: 'community-comments-feedback',
    name: 'Moderated Comments, Docs Ratings & Upvotes',
    priority: 'P2',
    category: 'community',
    targetTiers: ['100', '1000'],
    appType: 'both',
    summary:
      'Drop-in page comment threads, docs "Was this helpful?" ratings, and feature/directory upvotes backed by SQLite with moderation queue and MCP triage.',
    problemSolved:
      'Editorial blogs, documentation portals, and directories rely on reader feedback and community engagement, yet static sites must otherwise bolt on heavy third-party SaaS comment widgets.',
    architectureNotes:
      'Provides a Light-DOM embed component via /_plugins/community-comments-feedback/widget.js (keeping host HTML 0 ms cacheable) backed by public GET /threads and rate-limited POST /submit endpoints plus an admin moderation MCP workflow.',
    storageDesign:
      'Stores per-page thread lists, pending moderation queues, and vote tallies scoped by domain + canonical path.',
    securityNotes:
      'Honeypot + stateless HMAC token (same pattern as Domain Forms), strict plain-text/escaped output rendering, pre-moderation default toggle, and per-IP rate limiting.',
    manifest: {
      schema_version: '1.0',
      slug: 'community-comments-feedback',
      name: 'Moderated Comments, Docs Ratings & Upvotes',
      version: '1.0.0',
      description:
        'Adds cache-friendly moderated comments, documentation helpfulness ratings, and upvote counters to any page with MCP moderation tools.',
      author: 'PapiHost Ecosystem Spec',
      license: 'MIT',
      min_php: '8.1',
      entry: 'plugin.php',
      capabilities: ['http_routes', 'storage', 'mcp_tools'],
      hooks: [],
      routes: [
        { method: 'GET', path: '/threads', public: true },
        { method: 'POST', path: '/submit', public: true },
        { method: 'POST', path: '/moderate', public: false },
      ],
      mcp_tools: [
        {
          name: 'plugin_community_comments_feedback_queue',
          description: 'List pending comments and low-rated docs pages awaiting editorial moderation.',
          read_only: true,
        },
        {
          name: 'plugin_community_comments_feedback_moderate',
          description: 'Approve, reject, or delete a submitted comment by ID.',
          read_only: false,
        },
      ],
      settings_schema: [
        {
          key: 'require_moderation',
          label: 'Require Approval Before Publishing',
          type: 'boolean',
          description: 'Hold new comments in moderation queue until approved via Console or MCP.',
          default: true,
        },
        {
          key: 'max_comment_chars',
          label: 'Max Comment Length',
          type: 'number',
          description: 'Character limit per visitor comment (100–4000).',
          default: 1500,
        },
      ],
      default_settings: {
        require_moderation: true,
        max_comment_chars: 1500,
      },
    },
    corePrerequisites: [
      {
        area: 'storage',
        name: 'storage_sqlite (indexed comments/votes)',
        rationale: 'Avoids rewriting large JSON arrays when a 1,000-page site accumulates thousands of comments.',
      },
    ],
    resolvesUseCaseIds: ['community-comments-ratings'],
  },
  {
    slug: 'forms-attachments-captcha',
    name: 'Forms File Attachments & Anti-Bot Challenge',
    priority: 'P2',
    category: 'compliance',
    targetTiers: ['10', '100', '1000'],
    appType: 'both',
    summary:
      'Extends PapiHost Domain Forms with MIME-verified file uploads (resumes, screenshots, PDFs) stored outside public/ and optional Turnstile/hCaptcha verification.',
    problemSolved:
      'Core Domain Forms handles structured text/select/date fields with honeypot + HMAC tokens, but job boards, support portals, and high-traffic 100+ page sites need file attachments and adaptive anti-bot challenges.',
    architectureNotes:
      'Mounts signed upload staging at POST /_plugins/forms-attachments-captcha/upload (storing blobs outside public/ with random UUID keys) and listens to form.submitted to attach upload receipts and verify Turnstile/hCaptcha tokens.',
    storageDesign:
      'Tracks upload metadata, SHA-256 hashes, expiry timestamps, and form submission links in plugin_kv while storing binary files in confined non-public storage.',
    securityNotes:
      'Magic-byte MIME verification (`finfo`), strict extension allowlist (PDF/PNG/JPG/WebP), strict file size caps (<= 5 MB), never places uploaded files in public/, and enforces signed admin download URLs.',
    manifest: {
      schema_version: '1.0',
      slug: 'forms-attachments-captcha',
      name: 'Forms File Attachments & Anti-Bot Challenge',
      version: '1.0.0',
      description:
        'Adds confined MIME-verified file upload slots and Turnstile/hCaptcha bot protection for high-traffic Domain Forms.',
      author: 'PapiHost Ecosystem Spec',
      license: 'MIT',
      min_php: '8.1',
      entry: 'plugin.php',
      capabilities: ['hooks', 'http_routes', 'storage', 'mcp_tools'],
      hooks: ['form.submitted'],
      routes: [
        { method: 'POST', path: '/upload', public: true },
        { method: 'GET', path: '/files', public: false },
      ],
      mcp_tools: [
        {
          name: 'plugin_forms_attachments_captcha_list',
          description: 'List uploaded form attachments with MIME type, size, and linked submission ID.',
          read_only: true,
        },
      ],
      settings_schema: [
        {
          key: 'max_upload_mb',
          label: 'Max Attachment Size (MB)',
          type: 'number',
          description: 'Hard ceiling per uploaded attachment (1–10 MB).',
          default: 5,
        },
        {
          key: 'captcha_provider',
          label: 'Anti-Bot Challenge Provider',
          type: 'select',
          description: 'Optional external challenge verifier for high-volume forms.',
          options: ['none', 'turnstile', 'hcaptcha'],
          default: 'turnstile',
        },
      ],
      default_settings: {
        max_upload_mb: 5,
        captcha_provider: 'turnstile',
      },
    },
    corePrerequisites: [
      {
        area: 'hook',
        name: 'form.before_submit (veto hook)',
        rationale:
          'Allows rejecting invalid CAPTCHA challenges before FormRuntimeHandler persists the submission or fires emails/webhooks.',
      },
    ],
    resolvesUseCaseIds: ['forms-attachments-captcha'],
  },
];

export const SCALING_USE_CASES: ScalingUseCase[] = [
  {
    id: 'multi-domain-static-delivery',
    title: 'Multi-Domain Static & Clean-URL Delivery',
    category: 'delivery-routing',
    appType: 'both',
    tiers: ['1', '10', '100', '1000'],
    introducedAt: '1',
    criticalAt: ['1', '10', '100', '1000'],
    summary:
      'Serve multiple independent domains from a single shared DocumentRoot with Single-HTML, 1-inode ZIP sites, clean directory URLs, canonical www/apex redirects, and SPA fallback.',
    whyNeededAtScale:
      'Foundation for every tier: 1-page launches use single_html, 10–100+ page sites use zip_site clean URLs (/about -> about/index.html) without exhausting shared-hosting inodes, and WebApps enable zip_spa_fallback.',
    coverageStatus: 'available_core',
    existingImplementation:
      'Fully implemented via FrontController, DomainManager, DomainRegistry (OPcache config/domains.cache.php), SingleHtmlHandler, and ZipSiteHandler with ETag/304 streaming.',
    codebaseRefs: [
      'php-src/src/Domains/SingleHtmlHandler.php',
      'php-src/src/Domains/ZipSiteHandler.php',
      'php-src/src/Domains/DomainManager.php',
      'php-src/src/Cache/DomainRegistry.php',
    ],
  },
  {
    id: 'reverse-proxy-hybrid',
    title: 'SSRF-Hardened Reverse Proxy & Hybrid Origins',
    category: 'delivery-routing',
    appType: 'both',
    tiers: ['10', '100', '1000'],
    introducedAt: '10',
    criticalAt: ['100', '1000'],
    summary:
      'Route a managed domain to an external SSR origin (Next.js, Cloud Run, headless app) with DNS IP pinning, private-IP blocking, redirect rewriting, and optional edge caching.',
    whyNeededAtScale:
      'Essential escape hatch when a 100–1,000+ page dynamic WebApp outgrows PHP shared-hosting compute while keeping domain routing, caching, and forms unified under PapiHost.',
    coverageStatus: 'available_core',
    existingImplementation:
      'Fully implemented in ReverseProxyHandler + ProxySecurityGuard (CURLOPT_RESOLVE IP pinning, RFC1918/loopback/metadata blocking, streaming caps, and PublicPageCache integration).',
    codebaseRefs: [
      'php-src/src/Domains/ReverseProxyHandler.php',
      'php-src/src/Domains/ProxySecurityGuard.php',
    ],
  },
  {
    id: 'tier1-apache-cache',
    title: 'Zero-Overhead Tier-1 Page Cache & Hybrid Inode Guard',
    category: 'observability-performance',
    appType: 'both',
    tiers: ['1', '10', '100', '1000'],
    introducedAt: '1',
    criticalAt: ['10', '100', '1000'],
    summary:
      'Materialize hot static assets into Apache .htaccess bypass cache (0 ms PHP) and store private workspace files in a hybrid SQLite BLOB (<= 64 KB) + disk store with GC cron.',
    whyNeededAtScale:
      'Shared hosts throttle PHP workers under traffic spikes. Tier-1 Apache caching absorbs viral launches (1p) and steady traffic across hundreds of hot pages (100–1,000p).',
    coverageStatus: 'available_core',
    existingImplementation:
      'Implemented in PublicPageCache, CacheStore, CacheGarbageCollector, and bin/jobs/cache_gc.php (configured with max_disk_files = 10,000 and 500 MB cap).',
    codebaseRefs: [
      'php-src/src/Cache/PublicPageCache.php',
      'php-src/src/Cache/CacheStore.php',
      'php-src/src/Cache/CacheGarbageCollector.php',
      'php-src/config/config.example.php',
    ],
  },
  {
    id: 'declarative-forms-lead-capture',
    title: 'Declarative Forms, Lead Capture & CRM Webhooks',
    category: 'forms-capture',
    appType: 'both',
    tiers: ['1', '10', '100', '1000'],
    introducedAt: '1',
    criticalAt: ['1', '10', '100'],
    summary:
      'JSON-defined waitlists, contact forms, RSVPs, and multi-form support portals with conditional fields, honeypot/HMAC anti-spam, per-domain SQLite storage, email alerts, and webhooks.',
    whyNeededAtScale:
      'Every landing page (1p) needs a waitlist/contact form; 10–100p sites run multiple distinct forms per domain without breaking static HTML caching.',
    coverageStatus: 'available_core',
    existingImplementation:
      'Fully implemented via FormManager, FormRuntimeHandler (<papihost-form> + /_forms/runtime.js), FormStore (per-domain forms.sqlite), MailService, and visual /forms-builder.',
    codebaseRefs: [
      'php-src/src/Forms/FormManager.php',
      'php-src/src/Forms/FormRuntimeHandler.php',
      'php-src/src/Forms/FormStore.php',
      'lib/formSchema.ts',
    ],
  },
  {
    id: 'security-headers-hardening',
    title: 'HTTP Security Headers (HSTS, CSP, Frame & Permissions)',
    category: 'security-compliance',
    appType: 'both',
    tiers: ['1', '10', '100', '1000'],
    introducedAt: '1',
    criticalAt: ['1', '10', '100', '1000'],
    summary:
      'Emit Strict-Transport-Security, X-Frame-Options, Referrer-Policy, Permissions-Policy, X-Content-Type-Options, and configurable CSP on every hosted domain.',
    whyNeededAtScale:
      'Protects every website and WebApp from clickjacking, MIME sniffing, and XSS from day one; supports per-domain overrides via plugin_domain_overrides.',
    coverageStatus: 'available_plugin',
    existingImplementation:
      'Shipped as built-in example plugin `security-headers` with http.response_headers hook, typed settings schema, and read-only MCP preview tool.',
    codebaseRefs: ['lib/examplePlugins.ts', 'docs/plugins/README.md'],
    existingPluginSlugs: ['security-headers'],
  },
  {
    id: 'announcement-maintenance-banner',
    title: 'Site-Wide Announcement & Scheduled Maintenance Bars',
    category: 'content-media',
    appType: 'both',
    tiers: ['1', '10', '100', '1000'],
    introducedAt: '1',
    criticalAt: ['10', '100', '1000'],
    summary:
      'Inject XSS-escaped promo notices, launch banners, or maintenance alerts across all pages without editing or re-uploading site archives.',
    whyNeededAtScale:
      'Updating a global banner across 100–1,000 static HTML pages manually is slow; runtime HTML injection toggles it instantaneously per domain.',
    coverageStatus: 'available_plugin',
    existingImplementation:
      'Shipped as built-in example plugin `maintenance-banner` using front_site.html_filter and MCP status inspection.',
    codebaseRefs: ['lib/examplePlugins.ts'],
    existingPluginSlugs: ['maintenance-banner'],
  },
  {
    id: 'seo-path-redirects',
    title: '301/302 URL Redirects & Migration Maps',
    category: 'seo-discovery',
    appType: 'website',
    tiers: ['10', '100', '1000'],
    introducedAt: '10',
    criticalAt: ['10', '100', '1000'],
    summary:
      'Preserve search equity during redesigns, URL slug renames, or campaign shortlinks via managed 301/302 redirect maps.',
    whyNeededAtScale:
      'At 10–1,000+ pages, URL restructures happen constantly; broken legacy URLs silently bleed SEO ranking without a fast pre-render redirect table.',
    coverageStatus: 'available_plugin',
    existingImplementation:
      'Shipped as built-in example plugin `seo-redirects` using front_site.before_render, isolated KV rules, and MCP upsert/list tools. (Note: at 1,000+ rules, wildcard/prefix matching and bulk CSV import are useful enhancements.)',
    codebaseRefs: ['lib/examplePlugins.ts'],
    existingPluginSlugs: ['seo-redirects'],
  },
  {
    id: 'lifecycle-audit-webhooks',
    title: 'Deployment, Domain & Form Lifecycle Audit Trail',
    category: 'automation-mcp',
    appType: 'both',
    tiers: ['1', '10', '100', '1000'],
    introducedAt: '1',
    criticalAt: ['100', '1000'],
    summary:
      'Capture domain publishes, form submissions, and plugin changes in an immutable audit trail inspectable via REST API and MCP.',
    whyNeededAtScale:
      'Critical for multi-operator teams and AI agents managing dozens of domains or 100–1,000+ page releases.',
    coverageStatus: 'available_plugin',
    existingImplementation:
      'Shipped via core storage/data/audit.log plus built-in `webhook-audit` plugin capturing 6 lifecycle hooks into isolated SQLite KV with MCP tailing.',
    codebaseRefs: ['lib/examplePlugins.ts', 'php-src/src/Security.php'],
    existingPluginSlugs: ['webhook-audit'],
  },
  {
    id: 'isolated-member-workspaces-media',
    title: 'Private Member Workspaces, SQLite DBs & Media Streaming',
    category: 'content-media',
    appType: 'webapp',
    tiers: ['10', '100', '1000'],
    introducedAt: '10',
    criticalAt: ['100', '1000'],
    summary:
      'Provide isolated per-member SQLite databases, ZIP virtual filesystems, and HTTP Range-capable authenticated media streaming.',
    whyNeededAtScale:
      'Powers multi-tenant WebApps, digital course libraries, and private media portals without leaking cross-tenant data or exploding server inodes.',
    coverageStatus: 'available_core',
    existingImplementation:
      'Implemented in MemberManager, WorkspaceManager, ZipCacheExtractor, HttpFileResponder (/workspace/{member_id}/files/{path}), and Next.js /media player.',
    codebaseRefs: [
      'php-src/src/MemberManager.php',
      'php-src/src/WorkspaceManager.php',
      'php-src/src/Cache/ZipCacheExtractor.php',
      'components/media/PublishedMediaPlayer.tsx',
    ],
  },
  {
    id: 'ai-mcp-agent-orchestration',
    title: 'AI Agent & CI/CD Publishing via Streamable HTTP MCP',
    category: 'automation-mcp',
    appType: 'both',
    tiers: ['1', '10', '100', '1000'],
    introducedAt: '1',
    criticalAt: ['10', '100', '1000'],
    summary:
      'Automate deployments, domain provisioning, form inspection, plugin rollouts, and DB queries from AI agents or CI pipelines with 3-tier RBAC and Ed25519 plugin signing.',
    whyNeededAtScale:
      'As page count and domain count grow, automated publishing, rollback, and signed plugin pipelines prevent manual ops errors.',
    coverageStatus: 'available_core',
    existingImplementation:
      'Implemented in McpServer (/mcp), Control Plane /api/mcp, Deployer (atomic ZIP deploys & rollback), and PluginSignatureVerifier (Ed25519).',
    codebaseRefs: [
      'php-src/src/McpServer.php',
      'php-src/src/Deployer.php',
      'php-src/src/Plugins/PluginSignatureVerifier.php',
    ],
  },
  {
    id: 'transactional-email-smtp',
    title: 'Transactional Email Delivery (SMTP / TLS + Rate Guard)',
    category: 'forms-capture',
    appType: 'both',
    tiers: ['1', '10', '100', '1000'],
    introducedAt: '1',
    criticalAt: ['10', '100', '1000'],
    summary:
      'Send form alerts, onboarding confirmations, and operational digests with hourly rate ceilings, domain allowlists, and delivery logs.',
    whyNeededAtScale:
      'Shared hosts aggressively suspend accounts that send unthrottled spam; guarded SMTP relay protects sender reputation across all tiers.',
    coverageStatus: 'available_core',
    existingImplementation:
      'Implemented in MailService (PHP mail() + SMTP STARTTLS/TLS, rate_limit_per_hour, allowed_domains, mail JSONL logs) and EmailsPanel.',
    codebaseRefs: ['php-src/src/MailService.php', 'components/papihost/EmailsPanel.tsx'],
  },
  {
    id: 'multi-page-sitemaps-seo',
    title: 'Multi-Page XML Sitemaps, Index Sharding & Structured SEO',
    category: 'seo-discovery',
    appType: 'both',
    tiers: ['10', '100', '1000'],
    introducedAt: '10',
    criticalAt: ['10', '100', '1000'],
    summary:
      'Automatically enumerate every HTML page in a domain, split 1,000+ URLs into sitemap indexes with lastmod dates, and inject canonical, OpenGraph, and JSON-LD metadata.',
    whyNeededAtScale:
      'A 1-page site only needs "/" in sitemap.xml. At 10, 100, and 1,000+ pages, search engines depend on complete XML sitemaps, canonical tags, and structured data to crawl deep routes.',
    coverageStatus: 'partial',
    existingImplementation:
      'Core SeoControl provides global/per-domain allow_bots toggle, robots.txt, and a single-URL "/" sitemap.xml. It does NOT index multi-page zip_site HTML entries or shard sitemaps.',
    codebaseRefs: ['php-src/src/SeoControl.php'],
    missingPluginSlugs: ['sitemap-seo-suite'],
    gapNotes:
      'SeoControl::buildSitemapXml() is hardcoded to a single root <url> entry. Build `sitemap-seo-suite` and expose a `seo.sitemap_urls` hook.',
  },
  {
    id: 'custom-404-error-pages',
    title: 'Branded 404 Error Pages & Missing-Route Recovery',
    category: 'delivery-routing',
    appType: 'both',
    tiers: ['10', '100', '1000'],
    introducedAt: '10',
    criticalAt: ['10', '100', '1000'],
    summary:
      'Serve a styled site-native 404.html page with navigation links and search suggestions instead of raw plain text when visitors hit broken URLs.',
    whyNeededAtScale:
      'At 10–1,000+ pages, mistyped links and expired URLs are inevitable; plain-text 404 responses cause instant bounce and hurt user trust.',
    coverageStatus: 'partial',
    existingImplementation:
      'ZipSiteHandler supports SPA fallback (200 index.html), but non-SPA misses return raw plain-text "404 Not Found\\n".',
    codebaseRefs: ['php-src/src/Domains/ZipSiteHandler.php', 'php-src/src/FrontController.php'],
    missingPluginSlugs: ['sitemap-seo-suite'],
    gapNotes:
      'Add `front_site.not_found` hook in FrontController/ZipSiteHandler and render domain 404.html via `sitemap-seo-suite`.',
  },
  {
    id: 'privacy-analytics-telemetry',
    title: 'Privacy-First Pageview, Funnel & 404 Analytics',
    category: 'observability-performance',
    appType: 'both',
    tiers: ['1', '10', '100', '1000'],
    introducedAt: '1',
    criticalAt: ['10', '100', '1000'],
    summary:
      'Measure pageviews, referrers, UTM campaigns, form conversion rates, and top 404 errors without cookies or external SaaS trackers.',
    whyNeededAtScale:
      'At 1–10 pages you need campaign attribution; at 100–1,000 pages you need to know which content drives traffic and which URLs are 404ing so you can add redirects.',
    coverageStatus: 'missing_plugin',
    existingImplementation:
      'Not available. Core has PHP error logs (SystemInspector) and backend audit logs (webhook-audit), but zero visitor traffic or referrer analytics.',
    codebaseRefs: ['php-src/src/SystemInspector.php', 'lib/examplePlugins.ts'],
    missingPluginSlugs: ['privacy-analytics'],
    gapNotes:
      'Requires `privacy-analytics` plugin with a cache-safe beacon endpoint (`POST /_plugins/privacy-analytics/collect`).',
  },
  {
    id: 'gdpr-consent-compliance',
    title: 'GDPR / ePrivacy Cookie Consent & Script Gating',
    category: 'security-compliance',
    appType: 'both',
    tiers: ['1', '10', '100', '1000'],
    introducedAt: '1',
    criticalAt: ['10', '100', '1000'],
    summary:
      'Present a compliant consent preference dialog, gate third-party marketing/embed scripts until opt-in, and store auditable consent receipts.',
    whyNeededAtScale:
      'Required for EU/UK websites and WebApps across all page counts whenever embeds, analytics, or chat scripts are loaded.',
    coverageStatus: 'missing_plugin',
    existingImplementation:
      'Not available in core or example plugins (maintenance-banner only displays a static notice without script gating or consent receipts).',
    codebaseRefs: ['lib/examplePlugins.ts'],
    missingPluginSlugs: ['consent-compliance'],
    gapNotes:
      'Define and ship `consent-compliance` plugin using front_site.html_filter + isolated receipt storage.',
  },
  {
    id: 'full-text-faceted-search',
    title: 'Full-Text Site Search & Faceted Filtering',
    category: 'search-navigation',
    appType: 'both',
    tiers: ['100', '1000'],
    introducedAt: '100',
    criticalAt: ['100', '1000'],
    summary:
      'Instant keyword search, highlighted snippets, and category/tag facets across documentation, blogs, directories, and product catalogs.',
    whyNeededAtScale:
      'At 100 pages visitors expect a Ctrl+K search bar; at 1,000+ pages faceted server-side search is mandatory because shipping a full JSON search index to the browser becomes multi-megabyte.',
    coverageStatus: 'missing_plugin',
    existingImplementation:
      'Not available. FileManager::searchFiles() is an admin-only code search tool, not a public site search engine.',
    codebaseRefs: ['php-src/src/FileManager.php'],
    missingPluginSlugs: ['site-search-index'],
    gapNotes:
      'Requires `site-search-index` plugin; for 1,000+ pages, also add per-plugin SQLite FTS5 capability in PluginContext.',
  },
  {
    id: 'dynamic-content-collections-cms',
    title: 'Dynamic Content Collections, Markdown CMS & Pagination',
    category: 'content-media',
    appType: 'both',
    tiers: ['100', '1000'],
    introducedAt: '100',
    criticalAt: ['100', '1000'],
    summary:
      'Author, schedule, paginate, and publish 100–1,000+ articles, docs pages, or directory listings from SQLite without rebuilding and uploading a monolithic static ZIP.',
    whyNeededAtScale:
      'Static ZIP deployment shines at 1–50 pages, but hits upload friction at 100+ pages and runs into default max_zip_files (5,000) and max_zip_bytes (50 MB) ceilings at 1,000+ pages.',
    coverageStatus: 'missing_plugin',
    existingImplementation:
      'Not available. Current domain modes serve whole static ZIPs, single HTML, or upstream reverse proxies.',
    codebaseRefs: ['php-src/src/Domains/ZipSiteHandler.php', 'php-src/config/config.example.php'],
    missingPluginSlugs: ['content-collections-cms'],
    gapNotes:
      'Requires `content-collections-cms` plugin plus per-plugin relational SQLite support and granular PublicPageCache path invalidation.',
  },
  {
    id: 'rss-atom-feeds',
    title: 'RSS / Atom & JSON Syndication Feeds',
    category: 'seo-discovery',
    appType: 'website',
    tiers: ['100', '1000'],
    introducedAt: '100',
    criticalAt: ['100', '1000'],
    summary:
      'Auto-generate valid /rss.xml, /atom.xml, and /feed.json feeds for blogs, changelogs, podcasts, and newsrooms.',
    whyNeededAtScale:
      'At 100–1,000+ editorial pages, syndication feeds power newsletters, aggregators, and subscriber retention.',
    coverageStatus: 'missing_plugin',
    existingImplementation: 'Not available dynamically (must be hand-built statically inside a ZIP site today).',
    codebaseRefs: ['php-src/src/SeoControl.php'],
    missingPluginSlugs: ['content-collections-cms'],
    gapNotes: 'Bundled cleanly into `content-collections-cms` whenever content entries are published.',
  },
  {
    id: 'end-user-auth-rbac',
    title: 'Front-Site Visitor Authentication, Sessions & Gated Routes',
    category: 'auth-members',
    appType: 'webapp',
    tiers: ['10', '100', '1000'],
    introducedAt: '10',
    criticalAt: ['100', '1000'],
    summary:
      'Public browser login/signup, magic links, signed HttpOnly cookies, and role-gated routes for SaaS WebApps, courses, and client portals.',
    whyNeededAtScale:
      'Essential for any WebApp with user accounts, paid courses, or private customer dashboards scaling from 10 to 1,000+ gated pages/views.',
    coverageStatus: 'partial',
    existingImplementation:
      'Core MemberManager + WorkspaceManager manage admin-provisioned MCP/API members and Bearer workspace tokens, NOT public front-site login forms, browser sessions, or route gating.',
    codebaseRefs: ['php-src/src/MemberManager.php', 'php-src/src/WorkspaceManager.php'],
    missingPluginSlugs: ['webapp-auth-gate'],
    gapNotes:
      'Requires `webapp-auth-gate` plugin and delegated `mail_send` capability in PluginContext for magic-link delivery.',
  },
  {
    id: 'i18n-localization-hreflang',
    title: 'Multi-Language Routing (i18n) & Hreflang SEO',
    category: 'i18n-localization',
    appType: 'both',
    tiers: ['10', '100', '1000'],
    introducedAt: '10',
    criticalAt: ['100', '1000'],
    summary:
      'Accept-Language negotiation, locale switcher persistence, localized route prefixes (/en/, /fr/, /de/), and automatic hreflang link tags.',
    whyNeededAtScale:
      'Translating a 20-page site into 5 languages immediately creates a 100-page site; without hreflang and Vary headers, search engines penalize duplicate content and caches serve wrong languages.',
    coverageStatus: 'missing_plugin',
    existingImplementation: 'Not available in core FrontController, ZipSiteHandler, or example plugins.',
    codebaseRefs: ['php-src/src/FrontController.php', 'php-src/src/Domains/ZipSiteHandler.php'],
    missingPluginSlugs: ['i18n-locale-router'],
    gapNotes: 'Implement `i18n-locale-router` using front_site.before_render, http.response_headers, and front_site.html_filter.',
  },
  {
    id: 'commerce-payments-webhooks',
    title: 'E-Commerce Checkout, Subscriptions & Payment Webhooks',
    category: 'commerce-payments',
    appType: 'both',
    tiers: ['10', '100', '1000'],
    introducedAt: '10',
    criticalAt: ['100', '1000'],
    summary:
      'Server-side checkout session creation, HMAC-verified Stripe/Lemon Squeezy/Paddle webhooks, order tracking, and digital product or SaaS seat fulfillment.',
    whyNeededAtScale:
      'Monetized sites (digital downloads at 10p, course/SaaS subscriptions at 100p, storefronts at 1,000p) require server-side webhook verification and secure secret handling.',
    coverageStatus: 'missing_plugin',
    existingImplementation: 'Not available in core or plugins.',
    codebaseRefs: ['php-src/config/config.example.php'],
    missingPluginSlugs: ['commerce-checkout-bridge'],
    gapNotes: 'Implement `commerce-checkout-bridge` plus core secret_ref and SSRF-allowlisted outbound HTTP helper.',
  },
  {
    id: 'selective-cache-warming-policies',
    title: 'Selective Cache Purge, Pre-Warming & Cache-Control Policies',
    category: 'observability-performance',
    appType: 'both',
    tiers: ['1000'],
    introducedAt: '1000',
    criticalAt: ['1000'],
    summary:
      'Granular per-path/prefix cache invalidation, post-deploy hot-route warming, stale-while-revalidate headers, and immutable asset cache policies.',
    whyNeededAtScale:
      'Flushing the entire PublicPageCache on every update causes cold-cache latency across 100–1,000+ pages and spikes PHP CPU on shared hosting.',
    coverageStatus: 'partial',
    existingImplementation:
      'Core PublicPageCache provides full-domain cache purge on deploy and a single public_default_ttl_sec (3600s) setting, without per-path policies or automated warming.',
    codebaseRefs: ['php-src/src/Cache/PublicPageCache.php', 'php-src/config/config.example.php'],
    missingPluginSlugs: ['cache-warmer-edge'],
    gapNotes: 'Implement `cache-warmer-edge` and add granular single-path purge methods to PublicPageCache.',
  },
  {
    id: 'community-comments-ratings',
    title: 'Moderated Comments, Docs Helpfulness & Upvote Boards',
    category: 'content-media',
    appType: 'both',
    tiers: ['100', '1000'],
    introducedAt: '100',
    criticalAt: ['100', '1000'],
    summary:
      'First-party page comments, docs feedback ratings, and public roadmap/directory voting with spam protection and MCP moderation queues.',
    whyNeededAtScale:
      'Turns passive 100–1,000 page blogs, docs, and directories into living communities without injecting heavy third-party tracking scripts.',
    coverageStatus: 'missing_plugin',
    existingImplementation: 'Not available in core or example plugins.',
    codebaseRefs: ['php-src/src/Forms/FormRuntimeHandler.php'],
    missingPluginSlugs: ['community-comments-feedback'],
    gapNotes: 'Implement `community-comments-feedback` using cache-safe Light-DOM widget + SQLite moderation queue.',
  },
  {
    id: 'forms-attachments-captcha',
    title: 'Form File Attachments & Adaptive CAPTCHA Challenges',
    category: 'forms-capture',
    appType: 'both',
    tiers: ['10', '100', '1000'],
    introducedAt: '10',
    criticalAt: ['100', '1000'],
    summary:
      'Accept MIME-verified PDF/image attachments on job, quote, and support forms, and add optional Turnstile/hCaptcha challenges for high-traffic endpoints.',
    whyNeededAtScale:
      'Honeypot + min-submit timing blocks simple bots at 1–10 pages, while 100–1,000 page sites attract targeted spam and require file upload workflows.',
    coverageStatus: 'partial',
    existingImplementation:
      'Core Domain Forms supports 9 structured field types + honeypot + HMAC token + rate limits, but does not include file upload fields or external CAPTCHA verification.',
    codebaseRefs: ['lib/formSchema.ts', 'php-src/src/Forms/FormRuntimeHandler.php'],
    missingPluginSlugs: ['forms-attachments-captcha'],
    gapNotes: 'Implement `forms-attachments-captcha` and add a `form.before_submit` veto hook in FormRuntimeHandler.',
  },
];

export const CORE_RUNTIME_GAPS: Array<{
  id: string;
  area: CoreRuntimePrerequisite['area'];
  title: string;
  currentState: string;
  proposedUpgrade: string;
  unblocksPlugins: string[];
}> = [
  {
    id: 'core-storage-sqlite',
    area: 'storage',
    title: 'Per-Plugin Sandboxed SQLite Tables & FTS5 (`storage_sqlite`)',
    currentState:
      'PluginStore currently offers `plugin_kv` (key/JSON-blob storage with per-value size caps) in `storage/data/plugins.sqlite`.',
    proposedUpgrade:
      'Expose a capability-gated per-plugin SQLite file (`storage/plugins/data/<slug>.sqlite`, IONOS-safe DELETE journal mode) with FTS5 full-text indexing for 1,000+ page catalogs, search indices, and comments.',
    unblocksPlugins: ['site-search-index', 'content-collections-cms', 'webapp-auth-gate', 'community-comments-feedback'],
  },
  {
    id: 'core-seo-404-hooks',
    area: 'hook',
    title: 'Native SEO & Error Hooks (`seo.sitemap_urls`, `front_site.not_found`)',
    currentState:
      'SeoControl hardcodes a single root URL in `buildSitemapXml()`, and ZipSiteHandler emits plain-text `404 Not Found` on non-SPA misses.',
    proposedUpgrade:
      'Add `seo.sitemap_urls`, `seo.robots_txt`, and `front_site.not_found` to ALLOWED_PLUGIN_HOOKS and dispatch them inside SeoControl and FrontController.',
    unblocksPlugins: ['sitemap-seo-suite', 'privacy-analytics'],
  },
  {
    id: 'core-cron-hook',
    area: 'hook',
    title: 'Scheduled Background Hook (`cron.tick`)',
    currentState:
      'Core `bin/cron.php` runs static allowlisted scripts (`cache_gc`, `cache_stats`), but plugins cannot subscribe to scheduled intervals.',
    proposedUpgrade:
      'Add a `plugin_cron` allowlisted cron job that dispatches `cron.tick` inside Throwable circuit-breaker boundaries for analytics compaction, scheduled CMS publishing, and batch cache warming.',
    unblocksPlugins: ['privacy-analytics', 'cache-warmer-edge', 'content-collections-cms'],
  },
  {
    id: 'core-zip-manifest-cache-api',
    area: 'capability',
    title: 'Read-Only ZIP Manifest & Granular Cache Purge (`domain_zip_manifest`, `cache_purge_path`)',
    currentState:
      'PluginContext cannot inspect servable HTML paths inside `site.zip` or purge individual URIs from `PublicPageCache`.',
    proposedUpgrade:
      'Add read-only `listDomainRoutes($host)` and `purgePublicCachePath($host, $uri)` helpers on PluginContext gated by dedicated manifest capabilities.',
    unblocksPlugins: ['sitemap-seo-suite', 'site-search-index', 'cache-warmer-edge', 'content-collections-cms'],
  },
  {
    id: 'core-mail-outbound-secrets',
    area: 'capability',
    title: 'Delegated Mail, Outbound HTTP Allowlist & Secret Refs (`mail_send`, `http_outbound`, `secret_ref`)',
    currentState:
      'Plugins calling `curl_exec()` trigger medium static-scanner warnings, and plugins have no direct access to core `MailService` or server-only env secrets.',
    proposedUpgrade:
      'Provide `$ctx->sendMail()`, `$ctx->httpRequest()` (backed by `ProxySecurityGuard`), and `$ctx->getSecret($alias)` bound to `config/config.php` profiles (matching `git_credentials`).',
    unblocksPlugins: ['webapp-auth-gate', 'commerce-checkout-bridge', 'forms-attachments-captcha'],
  },
  {
    id: 'core-form-veto-hook',
    area: 'hook',
    title: 'Pre-Submit Form Veto Hook (`form.before_submit`)',
    currentState:
      '`form.submitted` fires only after a submission is accepted and persisted.',
    proposedUpgrade:
      'Dispatch `form.before_submit` before persistence/actions so plugins can enforce Turnstile/hCaptcha checks or custom business validation.',
    unblocksPlugins: ['forms-attachments-captcha'],
  },
];

export function getScaleTierById(id: ScaleTierId): ScaleTierProfile {
  return SCALE_TIERS.find((t) => t.id === id) ?? SCALE_TIERS[0];
}

export function getMissingPluginBySlug(slug: string): MissingPluginBlueprint | undefined {
  const clean = slug.trim().toLowerCase();
  return MISSING_PLUGINS.find((p) => p.slug === clean);
}

export function filterScalingUseCases(options: UseCaseFilterOptions = {}): ScalingUseCase[] {
  const tier = options.tier ?? 'all';
  const appType = options.appType ?? 'all';
  const category = options.category ?? 'all';
  const status = options.status ?? 'all';
  const query = (options.query ?? '').trim().toLowerCase();

  return SCALING_USE_CASES.filter((uc) => {
    if (tier !== 'all' && !uc.tiers.includes(tier)) return false;
    if (appType !== 'all' && uc.appType !== 'both' && uc.appType !== appType) return false;
    if (category !== 'all' && uc.category !== category) return false;
    if (status !== 'all' && uc.coverageStatus !== status) return false;
    if (!query) return true;

    const haystack = [
      uc.title,
      uc.summary,
      uc.whyNeededAtScale,
      uc.existingImplementation,
      uc.gapNotes ?? '',
      USE_CASE_CATEGORY_LABELS[uc.category],
      ...(uc.codebaseRefs ?? []),
      ...(uc.existingPluginSlugs ?? []),
      ...(uc.missingPluginSlugs ?? []),
    ]
      .join(' ')
      .toLowerCase();

    return haystack.includes(query);
  });
}

export function getMissingPluginsForTier(tierId: ScaleTierId): MissingPluginBlueprint[] {
  return MISSING_PLUGINS.filter((p) => p.targetTiers.includes(tierId));
}

export function computeTierReadiness(tierId: ScaleTierId): TierReadinessSummary {
  const tierCases = SCALING_USE_CASES.filter((uc) => uc.tiers.includes(tierId));
  let availableCoreCount = 0;
  let availablePluginCount = 0;
  let partialCount = 0;
  let missingPluginCount = 0;

  for (const uc of tierCases) {
    switch (uc.coverageStatus) {
      case 'available_core':
        availableCoreCount++;
        break;
      case 'available_plugin':
        availablePluginCount++;
        break;
      case 'partial':
        partialCount++;
        break;
      case 'missing_plugin':
        missingPluginCount++;
        break;
    }
  }

  const readyCount = availableCoreCount + availablePluginCount;
  const weightedScore = readyCount + partialCount * 0.5;
  const readinessPercent =
    tierCases.length > 0 ? Math.round((weightedScore / tierCases.length) * 100) : 0;

  return {
    tierId,
    totalUseCases: tierCases.length,
    availableCoreCount,
    availablePluginCount,
    partialCount,
    missingPluginCount,
    readyCount,
    readinessPercent,
    requiredMissingPlugins: getMissingPluginsForTier(tierId),
  };
}

export function computeAllTierReadiness(): TierReadinessSummary[] {
  return SCALE_TIERS.map((tier) => computeTierReadiness(tier.id));
}

export function validateAllMissingPluginManifests(): Array<{
  slug: string;
  ok: boolean;
  errors: string[];
  warnings: string[];
}> {
  return MISSING_PLUGINS.map((plugin) => {
    const res = validatePluginManifest(plugin.manifest);
    return {
      slug: plugin.slug,
      ok: res.ok,
      errors: res.errors,
      warnings: res.warnings,
    };
  });
}

export function buildPluginBriefMarkdown(plugin: MissingPluginBlueprint): string {
  const tiersLabel = plugin.targetTiers
    .map((t) => (t === '1000' ? '1,000+ pages' : `${t} ${t === '1' ? 'page' : 'pages'}`))
    .join(', ');

  const prereqLines =
    plugin.corePrerequisites.length > 0
      ? plugin.corePrerequisites
          .map((p) => `- **${p.area.toUpperCase()} — \`${p.name}\`**: ${p.rationale}`)
          .join('\n')
      : '- None — implementable immediately on current PapiHost Plugin Manifest v1.0 runtime.';

  return [
    `# Plugin Specification: ${plugin.name} (\`${plugin.slug}\`)`,
    '',
    `- **Priority**: ${plugin.priority}`,
    `- **Target Scale**: ${tiersLabel}`,
    `- **Surface**: ${plugin.appType}`,
    `- **Capabilities**: ${plugin.manifest.capabilities.map((c) => `\`${c}\``).join(', ')}`,
    '',
    `## Problem Solved`,
    plugin.problemSolved,
    '',
    `## Runtime Architecture`,
    plugin.architectureNotes,
    '',
    `## Storage & Security`,
    `- **Storage**: ${plugin.storageDesign}`,
    `- **Security**: ${plugin.securityNotes}`,
    '',
    `## Core Runtime Prerequisites`,
    prereqLines,
    '',
    `## Validated \`plugin.json\` (Manifest v1.0)`,
    '```json',
    JSON.stringify(plugin.manifest, null, 2),
    '```',
    '',
  ].join('\n');
}
