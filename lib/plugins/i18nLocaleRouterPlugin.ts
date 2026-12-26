import type { PluginManifest } from '../pluginManifest';
import { createPluginDefinition } from './types';

export const i18nLocaleRouterManifest: PluginManifest = {
  schema_version: '1.0',
  slug: 'i18n-locale-router',
  name: 'i18n & Locale Router',
  version: '1.0.0',
  description:
    'Negotiates Accept-Language and ph_locale cookies, redirects root traffic to localized prefixes, injects hreflang tags, and enriches sitemap.xml alternates.',
  author: 'PapiHost Core',
  license: 'MIT',
  min_php: '8.1',
  entry: 'plugin.php',
  capabilities: ['hooks', 'front_site_inject', 'storage', 'mcp_tools'],
  hooks: ['front_site.before_render', 'front_site.html_filter', 'seo.sitemap_urls'],
  routes: [],
  mcp_tools: [
    {
      name: 'plugin_i18n_locale_router_status',
      description: 'Inspect configured locales, default locale, and hreflang routing policy.',
      read_only: true,
    },
  ],
  settings_schema: [
    {
      key: 'locales',
      label: 'Supported Locales (JSON array)',
      type: 'json',
      description: 'Ordered list of BCP-47 locale prefixes (e.g. ["en", "fr", "de"]).',
      default: ['en', 'fr', 'de'],
    },
    {
      key: 'default_locale',
      label: 'Default Locale',
      type: 'string',
      description: 'Fallback locale when Accept-Language does not match.',
      required: true,
      default: 'en',
    },
    {
      key: 'auto_redirect_root',
      label: 'Auto-Redirect Root "/" to Locale Prefix',
      type: 'boolean',
      description: 'Send 302 redirect from / to /<locale>/ based on cookie or Accept-Language.',
      default: true,
    },
    {
      key: 'inject_hreflang',
      label: 'Inject <link rel="alternate" hreflang> Tags',
      type: 'boolean',
      description: 'Emit reciprocal hreflang alternate tags and x-default in HTML <head>.',
      default: true,
    },
  ],
  default_settings: {
    locales: ['en', 'fr', 'de'],
    default_locale: 'en',
    auto_redirect_root: true,
    inject_hreflang: true,
  },
};

const i18nLocaleRouterPhp = `<?php
declare(strict_types=1);

use PapiHost\\Plugins\\PluginContext;

return static function (PluginContext $ctx): void {
    $normalizeLocales = static function (PluginContext $c): array {
        $raw = $c->getSetting('locales', ['en', 'fr', 'de']);
        $list = [];
        if (is_array($raw)) {
            foreach ($raw as $item) {
                $loc = strtolower(trim((string) $item));
                if (preg_match('/^[a-z]{2}(?:-[a-z]{2})?$/', $loc) === 1 && !in_array($loc, $list, true)) {
                    $list[] = $loc;
                }
            }
        }
        return $list !== [] ? $list : ['en'];
    };

    $detectLocale = static function (array $req, array $locales, string $defaultLocale): string {
        $headers = is_array($req['headers'] ?? null) ? $req['headers'] : [];
        $cookieHeader = (string) ($headers['cookie'] ?? '');
        if ($cookieHeader !== '' && preg_match('/(?:^|;\\s*)ph_locale=([a-z]{2}(?:-[a-z]{2})?)/i', $cookieHeader, $m) === 1) {
            $cookieLoc = strtolower($m[1]);
            if (in_array($cookieLoc, $locales, true)) {
                return $cookieLoc;
            }
        }

        $accept = strtolower((string) ($headers['accept-language'] ?? ''));
        if ($accept !== '') {
            foreach (explode(',', $accept) as $part) {
                $tag = trim(explode(';', $part, 2)[0]);
                if (in_array($tag, $locales, true)) {
                    return $tag;
                }
                $short = explode('-', $tag, 2)[0];
                if (in_array($short, $locales, true)) {
                    return $short;
                }
            }
        }

        return in_array($defaultLocale, $locales, true) ? $defaultLocale : $locales[0];
    };

    $ctx->on('front_site.before_render', static function (array $req, PluginContext $c) use ($normalizeLocales, $detectLocale): ?array {
        if (!(bool) $c->getSetting('auto_redirect_root', true)) {
            return null;
        }
        $path = (string) ($req['path'] ?? '/');
        if ($path !== '/' && $path !== '') {
            return null;
        }
        $locales = $normalizeLocales($c);
        $defaultLocale = strtolower(trim((string) $c->getSetting('default_locale', $locales[0])));
        $target = $detectLocale($req, $locales, $defaultLocale);

        return [
            'status' => 302,
            'headers' => [
                'Location' => '/' . $target . '/',
                'Vary' => 'Accept-Language, Cookie',
                'Cache-Control' => 'private, max-age=300',
            ],
            'body' => '',
        ];
    });

    $ctx->on('front_site.html_filter', static function (string $html, array $req, PluginContext $c) use ($normalizeLocales): string {
        if (!(bool) $c->getSetting('inject_hreflang', true)) {
            return $html;
        }
        $locales = $normalizeLocales($c);
        $defaultLocale = strtolower(trim((string) $c->getSetting('default_locale', $locales[0])));
        if (!in_array($defaultLocale, $locales, true)) {
            $defaultLocale = $locales[0];
        }

        $host = strtolower(trim((string) ($req['host'] ?? $c->currentDomain() ?? '')));
        if ($host === '') {
            return $html;
        }

        $path = (string) ($req['path'] ?? '/');
        $suffix = $path;
        foreach ($locales as $loc) {
            if ($path === '/' . $loc || str_starts_with($path, '/' . $loc . '/')) {
                $suffix = substr($path, strlen('/' . $loc));
                if ($suffix === '') {
                    $suffix = '/';
                }
                break;
            }
        }
        if (!str_starts_with($suffix, '/')) {
            $suffix = '/' . $suffix;
        }

        $tags = '';
        foreach ($locales as $loc) {
            $href = htmlspecialchars('https://' . $host . '/' . $loc . $suffix, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
            $hl = htmlspecialchars($loc, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
            $tags .= "\\n  <link rel=\\"alternate\\" hreflang=\\"{$hl}\\" href=\\"{$href}\\" />";
        }
        $xDefault = htmlspecialchars('https://' . $host . '/' . $defaultLocale . $suffix, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $tags .= "\\n  <link rel=\\"alternate\\" hreflang=\\"x-default\\" href=\\"{$xDefault}\\" />\\n";

        if (stripos($html, '</head>') !== false) {
            return (string) preg_replace('/<\\/head>/i', $tags . '</head>', $html, 1);
        }
        return $tags . $html;
    });

    $ctx->on('seo.sitemap_urls', static function (array $urls, array $context, PluginContext $c) use ($normalizeLocales): array {
        $locales = $normalizeLocales($c);
        $host = strtolower(trim((string) ($context['host'] ?? $c->currentDomain() ?? '')));
        if ($host === '' || count($locales) < 2) {
            return $urls;
        }
        $defaultLocale = strtolower(trim((string) $c->getSetting('default_locale', $locales[0])));
        if (!in_array($defaultLocale, $locales, true)) {
            $defaultLocale = $locales[0];
        }

        $out = [];
        foreach ($urls as $entry) {
            if (!is_array($entry) || empty($entry['loc'])) {
                continue;
            }
            $loc = (string) $entry['loc'];
            $parsed = parse_url($loc);
            $path = is_array($parsed) && isset($parsed['path']) ? (string) $parsed['path'] : '/';
            $matchedPrefix = null;
            foreach ($locales as $code) {
                if ($path === '/' . $code || str_starts_with($path, '/' . $code . '/')) {
                    $matchedPrefix = $code;
                    break;
                }
            }
            if ($matchedPrefix !== null) {
                $suffix = substr($path, strlen('/' . $matchedPrefix)) ?: '/';
                $alternates = [];
                foreach ($locales as $code) {
                    $alternates[] = [
                        'hreflang' => $code,
                        'href' => 'https://' . $host . '/' . $code . $suffix,
                    ];
                }
                $alternates[] = [
                    'hreflang' => 'x-default',
                    'href' => 'https://' . $host . '/' . $defaultLocale . $suffix,
                ];
                $entry['alternates'] = $alternates;
            }
            $out[] = $entry;
        }
        return $out;
    });

    $ctx->registerMcpTool(
        'plugin_i18n_locale_router_status',
        'Inspect active locales, default locale, root redirect mode, and hreflang injection status.',
        ['type' => 'object', 'properties' => new \\stdClass()],
        static function (array $args, PluginContext $c) use ($normalizeLocales): array {
            $locales = $normalizeLocales($c);
            return [
                'ok' => true,
                'locales' => $locales,
                'default_locale' => (string) $c->getSetting('default_locale', $locales[0]),
                'auto_redirect_root' => (bool) $c->getSetting('auto_redirect_root', true),
                'inject_hreflang' => (bool) $c->getSetting('inject_hreflang', true),
            ];
        },
        true
    );
};
`;

export const i18nLocaleRouterPlugin = createPluginDefinition(
  'i18n-locale-router',
  'i18n',
  'Multi-language Accept-Language & cookie router with automatic <link rel="alternate" hreflang> injection and localized sitemap alternates.',
  ['Accept-Language & ph_locale negotiation', 'Reciprocal hreflang + x-default injection', 'Sitemap xhtml:link alternates'],
  'Install and enable, configure locales (e.g. ["en","fr","de"]), verify GET / redirects to /en/ or /fr/, and call plugin_i18n_locale_router_status.',
  i18nLocaleRouterManifest,
  i18nLocaleRouterPhp,
  `# i18n & Locale Router\n\nNegotiates visitor language preferences via \`ph_locale\` cookie or \`Accept-Language\`, redirects root traffic to localized prefixes, and injects reciprocal \`hreflang\` links in HTML and \`sitemap.xml\`.\n\n## MCP Tool\n- \`plugin_i18n_locale_router_status\` (read-only)\n`
);
