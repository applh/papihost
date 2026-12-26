import JSZip from 'jszip';
import type { PluginManifest } from './pluginManifest';
import {
  type ExamplePluginCategory,
  type ExamplePluginDefinition,
} from './plugins/types';
import { privacyAnalyticsPlugin } from './plugins/privacyAnalyticsPlugin';
import { consentCompliancePlugin } from './plugins/consentCompliancePlugin';
import { i18nLocaleRouterPlugin } from './plugins/i18nLocaleRouterPlugin';
import { sitemapSeoSuitePlugin } from './plugins/sitemapSeoSuitePlugin';
import { siteSearchIndexPlugin } from './plugins/siteSearchIndexPlugin';
import { contentCollectionsCmsPlugin } from './plugins/contentCollectionsCmsPlugin';
import { webappAuthGatePlugin } from './plugins/webappAuthGatePlugin';
import { commerceCheckoutBridgePlugin } from './plugins/commerceCheckoutBridgePlugin';
import { cacheWarmerEdgePlugin } from './plugins/cacheWarmerEdgePlugin';
import { communityCommentsPlugin } from './plugins/communityCommentsPlugin';
import { formsAttachmentsCaptchaPlugin } from './plugins/formsAttachmentsCaptchaPlugin';
import { siteAppStarterPlugin } from './plugins/siteAppStarterPlugin';
import { statusPortalSitePlugin } from './plugins/statusPortalSitePlugin';
import { docsKbSitePlugin } from './plugins/docsKbSitePlugin';
import { clientPortalSitePlugin } from './plugins/clientPortalSitePlugin';

export type { ExamplePluginCategory, ExamplePluginDefinition };

const securityHeadersManifest: PluginManifest = {
  schema_version: '1.0',
  slug: 'security-headers',
  name: 'Security Headers Pro',
  version: '1.0.0',
  description:
    'Injects configurable HTTP security headers (HSTS, CSP, Referrer-Policy, Permissions-Policy, X-Frame-Options) on every front-site response.',
  author: 'PapiHost Core',
  license: 'MIT',
  min_php: '8.1',
  entry: 'plugin.php',
  capabilities: ['http_headers', 'hooks', 'mcp_tools'],
  hooks: ['http.response_headers'],
  routes: [],
  mcp_tools: [
    {
      name: 'plugin_security_headers_preview',
      description: 'Preview the exact HTTP security headers emitted by Security Headers Pro.',
      read_only: true,
    },
  ],
  settings_schema: [
    {
      key: 'hsts_max_age',
      label: 'HSTS Max-Age (seconds)',
      type: 'number',
      description: 'Strict-Transport-Security max-age value (0 to omit HSTS).',
      default: 31536000,
    },
    {
      key: 'x_frame_options',
      label: 'X-Frame-Options',
      type: 'select',
      description: 'Controls whether hosted pages can be embedded in iframes.',
      options: ['DENY', 'SAMEORIGIN'],
      default: 'SAMEORIGIN',
    },
    {
      key: 'referrer_policy',
      label: 'Referrer-Policy',
      type: 'string',
      description: 'Referrer header policy emitted to browsers.',
      default: 'strict-origin-when-cross-origin',
    },
    {
      key: 'permissions_policy',
      label: 'Permissions-Policy',
      type: 'string',
      description: 'Browser feature restrictions.',
      default: 'geolocation=(), microphone=(), camera=()',
    },
    {
      key: 'content_security_policy',
      label: 'Content-Security-Policy (optional)',
      type: 'string',
      description: 'Optional CSP header value (leave empty to skip).',
      default: '',
    },
  ],
  default_settings: {
    hsts_max_age: 31536000,
    x_frame_options: 'SAMEORIGIN',
    referrer_policy: 'strict-origin-when-cross-origin',
    permissions_policy: 'geolocation=(), microphone=(), camera=()',
    content_security_policy: '',
  },
};

const securityHeadersPhp = `<?php
declare(strict_types=1);

use PapiHost\\Plugins\\PluginContext;

return static function (PluginContext $ctx): void {
    $buildHeaders = static function (PluginContext $c): array {
        $out = [];
        $hsts = (int) $c->getSetting('hsts_max_age', 31536000);
        if ($hsts > 0) {
            $out['Strict-Transport-Security'] = 'max-age=' . $hsts . '; includeSubDomains';
        }
        $xfo = strtoupper(trim((string) $c->getSetting('x_frame_options', 'SAMEORIGIN')));
        if (in_array($xfo, ['DENY', 'SAMEORIGIN'], true)) {
            $out['X-Frame-Options'] = $xfo;
        }
        $ref = trim((string) $c->getSetting('referrer_policy', 'strict-origin-when-cross-origin'));
        if ($ref !== '') {
            $out['Referrer-Policy'] = $ref;
        }
        $perm = trim((string) $c->getSetting('permissions_policy', 'geolocation=(), microphone=(), camera=()'));
        if ($perm !== '') {
            $out['Permissions-Policy'] = $perm;
        }
        $csp = trim((string) $c->getSetting('content_security_policy', ''));
        if ($csp !== '') {
            $out['Content-Security-Policy'] = $csp;
        }
        $out['X-Content-Type-Options'] = 'nosniff';
        return $out;
    };

    $ctx->on('http.response_headers', static function (array $headers, array $req, PluginContext $c) use ($buildHeaders): array {
        return array_merge($headers, $buildHeaders($c));
    });

    $ctx->registerMcpTool(
        'plugin_security_headers_preview',
        'Preview the exact HTTP security headers emitted by Security Headers Pro.',
        ['type' => 'object', 'properties' => new \\stdClass()],
        static function (array $args, PluginContext $c) use ($buildHeaders): array {
            return [
                'plugin' => $c->slug(),
                'version' => $c->version(),
                'headers' => $buildHeaders($c),
            ];
        },
        true
    );
};
`;

const maintenanceBannerManifest: PluginManifest = {
  schema_version: '1.0',
  slug: 'maintenance-banner',
  name: 'Announcement & Maintenance Banner',
  version: '1.0.0',
  description:
    'Injects a clean, XSS-escaped announcement or scheduled maintenance notice bar into hosted HTML pages without editing site files.',
  author: 'PapiHost Core',
  license: 'MIT',
  min_php: '8.1',
  entry: 'plugin.php',
  capabilities: ['front_site_inject', 'hooks', 'mcp_tools'],
  hooks: ['front_site.html_filter'],
  routes: [],
  mcp_tools: [
    {
      name: 'plugin_maintenance_banner_status',
      description: 'Inspect whether the HTML announcement banner is currently active and preview its text.',
      read_only: true,
    },
  ],
  settings_schema: [
    {
      key: 'banner_active',
      label: 'Show Banner',
      type: 'boolean',
      description: 'Toggle banner injection on hosted HTML responses.',
      default: true,
    },
    {
      key: 'message',
      label: 'Banner Message',
      type: 'string',
      description: 'Plain-text announcement displayed to site visitors.',
      required: true,
      default: 'Scheduled maintenance this Sunday at 02:00 UTC.',
    },
    {
      key: 'tone',
      label: 'Visual Tone',
      type: 'select',
      description: 'Color scheme applied to the announcement bar.',
      options: ['info', 'amber', 'slate'],
      default: 'info',
    },
    {
      key: 'link_url',
      label: 'Optional Status URL',
      type: 'string',
      description: 'Optional https:// link shown beside the message.',
      default: '',
    },
    {
      key: 'link_label',
      label: 'Link Label',
      type: 'string',
      description: 'Anchor text when Status URL is provided.',
      default: 'View status',
    },
  ],
  default_settings: {
    banner_active: true,
    message: 'Scheduled maintenance this Sunday at 02:00 UTC.',
    tone: 'info',
    link_url: '',
    link_label: 'View status',
  },
};

const maintenanceBannerPhp = `<?php
declare(strict_types=1);

use PapiHost\\Plugins\\PluginContext;

return static function (PluginContext $ctx): void {
    $ctx->on('front_site.html_filter', static function (string $html, array $req, PluginContext $c): string {
        if (!$c->getSetting('banner_active', true)) {
            return $html;
        }
        $msg = trim((string) $c->getSetting('message', ''));
        if ($msg === '') {
            return $html;
        }

        $tone = (string) $c->getSetting('tone', 'info');
        $palette = match ($tone) {
            'amber' => ['bg' => '#fffbeb', 'fg' => '#92400e', 'border' => '#fde68a'],
            'slate' => ['bg' => '#0f172a', 'fg' => '#f8fafc', 'border' => '#1e293b'],
            default => ['bg' => '#eff6ff', 'fg' => '#1e3a8a', 'border' => '#bfdbfe'],
        };

        $safeMsg = htmlspecialchars($msg, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $linkHtml = '';
        $linkUrl = trim((string) $c->getSetting('link_url', ''));
        if ($linkUrl !== '' && preg_match('#^https?://#i', $linkUrl) === 1) {
            $safeUrl = htmlspecialchars($linkUrl, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
            $safeLabel = htmlspecialchars(trim((string) $c->getSetting('link_label', 'Learn more')) ?: 'Learn more', ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
            $linkHtml = ' <a href="' . $safeUrl . '" style="color:inherit;text-decoration:underline;font-weight:600;margin-left:8px;">' . $safeLabel . '</a>';
        }

        $banner = '<div data-papihost-plugin="maintenance-banner" style="background:' . $palette['bg']
            . ';color:' . $palette['fg']
            . ';border-bottom:1px solid ' . $palette['border']
            . ';padding:10px 16px;text-align:center;font:500 13px/1.4 system-ui,-apple-system,sans-serif;">'
            . $safeMsg . $linkHtml . '</div>';

        if (preg_match('/<body\\b[^>]*>/i', $html, $matches, PREG_OFFSET_CAPTURE) === 1) {
            $insertPos = $matches[0][1] + strlen($matches[0][0]);
            return substr($html, 0, $insertPos) . $banner . substr($html, $insertPos);
        }

        return $banner . $html;
    });

    $ctx->registerMcpTool(
        'plugin_maintenance_banner_status',
        'Inspect whether the HTML announcement banner is currently active and preview its text.',
        ['type' => 'object', 'properties' => new \\stdClass()],
        static function (array $args, PluginContext $c): array {
            return [
                'plugin' => $c->slug(),
                'banner_active' => (bool) $c->getSetting('banner_active', true),
                'tone' => (string) $c->getSetting('tone', 'info'),
                'message' => (string) $c->getSetting('message', ''),
                'link_url' => (string) $c->getSetting('link_url', ''),
            ];
        },
        true
    );
};
`;

const seoRedirectsManifest: PluginManifest = {
  schema_version: '1.0',
  slug: 'seo-redirects',
  name: 'SEO Redirect Rules',
  version: '1.0.0',
  description:
    'Manages 301/302 path redirect rules in isolated SQLite KV storage, intercepts matching front-site routes, and exposes admin HTTP and MCP tools.',
  author: 'PapiHost Core',
  license: 'MIT',
  min_php: '8.1',
  entry: 'plugin.php',
  capabilities: ['hooks', 'http_routes', 'storage', 'mcp_tools'],
  hooks: ['front_site.before_render'],
  routes: [
    {
      method: 'GET',
      path: '/rules',
      public: false,
    },
  ],
  mcp_tools: [
    {
      name: 'plugin_seo_redirects_list',
      description: 'List all configured 301/302 redirect rules stored by SEO Redirect Rules.',
      read_only: true,
    },
    {
      name: 'plugin_seo_redirects_upsert',
      description: 'Create or update a 301/302 redirect rule for a relative path (e.g. /old -> /new).',
      read_only: false,
    },
  ],
  settings_schema: [
    {
      key: 'default_status',
      label: 'Default Redirect Status',
      type: 'select',
      description: 'HTTP status code used when a rule does not specify one.',
      options: ['301', '302'],
      default: '301',
    },
    {
      key: 'preserve_query_string',
      label: 'Preserve Query String',
      type: 'boolean',
      description: 'Carry incoming query parameters to the redirect destination.',
      default: true,
    },
  ],
  default_settings: {
    default_status: '301',
    preserve_query_string: true,
  },
};

const seoRedirectsPhp = `<?php
declare(strict_types=1);

use PapiHost\\Plugins\\PluginContext;

return static function (PluginContext $ctx): void {
    $loadRules = static function (PluginContext $c): array {
        $raw = $c->kvGet('rules', []);
        return is_array($raw) ? $raw : [];
    };

    $isSafeTarget = static function (string $target): bool {
        if ($target === '' || preg_match('/[\\r\\n]/', $target) === 1) {
            return false;
        }
        if (str_starts_with($target, '/') && !str_starts_with($target, '//')) {
            return true;
        }
        return preg_match('#^https://[a-zA-Z0-9.-]+(/.*)?$#', $target) === 1;
    };

    $ctx->on('front_site.before_render', static function (array $req, PluginContext $c) use ($loadRules, $isSafeTarget): ?array {
        $path = '/' . ltrim((string) ($req['path'] ?? '/'), '/');
        $rules = $loadRules($c);
        if (!isset($rules[$path]) || !is_array($rules[$path])) {
            return null;
        }

        $rule = $rules[$path];
        $target = trim((string) ($rule['to'] ?? ''));
        if (!$isSafeTarget($target)) {
            return null;
        }

        $status = (int) ($rule['status'] ?? $c->getSetting('default_status', '301'));
        if ($status !== 301 && $status !== 302) {
            $status = 301;
        }

        return [
            'status' => $status,
            'headers' => [
                'Location' => $target,
                'Cache-Control' => $status === 301 ? 'public, max-age=3600' : 'no-store',
                'X-PapiHost-Plugin' => 'seo-redirects',
            ],
            'body' => '',
        ];
    });

    $ctx->route('GET', '/rules', static function (array $req, PluginContext $c) use ($loadRules): array {
        $rules = $loadRules($c);
        return [
            'ok' => true,
            'count' => count($rules),
            'rules' => $rules,
        ];
    }, false);

    $ctx->registerMcpTool(
        'plugin_seo_redirects_list',
        'List all configured 301/302 redirect rules stored by SEO Redirect Rules.',
        ['type' => 'object', 'properties' => new \\stdClass()],
        static function (array $args, PluginContext $c) use ($loadRules): array {
            $rules = $loadRules($c);
            return [
                'count' => count($rules),
                'rules' => $rules,
            ];
        },
        true
    );

    $ctx->registerMcpTool(
        'plugin_seo_redirects_upsert',
        'Create or update a 301/302 redirect rule for a relative path (e.g. /old -> /new).',
        [
            'type' => 'object',
            'properties' => [
                'from' => ['type' => 'string', 'description' => 'Source relative path starting with /.'],
                'to' => ['type' => 'string', 'description' => 'Destination relative path or https:// URL.'],
                'status' => ['type' => 'integer', 'description' => 'HTTP status code (301 or 302).'],
            ],
            'required' => ['from', 'to'],
        ],
        static function (array $args, PluginContext $c) use ($loadRules, $isSafeTarget): array {
            $from = '/' . ltrim(trim((string) ($args['from'] ?? '')), '/');
            $to = trim((string) ($args['to'] ?? ''));
            $status = (int) ($args['status'] ?? $c->getSetting('default_status', '301'));
            if ($from === '/' || strlen($from) > 200) {
                throw new \\InvalidArgumentException('from must be a non-root relative path under 200 chars.');
            }
            if (!$isSafeTarget($to)) {
                throw new \\InvalidArgumentException('to must be a relative path (not //) or an https:// URL.');
            }
            if ($status !== 301 && $status !== 302) {
                $status = 301;
            }

            $rules = $loadRules($c);
            $rules[$from] = [
                'to' => $to,
                'status' => $status,
                'updated_at' => gmdate('c'),
            ];
            $c->kvSet('rules', $rules);

            return [
                'ok' => true,
                'from' => $from,
                'rule' => $rules[$from],
                'total_rules' => count($rules),
            ];
        },
        false
    );
};
`;

const webhookAuditManifest: PluginManifest = {
  schema_version: '1.0',
  slug: 'webhook-audit',
  name: 'Lifecycle Audit Recorder',
  version: '1.0.0',
  description:
    'Subscribes to plugin, domain, and form lifecycle hooks, records a rolling JSON audit buffer in isolated KV storage, and exposes an admin route + MCP tool.',
  author: 'PapiHost Core',
  license: 'MIT',
  min_php: '8.1',
  entry: 'plugin.php',
  capabilities: ['hooks', 'http_routes', 'storage', 'mcp_tools'],
  hooks: [
    'plugin.installed',
    'plugin.enabled',
    'plugin.disabled',
    'plugin.settings_updated',
    'domain.published',
    'form.submitted',
  ],
  routes: [
    {
      method: 'GET',
      path: '/recent',
      public: false,
    },
  ],
  mcp_tools: [
    {
      name: 'plugin_webhook_audit_tail',
      description: 'Read recent lifecycle events captured by Lifecycle Audit Recorder.',
      read_only: true,
    },
  ],
  settings_schema: [
    {
      key: 'max_entries',
      label: 'Rolling Buffer Size',
      type: 'number',
      description: 'Maximum number of recent audit events retained in SQLite KV storage (10-500).',
      default: 100,
    },
    {
      key: 'tag',
      label: 'Environment Tag',
      type: 'string',
      description: 'Environment label attached to every recorded event.',
      default: 'production',
    },
  ],
  default_settings: {
    max_entries: 100,
    tag: 'production',
  },
};

const webhookAuditPhp = `<?php
declare(strict_types=1);

use PapiHost\\Plugins\\PluginContext;

return static function (PluginContext $ctx): void {
    $record = static function (string $eventName, array $payload, PluginContext $c): void {
        $max = max(10, min(500, (int) $c->getSetting('max_entries', 100)));
        $tag = trim((string) $c->getSetting('tag', 'production')) ?: 'production';
        $entries = $c->kvGet('events', []);
        if (!is_array($entries)) {
            $entries = [];
        }
        array_unshift($entries, [
            'ts' => gmdate('c'),
            'tag' => $tag,
            'event' => $eventName,
            'payload' => $payload,
        ]);
        if (count($entries) > $max) {
            $entries = array_slice($entries, 0, $max);
        }
        $c->kvSet('events', $entries);
    };

    $subscribed = [
        'plugin.installed',
        'plugin.enabled',
        'plugin.disabled',
        'plugin.settings_updated',
        'domain.published',
        'form.submitted',
    ];

    foreach ($subscribed as $hook) {
        $ctx->on($hook, static function (array $payload, PluginContext $c) use ($hook, $record): void {
            $record($hook, $payload, $c);
        });
    }

    $ctx->route('GET', '/recent', static function (array $req, PluginContext $c): array {
        $entries = $c->kvGet('events', []);
        return [
            'ok' => true,
            'count' => is_array($entries) ? count($entries) : 0,
            'events' => is_array($entries) ? array_slice($entries, 0, 50) : [],
        ];
    }, false);

    $ctx->registerMcpTool(
        'plugin_webhook_audit_tail',
        'Read recent lifecycle events captured by Lifecycle Audit Recorder.',
        [
            'type' => 'object',
            'properties' => [
                'limit' => ['type' => 'integer', 'description' => 'Max recent events to return (default 20).'],
            ],
        ],
        static function (array $args, PluginContext $c): array {
            $limit = max(1, min(100, (int) ($args['limit'] ?? 20)));
            $entries = $c->kvGet('events', []);
            if (!is_array($entries)) {
                $entries = [];
            }
            return [
                'total_stored' => count($entries),
                'events' => array_slice($entries, 0, $limit),
            ];
        },
        true
    );
};
`;

function makeExample(
  id: string,
  category: ExamplePluginDefinition['category'],
  summary: string,
  highlights: string[],
  testScenario: string,
  manifest: PluginManifest,
  phpCode: string,
  readme: string
): ExamplePluginDefinition {
  return {
    id,
    slug: manifest.slug,
    name: manifest.name,
    version: manifest.version,
    category,
    summary,
    highlights,
    testScenario,
    manifest,
    files: {
      'plugin.json': JSON.stringify(manifest, null, 2) + '\n',
      'plugin.php': phpCode,
      'README.md': readme,
    },
  };
}

export const EXAMPLE_PLUGINS: ExamplePluginDefinition[] = [
  makeExample(
    'security-headers',
    'security',
    'Hardens every hosted site response with HSTS, X-Frame-Options, Referrer-Policy, Permissions-Policy, and optional CSP.',
    ['http.response_headers hook', 'Typed settings schema', 'Read-only MCP preview tool'],
    'Install via ZIP upload or 1-click button, enable, then call plugin_security_headers_preview over MCP or inspect response headers on any managed domain.',
    securityHeadersManifest,
    securityHeadersPhp,
    `# Security Headers Pro\n\nAdds strict HTTP security headers on every PapiHost front-site response via \`http.response_headers\`.\n\n## MCP Tool\n- \`plugin_security_headers_preview\` (read-only): previews active headers based on current settings.\n`
  ),
  makeExample(
    'maintenance-banner',
    'frontend',
    'Injects a dismissible, XSS-escaped announcement bar after <body> on hosted HTML pages with zero changes to site files.',
    ['front_site.html_filter hook', 'XSS-safe output escaping', 'Toggleable via MCP settings'],
    'Install, customize the message/tone via papihost_plugins_set_settings, enable, and check any hosted HTML page or call plugin_maintenance_banner_status.',
    maintenanceBannerManifest,
    maintenanceBannerPhp,
    `# Announcement & Maintenance Banner\n\nInjects an escaped HTML notice bar into front-site pages using \`front_site.html_filter\`.\n\n## MCP Tool\n- \`plugin_maintenance_banner_status\` (read-only): returns current banner status and message.\n`
  ),
  makeExample(
    'seo-redirects',
    'seo',
    'Stores 301/302 path redirect rules in per-plugin SQLite KV storage and short-circuits matching front-site requests.',
    ['front_site.before_render short-circuit', 'Isolated KV store + /_plugins route', 'Read & write MCP tools'],
    'Install, enable, add a rule via MCP tool plugin_seo_redirects_upsert ({ from: "/legacy", to: "/docs", status: 301 }), and verify GET /_plugins/seo-redirects/rules.',
    seoRedirectsManifest,
    seoRedirectsPhp,
    `# SEO Redirect Rules\n\nIntercepts front-site paths with \`front_site.before_render\` and returns validated 301/302 redirects backed by isolated SQLite KV storage.\n\n## Routes\n- \`GET /_plugins/seo-redirects/rules\` (admin auth required)\n\n## MCP Tools\n- \`plugin_seo_redirects_list\` (read-only)\n- \`plugin_seo_redirects_upsert\` (write)\n`
  ),
  makeExample(
    'webhook-audit',
    'observability',
    'Listens to plugin, domain, and form lifecycle events and maintains a rolling audit feed in SQLite KV storage.',
    ['6 lifecycle event hooks', 'Admin-protected /_plugins/webhook-audit/recent', 'MCP tail tool'],
    'Install and enable first, then install or update settings on another plugin and call plugin_webhook_audit_tail to verify captured events.',
    webhookAuditManifest,
    webhookAuditPhp,
    `# Lifecycle Audit Recorder\n\nCaptures \`plugin.*\`, \`domain.published\`, and \`form.submitted\` lifecycle hooks into an isolated SQLite KV ring buffer.\n\n## Routes\n- \`GET /_plugins/webhook-audit/recent\` (admin auth required)\n\n## MCP Tool\n- \`plugin_webhook_audit_tail\` (read-only)\n`
  ),
  // Sprint 1 — Immediate Wins (1p & 10p Tiers)
  privacyAnalyticsPlugin,
  consentCompliancePlugin,
  i18nLocaleRouterPlugin,
  // Sprint 3 — Growth & Discovery (10p & 100p Tiers)
  sitemapSeoSuitePlugin,
  siteSearchIndexPlugin,
  contentCollectionsCmsPlugin,
  // Sprint 4 — WebApp Core, Commerce & 1,000p+ Operations
  webappAuthGatePlugin,
  commerceCheckoutBridgePlugin,
  cacheWarmerEdgePlugin,
  // Sprint 5 — Engagement & Hardened Forms
  communityCommentsPlugin,
  formsAttachmentsCaptchaPlugin,
  // Site Apps (plugin_site) Showcase Suite
  siteAppStarterPlugin,
  statusPortalSitePlugin,
  docsKbSitePlugin,
  clientPortalSitePlugin,
];

export function getExamplePluginById(id: string): ExamplePluginDefinition | undefined {
  const clean = id.trim().toLowerCase();
  return EXAMPLE_PLUGINS.find((p) => p.id === clean || p.slug === clean);
}

const DETERMINISTIC_PLUGIN_ZIP_DATE = new Date('2026-01-15T00:00:00.000Z');

export async function buildExamplePluginZip(id: string): Promise<Buffer> {
  const plugin = getExamplePluginById(id);
  if (!plugin) {
    throw new Error(`Unknown example plugin: ${id}`);
  }
  const zip = new JSZip();
  const sortedPaths = Object.keys(plugin.files).sort();
  for (const relativePath of sortedPaths) {
    zip.file(relativePath, plugin.files[relativePath], {
      date: DETERMINISTIC_PLUGIN_ZIP_DATE,
    });
  }
  return zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}
