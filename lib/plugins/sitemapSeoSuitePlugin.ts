import type { PluginManifest } from '../pluginManifest';
import { createPluginDefinition } from './types';

export const sitemapSeoSuiteManifest: PluginManifest = {
  schema_version: '1.0',
  slug: 'sitemap-seo-suite',
  name: 'Multi-Page Sitemap & SEO Suite',
  version: '1.0.0',
  description:
    'Auto-discovers every HTML route in site.zip archives for multi-page sitemap.xml generation, injects canonical/OG/Twitter/JSON-LD meta tags, customizes robots.txt, and serves branded 404 pages.',
  author: 'PapiHost Core',
  license: 'MIT',
  min_php: '8.1',
  entry: 'plugin.php',
  capabilities: ['hooks', 'front_site_inject', 'domain_zip_manifest', 'storage', 'mcp_tools'],
  hooks: [
    'seo.sitemap_urls',
    'seo.robots_txt',
    'front_site.html_filter',
    'front_site.not_found',
    'domain.published',
  ],
  routes: [],
  mcp_tools: [
    {
      name: 'plugin_sitemap_seo_suite_audit',
      description: 'Inspect discovered sitemap URLs, robots.txt overrides, and structured data status for a domain.',
      read_only: true,
    },
    {
      name: 'plugin_sitemap_seo_suite_rebuild',
      description: 'Force refresh of the cached sitemap route index from the domain site.zip archive.',
      read_only: false,
    },
  ],
  settings_schema: [
    {
      key: 'site_name',
      label: 'Site / Brand Name',
      type: 'string',
      description: 'Used in og:site_name, JSON-LD Organization/WebSite schema, and branded 404 pages.',
      default: 'PapiHost Site',
    },
    {
      key: 'default_og_image',
      label: 'Default OpenGraph Image URL',
      type: 'string',
      description: 'Fallback HTTPS image URL for og:image and twitter:image tags.',
      default: '',
    },
    {
      key: 'extra_robots_disallow',
      label: 'Extra robots.txt Disallow Paths (JSON array)',
      type: 'json',
      description: 'Additional paths disallowed to crawlers (e.g. ["/drafts/", "/private/"]).',
      default: [],
    },
    {
      key: 'enable_json_ld',
      label: 'Inject JSON-LD WebSite Schema',
      type: 'boolean',
      description: 'Emit Schema.org WebSite JSON-LD structured data in <head>.',
      default: true,
    },
    {
      key: 'branded_404',
      label: 'Serve Branded 404 Page on Misses',
      type: 'boolean',
      description: 'Provide a clean, accessible HTML 404 page via front_site.not_found when no custom 404.html exists.',
      default: true,
    },
  ],
  default_settings: {
    site_name: 'PapiHost Site',
    default_og_image: '',
    extra_robots_disallow: [],
    enable_json_ld: true,
    branded_404: true,
  },
};

const sitemapSeoSuitePhp = `<?php
declare(strict_types=1);

use PapiHost\\Plugins\\PluginContext;

return static function (PluginContext $ctx): void {
    $discoverAndCache = static function (PluginContext $c, string $host): array {
        $cleanHost = strtolower(trim($host));
        if ($cleanHost === '') {
            return [];
        }
        $routes = $c->listDomainRoutes($cleanHost);
        $c->kvSet('routes:' . $cleanHost, [
            'host' => $cleanHost,
            'updated_at' => gmdate('c'),
            'routes' => $routes,
        ]);
        return $routes;
    };

    $ctx->on('domain.published', static function (array $payload, PluginContext $c) use ($discoverAndCache): void {
        $host = strtolower(trim((string) ($payload['host'] ?? $payload['primary_host'] ?? '')));
        if ($host !== '') {
            $discoverAndCache($c, $host);
        }
    });

    $ctx->on('seo.sitemap_urls', static function (array $urls, array $context, PluginContext $c) use ($discoverAndCache): array {
        $host = strtolower(trim((string) ($context['host'] ?? $c->currentDomain() ?? '')));
        if ($host === '') {
            return $urls;
        }
        $cached = $c->kvGet('routes:' . $host);
        $routes = (is_array($cached) && is_array($cached['routes'] ?? null))
            ? $cached['routes']
            : $discoverAndCache($c, $host);

        $lastmod = is_array($cached) && !empty($cached['updated_at'])
            ? substr((string) $cached['updated_at'], 0, 10)
            : gmdate('Y-m-d');

        $seen = [];
        foreach ($urls as $entry) {
            if (is_array($entry) && !empty($entry['loc'])) {
                $seen[(string) $entry['loc']] = true;
            }
        }

        foreach ($routes as $route) {
            $r = '/' . ltrim((string) $route, '/');
            $loc = 'https://' . $host . $r;
            if (isset($seen[$loc])) {
                continue;
            }
            $seen[$loc] = true;
            $depth = substr_count(trim($r, '/'), '/');
            $priority = $r === '/' ? '1.0' : ($depth === 0 ? '0.8' : '0.6');
            $urls[] = [
                'loc' => $loc,
                'lastmod' => $lastmod,
                'changefreq' => $r === '/' ? 'daily' : 'weekly',
                'priority' => $priority,
            ];
        }

        return $urls;
    });

    $ctx->on('seo.robots_txt', static function (string $robotsTxt, array $context, PluginContext $c): string {
        if (empty($context['allow_bots'])) {
            return $robotsTxt;
        }
        $extras = $c->getSetting('extra_robots_disallow', []);
        if (!is_array($extras) || $extras === []) {
            return $robotsTxt;
        }
        $lines = [];
        foreach ($extras as $rawPath) {
            $p = trim((string) $rawPath);
            if ($p !== '' && str_starts_with($p, '/') && preg_match('/[\\r\\n]/', $p) !== 1) {
                $lines[] = 'Disallow: ' . $p;
            }
        }
        if ($lines === []) {
            return $robotsTxt;
        }
        return rtrim($robotsTxt) . "\\n" . implode("\\n", $lines) . "\\n";
    });

    $ctx->on('front_site.html_filter', static function (string $html, array $req, PluginContext $c): string {
        $host = strtolower(trim((string) ($req['host'] ?? $c->currentDomain() ?? '')));
        $path = (string) ($req['path'] ?? '/');
        if ($host === '') {
            return $html;
        }
        $canonical = 'https://' . $host . ($path === '' ? '/' : $path);
        $canonicalEsc = htmlspecialchars($canonical, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $siteName = trim((string) $c->getSetting('site_name', 'PapiHost Site'));
        $siteNameEsc = htmlspecialchars($siteName, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');

        $inject = [];
        if (stripos($html, 'rel="canonical"') === false && stripos($html, "rel='canonical'") === false) {
            $inject[] = '<link rel="canonical" href="' . $canonicalEsc . '" />';
        }
        if (stripos($html, 'property="og:url"') === false) {
            $inject[] = '<meta property="og:url" content="' . $canonicalEsc . '" />';
            $inject[] = '<meta property="og:site_name" content="' . $siteNameEsc . '" />';
            $inject[] = '<meta name="twitter:card" content="summary_large_image" />';
        }

        $ogImg = trim((string) $c->getSetting('default_og_image', ''));
        if ($ogImg !== '' && preg_match('/^https:\\/\\//i', $ogImg) === 1 && stripos($html, 'property="og:image"') === false) {
            $ogEsc = htmlspecialchars($ogImg, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
            $inject[] = '<meta property="og:image" content="' . $ogEsc . '" />';
        }

        if ((bool) $c->getSetting('enable_json_ld', true) && stripos($html, 'application/ld+json') === false) {
            $schema = [
                '@context' => 'https://schema.org',
                '@type' => 'WebSite',
                'name' => $siteName,
                'url' => 'https://' . $host . '/',
            ];
            $json = json_encode($schema, JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT);
            if (is_string($json)) {
                $inject[] = '<script type="application/ld+json">' . $json . '</script>';
            }
        }

        if ($inject === []) {
            return $html;
        }
        $block = "\\n  " . implode("\\n  ", $inject) . "\\n";
        if (stripos($html, '</head>') !== false) {
            return (string) preg_replace('/<\\/head>/i', $block . '</head>', $html, 1);
        }
        return $block . $html;
    });

    $ctx->on('front_site.not_found', static function (array $req, PluginContext $c): ?array {
        if (!(bool) $c->getSetting('branded_404', true)) {
            return null;
        }
        $siteName = htmlspecialchars((string) $c->getSetting('site_name', 'PapiHost Site'), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $reqPath = htmlspecialchars((string) ($req['path'] ?? '/'), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $body = '<!doctype html><html lang="en"><head><meta charset="utf-8" />'
            . '<meta name="viewport" content="width=device-width,initial-scale=1" />'
            . '<title>404 — Page Not Found | ' . $siteName . '</title>'
            . '<style>body{font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#0f172a;margin:0;min-height:100vh;display:grid;place-items:center;padding:24px}'
            . 'main{max-width:480px;background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:32px;box-shadow:0 10px 30px rgba(15,23,42,.06)}'
            . 'code{background:#f1f5f9;padding:2px 6px;border-radius:6px;font-size:13px}'
            . 'a{display:inline-block;margin-top:16px;padding:10px 16px;background:#2563eb;color:#fff;text-decoration:none;border-radius:10px;font-weight:600;font-size:14px}</style>'
            . '</head><body><main><p style="font-size:12px;font-weight:700;color:#2563eb;letter-spacing:.06em;text-transform:uppercase;margin:0 0 8px">404 Not Found</p>'
            . '<h1 style="margin:0 0 10px;font-size:24px">We could not find that page</h1>'
            . '<p style="color:#475569;font-size:14px;line-height:1.5">The requested path <code>' . $reqPath . '</code> does not exist on ' . $siteName . '.</p>'
            . '<a href="/">Back to homepage</a></main></body></html>';

        return [
            'status' => 404,
            'headers' => [
                'Content-Type' => 'text/html; charset=utf-8',
                'Cache-Control' => 'no-store, max-age=0',
                'X-Robots-Tag' => 'noindex, follow',
            ],
            'body' => $body,
        ];
    });

    $ctx->registerMcpTool(
        'plugin_sitemap_seo_suite_audit',
        'Audit discovered sitemap URLs, robots.txt disallow rules, and JSON-LD settings for a domain.',
        [
            'type' => 'object',
            'properties' => [
                'host' => ['type' => 'string', 'description' => 'Managed domain hostname'],
            ],
            'required' => ['host'],
        ],
        static function (array $args, PluginContext $c) use ($discoverAndCache): array {
            $host = strtolower(trim((string) ($args['host'] ?? '')));
            $routes = $discoverAndCache($c, $host);
            return [
                'ok' => true,
                'host' => $host,
                'route_count' => count($routes),
                'sample_routes' => array_slice($routes, 0, 50),
                'enable_json_ld' => (bool) $c->getSetting('enable_json_ld', true),
                'branded_404' => (bool) $c->getSetting('branded_404', true),
            ];
        },
        true
    );

    $ctx->registerMcpTool(
        'plugin_sitemap_seo_suite_rebuild',
        'Rebuild the cached multi-page sitemap route manifest from the domain site.zip archive.',
        [
            'type' => 'object',
            'properties' => [
                'host' => ['type' => 'string', 'description' => 'Managed domain hostname'],
            ],
            'required' => ['host'],
        ],
        static function (array $args, PluginContext $c) use ($discoverAndCache): array {
            $host = strtolower(trim((string) ($args['host'] ?? '')));
            $routes = $discoverAndCache($c, $host);
            return [
                'ok' => true,
                'host' => $host,
                'rebuilt_routes' => count($routes),
                'updated_at' => gmdate('c'),
            ];
        },
        false
    );
};
`;

export const sitemapSeoSuitePlugin = createPluginDefinition(
  'sitemap-seo-suite',
  'seo',
  'Auto-discovers every HTML route in multi-page ZIP sites for sitemap.xml, injects canonical/OG/JSON-LD metadata, and serves branded 404 pages.',
  ['Auto-indexes 10p–1,000p+ ZIP routes', 'Canonical, OG, Twitter & JSON-LD injection', 'Branded 404 via front_site.not_found'],
  'Install and enable on a multi-page ZIP domain, request /sitemap.xml and a missing URL, then call plugin_sitemap_seo_suite_audit.',
  sitemapSeoSuiteManifest,
  sitemapSeoSuitePhp,
  `# Multi-Page Sitemap & SEO Suite\n\nAutomatically enumerates every servable HTML route inside managed \`site.zip\` archives via \`domain_zip_manifest\`, expands \`/sitemap.xml\`, appends custom \`robots.txt\` rules, injects canonical/OpenGraph/JSON-LD tags, and renders an accessible branded 404 page.\n\n## MCP Tools\n- \`plugin_sitemap_seo_suite_audit\` (read-only)\n- \`plugin_sitemap_seo_suite_rebuild\` (write)\n`
);
