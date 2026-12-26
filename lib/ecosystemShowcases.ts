import type { ExamplePluginDefinition } from './plugins/types';
import type { SampleSiteDefinition, SampleSiteId } from './sampleSites';

export type EcosystemDomainMode = 'plugin_site' | 'zip_site';

export type EcosystemRequestLayer =
  | 'apache_cache'
  | 'framework_core'
  | 'site_app_static'
  | 'site_app_api'
  | 'site_app_ssr'
  | 'companion_plugin';

export interface EcosystemFrameworkFeature {
  name: string;
  role: string;
}

export interface EcosystemCompanionPlugin {
  slug: string;
  role: string;
  scope: 'host-wide' | 'domain-allowlist';
}

export interface EcosystemRequestRoute {
  method: 'GET' | 'POST';
  path: string;
  layer: EcosystemRequestLayer;
  summary: string;
}

export interface EcosystemMcpStep {
  step: string;
  tool: string;
  args: Record<string, unknown>;
}

export interface EcosystemStackBlueprint {
  id: string;
  title: string;
  tagline: string;
  audience: string;
  domainMode: EcosystemDomainMode;
  sampleHost: string;
  secondaryHost?: string;
  siteAppSlug: string | null;
  sampleSiteId?: SampleSiteId;
  mountPrefix: string | null;
  storageModel: string;
  cacheStrategy: string;
  safeModeBehavior: string;
  frameworkFeatures: EcosystemFrameworkFeature[];
  companionPlugins: EcosystemCompanionPlugin[];
  requestFlow: EcosystemRequestRoute[];
  mcpPlaybook: EcosystemMcpStep[];
}

export const ECOSYSTEM_SHOWCASES: EcosystemStackBlueprint[] = [
  {
    id: 'saas-status-incident-hub',
    title: 'SaaS Status & Incident Hub',
    tagline:
      'Public uptime portal combining a 1-inode Site App, Core /_forms subscriber intake, dynamic /incident/<id> SSR, and host-wide security & audit plugins.',
    audience: 'SaaS Operations',
    domainMode: 'plugin_site',
    sampleHost: 'status.acme-cloud.example',
    siteAppSlug: 'status-portal-site',
    mountPrefix: '/api',
    storageModel:
      'Per-domain SQLite (components, incidents, subscribers) + Core Forms submission log',
    cacheStrategy:
      'Tier-1 Apache 0 ms cache on /assets/*; Cache-Control: no-store on /api/* and /incident/*',
    safeModeBehavior:
      'Graceful static shell fallback (safe_mode_static_fallback: true) keeps uptime UI reachable',
    frameworkFeatures: [
      {
        name: '1-Inode Site ZIP Runtime',
        role: 'Serves site/index.html and /assets/* directly from an immutable site.zip without inode bloat.',
      },
      {
        name: 'Core Forms Engine (/_forms/subscribe)',
        role: 'Validates site/.papihost/forms/subscribe.json with honeypot + rate limiting and emits form.submitted.',
      },
      {
        name: 'Per-Domain SQLite + Pre-Upgrade Snapshots',
        role: 'Isolates status-portal-site.sqlite per domain and snapshots data before every SemVer upgrade.',
      },
      {
        name: 'Dynamic SSR + Sitemap Hook Bus',
        role: 'Dispatches front_site.not_found for /incident/<id> and feeds permalinks to seo.sitemap_urls.',
      },
    ],
    companionPlugins: [
      {
        slug: 'security-headers',
        role: 'Emits HSTS, X-Frame-Options, and strict Referrer-Policy on every HTML & API response.',
        scope: 'host-wide',
      },
      {
        slug: 'maintenance-banner',
        role: 'Injects an urgent top-of-page incident banner across status & marketing domains during outages.',
        scope: 'domain-allowlist',
      },
      {
        slug: 'sitemap-seo-suite',
        role: 'Auto-merges /incident/<id> URLs emitted by status-portal-site into /sitemap.xml.',
        scope: 'domain-allowlist',
      },
      {
        slug: 'webhook-audit',
        role: 'Captures form.submitted, domain.published, and plugin lifecycle events in a rolling audit trail.',
        scope: 'host-wide',
      },
      {
        slug: 'cache-warmer-edge',
        role: 'Pre-warms static /assets/* cache entries immediately after every release or rollback.',
        scope: 'host-wide',
      },
    ],
    requestFlow: [
      {
        method: 'GET',
        path: '/assets/styles.css',
        layer: 'apache_cache',
        summary: 'Served at 0 ms from Tier-1 Apache disk cache with immutable cache headers.',
      },
      {
        method: 'GET',
        path: '/',
        layer: 'site_app_static',
        summary: 'Served from 1-inode site.zip; filtered by security-headers and maintenance-banner.',
      },
      {
        method: 'GET',
        path: '/api/status',
        layer: 'site_app_api',
        summary: 'Clean mount_prefix route reading per-domain SQLite components, incidents & subscribers.',
      },
      {
        method: 'GET',
        path: '/incident/1',
        layer: 'site_app_ssr',
        summary: 'Handled by front_site.not_found SSR hook with escaped HTML and Cache-Control: no-store.',
      },
      {
        method: 'POST',
        path: '/_forms/subscribe',
        layer: 'framework_core',
        summary: 'Core Forms validates subscribe.json and fires form.submitted -> Site App SQLite + webhook-audit.',
      },
      {
        method: 'GET',
        path: '/sitemap.xml',
        layer: 'companion_plugin',
        summary: 'sitemap-seo-suite aggregates static pages plus dynamic /incident/<id> URLs via seo.sitemap_urls.',
      },
    ],
    mcpPlaybook: [
      {
        step: '1. Install companion security & audit plugins host-wide',
        tool: 'papihost_plugins_install',
        args: {
          host_id: 'prod-host',
          url: 'https://control.example.com/api/plugins/examples/security-headers/zip',
          activate: true,
        },
      },
      {
        step: '2. Deploy status-portal-site directly to status.acme-cloud.example',
        tool: 'papihost_domains_plugin_site_deploy',
        args: {
          host_id: 'prod-host',
          host: 'status.acme-cloud.example',
          url: 'https://control.example.com/api/plugins/examples/status-portal-site/zip',
          activate: true,
        },
      },
      {
        step: '3. Sync declarative subscribe.json form from site.zip into Core Forms',
        tool: 'papihost_forms_sync',
        args: {
          host_id: 'prod-host',
          domain: 'status.acme-cloud.example',
        },
      },
      {
        step: '4. Publish a live incident via the Site App MCP tool',
        tool: 'papihost_plugins_mcp_call',
        args: {
          host_id: 'prod-host',
          tool_name: 'plugin_status_portal_site_post_incident',
          arguments: {
            title: 'API Gateway Latency Spike (eu-west)',
            summary: 'Mitigating elevated p95 response times; static sites remain unaffected.',
            severity: 'minor',
            state: 'monitoring',
          },
        },
      },
    ],
  },
  {
    id: 'multi-brand-docs-kb',
    title: 'Multi-Brand Docs & Knowledge Base',
    tagline:
      'Install one Site App ZIP and bind it across production & beta domains with independent SemVer pins, opt-in Tier-1 HTML caching, SEO redirects, and locale routing.',
    audience: 'Multi-Brand Product Docs',
    domainMode: 'plugin_site',
    sampleHost: 'docs.brand-a.example',
    secondaryHost: 'docs-beta.brand-b.example',
    siteAppSlug: 'docs-kb-site',
    mountPrefix: '/api',
    storageModel:
      'Independent per-domain SQLite per bound host (brand-a and brand-b never share articles)',
    cacheStrategy:
      'Opt-in cache_html: true for static docs (/docs/getting-started.html); dynamic exclusions for /api/* & /docs/*',
    safeModeBehavior:
      'Graceful static fallback keeps pre-rendered static quickstart guides readable during Safe Mode',
    frameworkFeatures: [
      {
        name: '1-to-Many Domain Binding & SemVer Pinning',
        role: 'Bind docs.brand-a.example to v1.0.0 and docs-beta.brand-b.example to v1.1.0 from one plugin install.',
      },
      {
        name: 'Opt-In Tier-1 HTML Caching (cache_html: true)',
        role: 'Caches static HTML pages on disk while excluding /api/search and /api/feedback via dynamic_paths.',
      },
      {
        name: 'Per-Domain Settings Overrides',
        role: 'Customizes product_name and default_locale per brand without duplicating code.',
      },
      {
        name: 'Atomic Domain Rollback',
        role: 'Reverts a single brand domain to plugin_previous_version and purges its cache in one call.',
      },
    ],
    companionPlugins: [
      {
        slug: 'sitemap-seo-suite',
        role: 'Publishes unified /sitemap.xml merging static HTML guides with SQLite /docs/<slug> SSR entries.',
        scope: 'domain-allowlist',
      },
      {
        slug: 'seo-redirects',
        role: 'Maintains 301 redirects for renamed legacy documentation paths before front-site rendering.',
        scope: 'domain-allowlist',
      },
      {
        slug: 'i18n-locale-router',
        role: 'Routes /en/, /fr/, and /de/ visitors with hreflang metadata and clean locale fallbacks.',
        scope: 'domain-allowlist',
      },
      {
        slug: 'site-search-index',
        role: 'Indexes static HTML docs alongside Site App SQLite search for unified discovery.',
        scope: 'domain-allowlist',
      },
      {
        slug: 'privacy-analytics',
        role: 'Tracks cookieless readership and most-viewed documentation articles with zero third-party scripts.',
        scope: 'host-wide',
      },
    ],
    requestFlow: [
      {
        method: 'GET',
        path: '/docs/getting-started.html',
        layer: 'apache_cache',
        summary: 'Static doc cached by Tier-1 Apache because cache_html: true is enabled in plugin.json.',
      },
      {
        method: 'GET',
        path: '/legacy/v1-setup',
        layer: 'companion_plugin',
        summary: 'seo-redirects intercepts via front_site.before_render and returns 301 -> /docs/deploy-site-app.',
      },
      {
        method: 'GET',
        path: '/api/search?q=cache',
        layer: 'site_app_api',
        summary: 'Queries this brand domain isolated SQLite articles table (never cached on disk).',
      },
      {
        method: 'GET',
        path: '/docs/tier1-cache-rules',
        layer: 'site_app_ssr',
        summary: 'Rendered dynamically via front_site.not_found with per-brand product_name settings.',
      },
      {
        method: 'POST',
        path: '/_forms/doc-request',
        layer: 'framework_core',
        summary: 'Core Forms validates topic requests and notifies docs-kb-site via form.submitted.',
      },
    ],
    mcpPlaybook: [
      {
        step: '1. Install docs-kb-site once on the shared host',
        tool: 'papihost_plugins_install',
        args: {
          host_id: 'prod-host',
          url: 'https://control.example.com/api/plugins/examples/docs-kb-site/zip',
          activate: true,
        },
      },
      {
        step: '2. Bind Brand A production docs pinned to 1.0.0',
        tool: 'papihost_domains_plugin_site_bind',
        args: {
          host_id: 'prod-host',
          host: 'docs.brand-a.example',
          plugin_slug: 'docs-kb-site',
          plugin_version: '1.0.0',
        },
      },
      {
        step: '3. Apply Brand A domain settings override and allowlist scope',
        tool: 'papihost_plugins_set_domain_scope',
        args: {
          host_id: 'prod-host',
          slug: 'docs-kb-site',
          domain_scope_mode: 'allowlist',
          scoped_domains: ['docs.brand-a.example', 'docs-beta.brand-b.example'],
          domain_overrides: {
            'docs.brand-a.example': {
              enabled: true,
              settings: { product_name: 'Brand A Docs', default_locale: 'en' },
            },
          },
        },
      },
      {
        step: '4. Publish a new KB article via MCP tool',
        tool: 'papihost_plugins_mcp_call',
        args: {
          host_id: 'prod-host',
          tool_name: 'plugin_docs_kb_site_upsert_article',
          arguments: {
            slug: 'edge-rollback',
            title: 'Zero-Downtime Rollbacks',
            category: 'operations',
            body: 'Roll back any bound domain atomically using papihost_domains_plugin_site_rollback.',
          },
        },
      },
    ],
  },
  {
    id: 'agency-client-portal-hub',
    title: 'Agency Client Portal & Brief Intake',
    tagline:
      'Protected SPA Site App using a custom /app-api prefix, auth gate, hardened Core Forms intake bridged to SQLite, and strict Safe Mode 503 protection.',
    audience: 'Client & Agency Portals',
    domainMode: 'plugin_site',
    sampleHost: 'portal.northstar.example',
    siteAppSlug: 'client-portal-site',
    mountPrefix: '/app-api',
    storageModel:
      'Per-domain SQLite (projects + synced project briefs) isolated per client portal host',
    cacheStrategy:
      'cache_html: false (strict no-store on SPA & /app-api/*); static assets only in Tier-1 cache',
    safeModeBehavior:
      'Strict 503 Maintenance Mode (safe_mode_static_fallback: false) prevents unauthenticated exposure',
    frameworkFeatures: [
      {
        name: 'Custom API Mount Prefix (/app-api)',
        role: 'Demonstrates non-default clean API mounting validated against reserved framework prefixes.',
      },
      {
        name: 'SPA Routing Fallback (spa_fallback: true)',
        role: 'Serves site/index.html for client-side routes without intercepting /app-api/* or /_forms/*.',
      },
      {
        name: 'Core Forms -> Plugin Hook Bridge',
        role: 'Validates project-brief.json via /_forms/project-brief and writes directly into portal SQLite.',
      },
      {
        name: 'Strict Safe Mode Fail-Closed',
        role: 'Returns HTTP 503 if plugins Safe Mode triggers so auth-gated portals never fall back open.',
      },
    ],
    companionPlugins: [
      {
        slug: 'webapp-auth-gate',
        role: 'Enforces session & role access control before front-site rendering on portal routes.',
        scope: 'domain-allowlist',
      },
      {
        slug: 'forms-attachments-captcha',
        role: 'Adds anti-spam verification and attachment validation to /_forms/project-brief.',
        scope: 'domain-allowlist',
      },
      {
        slug: 'consent-compliance',
        role: 'Renders GDPR cookie/consent banner and records visitor preference state.',
        scope: 'host-wide',
      },
      {
        slug: 'security-headers',
        role: 'Enforces X-Frame-Options: DENY and HSTS for sensitive client workspaces.',
        scope: 'host-wide',
      },
      {
        slug: 'webhook-audit',
        role: 'Logs every project brief submission and settings update for client compliance.',
        scope: 'host-wide',
      },
    ],
    requestFlow: [
      {
        method: 'GET',
        path: '/milestones/q2',
        layer: 'companion_plugin',
        summary: 'webapp-auth-gate verifies session on front_site.before_render before SPA HTML is served.',
      },
      {
        method: 'GET',
        path: '/milestones/q2',
        layer: 'site_app_static',
        summary: 'Authorized request resolves to site/index.html via spa_fallback: true from site.zip.',
      },
      {
        method: 'GET',
        path: '/app-api/projects',
        layer: 'site_app_api',
        summary: 'Custom /app-api mount prefix queries per-domain SQLite deliverables table.',
      },
      {
        method: 'POST',
        path: '/_forms/project-brief',
        layer: 'framework_core',
        summary: 'forms-attachments-captcha checks form.before_submit, Core Forms stores lead, Site App syncs brief.',
      },
    ],
    mcpPlaybook: [
      {
        step: '1. Deploy client-portal-site to portal.northstar.example',
        tool: 'papihost_domains_plugin_site_deploy',
        args: {
          host_id: 'prod-host',
          host: 'portal.northstar.example',
          url: 'https://control.example.com/api/plugins/examples/client-portal-site/zip',
          activate: true,
        },
      },
      {
        step: '2. Scope webapp-auth-gate strictly to portal.northstar.example',
        tool: 'papihost_plugins_set_domain_scope',
        args: {
          host_id: 'prod-host',
          slug: 'webapp-auth-gate',
          domain_scope_mode: 'allowlist',
          scoped_domains: ['portal.northstar.example'],
        },
      },
      {
        step: '3. Add a client deliverable via Site App MCP tool',
        tool: 'papihost_plugins_mcp_call',
        args: {
          host_id: 'prod-host',
          tool_name: 'plugin_client_portal_site_add_project',
          arguments: {
            client_name: 'Helios Energy',
            milestone: 'Production Cutover & Audit Sign-off',
            stage: 'review',
            due_date: '2026-06-10',
          },
        },
      },
    ],
  },
  {
    id: 'domain-notes-changelog-microapp',
    title: 'Domain Notes & Changelog Micro-App',
    tagline:
      'Minimal reference Site App starter combining a 1-inode static UI, /api/items CRUD, dynamic /note/<id> SSR, and lightweight host plugins.',
    audience: 'Product Changelog Micro-App',
    domainMode: 'plugin_site',
    sampleHost: 'changelog.product.example',
    siteAppSlug: 'site-app-starter',
    mountPrefix: '/api',
    storageModel: 'Per-domain SQLite (notes table) + plugin.upgraded version metadata in KV',
    cacheStrategy: 'Tier-1 cache on /assets/*; dynamic no-store on /api/items and /note/<id>',
    safeModeBehavior: 'Fail-closed 503 during emergency Safe Mode (safe_mode_static_fallback: false)',
    frameworkFeatures: [
      {
        name: 'Reference Manifest v1.1 Blueprint',
        role: 'Clean minimal template separating site/ static files from root plugin.php.',
      },
      {
        name: 'Per-Domain CRUD + Dynamic SSR',
        role: 'Combines GET/POST/DELETE /api/items with front_site.not_found HTML rendering at /note/<id>.',
      },
      {
        name: 'Upgrade Lifecycle Hook',
        role: 'Runs plugin.upgraded migrations automatically after pre-upgrade SQLite snapshotting.',
      },
    ],
    companionPlugins: [
      {
        slug: 'security-headers',
        role: 'Hardens every changelog page and JSON endpoint with HSTS and nosniff headers.',
        scope: 'host-wide',
      },
      {
        slug: 'privacy-analytics',
        role: 'Measures release-note views without cookies or external tracking scripts.',
        scope: 'host-wide',
      },
      {
        slug: 'seo-redirects',
        role: 'Redirects /releases -> / so legacy links land cleanly on the changelog feed.',
        scope: 'domain-allowlist',
      },
    ],
    requestFlow: [
      {
        method: 'GET',
        path: '/',
        layer: 'site_app_static',
        summary: 'Serves site/index.html from immutable 1-inode site.zip.',
      },
      {
        method: 'GET',
        path: '/api/items',
        layer: 'site_app_api',
        summary: 'Returns JSON changelog items from storage/domains/<host>/data/site-app-starter.sqlite.',
      },
      {
        method: 'GET',
        path: '/note/1',
        layer: 'site_app_ssr',
        summary: 'Renders standalone shareable HTML page via front_site.not_found.',
      },
    ],
    mcpPlaybook: [
      {
        step: '1. Deploy site-app-starter directly to changelog.product.example',
        tool: 'papihost_domains_plugin_site_deploy',
        args: {
          host_id: 'prod-host',
          host: 'changelog.product.example',
          url: 'https://control.example.com/api/plugins/examples/site-app-starter/zip',
          activate: true,
        },
      },
      {
        step: '2. Publish a release entry over MCP',
        tool: 'papihost_plugins_mcp_call',
        args: {
          host_id: 'prod-host',
          tool_name: 'plugin_site_app_starter_add_item',
          arguments: {
            title: 'Site App v1.1 GA',
            body: 'Per-domain SQLite isolation and atomic domain rollbacks are now live.',
            tag: 'release',
          },
        },
      },
    ],
  },
  {
    id: 'static-marketing-plus-plugins',
    title: 'Zero-PHP Static Marketing Site + Plugin Layer',
    tagline:
      'Contrast blueprint showing when to stay in pure zip_site mode: 0 ms Apache static delivery enhanced by host-level Core Forms and companion plugins without writing custom PHP.',
    audience: 'High-Velocity Marketing & Leads',
    domainMode: 'zip_site',
    sampleHost: 'www.vektor-cloud.example',
    siteAppSlug: null,
    sampleSiteId: 'saas-waitlist',
    mountPrefix: null,
    storageModel: 'Immutable 1-inode static ZIP + Core Forms SQLite (no custom Site App DB needed)',
    cacheStrategy: 'Full Tier-1 Apache 0 ms disk caching on HTML and static assets',
    safeModeBehavior:
      'Static site remains 100% online at 0 ms even when plugins Safe Mode disables all plugin hooks',
    frameworkFeatures: [
      {
        name: 'ZipSiteHandler (1-Inode Static Site)',
        role: 'Publishes pure HTML/CSS/JS bundles (like saas-waitlist) with zero PHP inside the site ZIP.',
      },
      {
        name: 'Tier-1 Apache 0 ms Page Cache',
        role: 'Bypasses PHP entirely on cache hits for maximum throughput on shared hosting.',
      },
      {
        name: 'Declarative Core Forms (/_forms/waitlist)',
        role: 'Handles waitlist signups, rate limiting, and webhook/email dispatch natively.',
      },
    ],
    companionPlugins: [
      {
        slug: 'security-headers',
        role: 'Injects production HSTS/CSP headers via http.response_headers on cache fill.',
        scope: 'host-wide',
      },
      {
        slug: 'consent-compliance',
        role: 'Adds lightweight GDPR consent notice via front_site.html_filter without touching site HTML.',
        scope: 'domain-allowlist',
      },
      {
        slug: 'privacy-analytics',
        role: 'Collects cookieless landing-page conversion metrics locally on your shared host.',
        scope: 'host-wide',
      },
      {
        slug: 'sitemap-seo-suite',
        role: 'Generates /sitemap.xml and /robots.txt directly from the published static site ZIP manifest.',
        scope: 'domain-allowlist',
      },
      {
        slug: 'maintenance-banner',
        role: 'Enables instant launch announcements across static pages with zero re-builds.',
        scope: 'domain-allowlist',
      },
    ],
    requestFlow: [
      {
        method: 'GET',
        path: '/',
        layer: 'apache_cache',
        summary: 'After initial render (with security-headers & consent-compliance), Apache serves cached HTML in 0 ms.',
      },
      {
        method: 'POST',
        path: '/_forms/waitlist',
        layer: 'framework_core',
        summary: 'Core Forms validates waitlist.json, enforces rate limits, stores submission, and triggers hooks.',
      },
      {
        method: 'GET',
        path: '/sitemap.xml',
        layer: 'companion_plugin',
        summary: 'sitemap-seo-suite inspects ZipSite manifest entries via domain_zip_manifest capability.',
      },
    ],
    mcpPlaybook: [
      {
        step: '1. Publish the static saas-waitlist ZIP to www.vektor-cloud.example',
        tool: 'papihost_domains_zip_publish',
        args: {
          host_id: 'prod-host',
          host: 'www.vektor-cloud.example',
          url: 'https://control.example.com/api/samples/saas-waitlist/zip',
        },
      },
      {
        step: '2. Scope consent-compliance and sitemap-seo-suite to the marketing domain',
        tool: 'papihost_plugins_set_domain_scope',
        args: {
          host_id: 'prod-host',
          slug: 'sitemap-seo-suite',
          domain_scope_mode: 'allowlist',
          scoped_domains: ['www.vektor-cloud.example'],
        },
      },
      {
        step: '3. Purge Tier-1 cache after updating campaign banner copy',
        tool: 'papihost_domains_purge_cache',
        args: {
          host_id: 'prod-host',
          host: 'www.vektor-cloud.example',
        },
      },
    ],
  },
];

export function filterEcosystemShowcases(
  stacks: EcosystemStackBlueprint[],
  query: string,
  mode: 'all' | EcosystemDomainMode = 'all'
): EcosystemStackBlueprint[] {
  const q = query.trim().toLowerCase();
  return stacks.filter((stack) => {
    if (mode !== 'all' && stack.domainMode !== mode) {
      return false;
    }
    if (!q) return true;
    const haystack = [
      stack.id,
      stack.title,
      stack.tagline,
      stack.audience,
      stack.sampleHost,
      stack.siteAppSlug || '',
      stack.sampleSiteId || '',
      stack.storageModel,
      ...stack.frameworkFeatures.map((f) => `${f.name} ${f.role}`),
      ...stack.companionPlugins.map((p) => `${p.slug} ${p.role}`),
      ...stack.requestFlow.map((r) => `${r.path} ${r.summary}`),
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

export interface EcosystemValidationResult {
  ok: boolean;
  errors: string[];
}

export function validateEcosystemShowcases(
  stacks: EcosystemStackBlueprint[],
  examplePlugins: ExamplePluginDefinition[],
  sampleSites: SampleSiteDefinition[]
): EcosystemValidationResult {
  const errors: string[] = [];
  const seenIds = new Set<string>();
  const pluginMap = new Map(examplePlugins.map((p) => [p.slug, p]));
  const sampleMap = new Map(sampleSites.map((s) => [s.id, s]));

  for (const stack of stacks) {
    if (seenIds.has(stack.id)) {
      errors.push(`Duplicate ecosystem stack id "${stack.id}".`);
    }
    seenIds.add(stack.id);

    if (stack.domainMode === 'plugin_site') {
      if (!stack.siteAppSlug) {
        errors.push(`Stack "${stack.id}" uses plugin_site mode without a siteAppSlug.`);
      } else {
        const plugin = pluginMap.get(stack.siteAppSlug);
        if (!plugin) {
          errors.push(`Stack "${stack.id}" references unknown siteAppSlug "${stack.siteAppSlug}".`);
        } else if (!plugin.manifest.site) {
          errors.push(`Stack "${stack.id}" references "${stack.siteAppSlug}" which is not a Site App (missing manifest.site).`);
        }
      }
    } else if (stack.sampleSiteId && !sampleMap.has(stack.sampleSiteId)) {
      errors.push(`Stack "${stack.id}" references unknown sampleSiteId "${stack.sampleSiteId}".`);
    }

    for (const companion of stack.companionPlugins) {
      if (!pluginMap.has(companion.slug)) {
        errors.push(`Stack "${stack.id}" references unknown companion plugin "${companion.slug}".`);
      }
    }

    if (stack.frameworkFeatures.length === 0) {
      errors.push(`Stack "${stack.id}" must declare at least one framework feature.`);
    }
    if (stack.requestFlow.length === 0) {
      errors.push(`Stack "${stack.id}" must declare at least one request flow route.`);
    }
    if (stack.mcpPlaybook.length === 0) {
      errors.push(`Stack "${stack.id}" must declare at least one MCP playbook step.`);
    }
    for (const step of stack.mcpPlaybook) {
      if (!step.tool.startsWith('papihost_') && !step.tool.startsWith('plugin_')) {
        errors.push(`Stack "${stack.id}" has invalid MCP tool name "${step.tool}".`);
      }
    }
  }

  return { ok: errors.length === 0, errors };
}
