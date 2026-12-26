import type { PluginManifest } from '../pluginManifest';
import { createPluginDefinition } from './types';

export const privacyAnalyticsManifest: PluginManifest = {
  schema_version: '1.0',
  slug: 'privacy-analytics',
  name: 'Privacy Analytics Beacon',
  version: '1.0.0',
  description:
    'Cookieless, GDPR-friendly pageview and UTM referrer tracker with daily rotating visitor hashes, DNT/GPC respect, and MCP reporting.',
  author: 'PapiHost Core',
  license: 'MIT',
  min_php: '8.1',
  entry: 'plugin.php',
  capabilities: ['front_site_inject', 'http_routes', 'storage', 'hooks', 'mcp_tools'],
  hooks: ['front_site.html_filter'],
  routes: [
    { method: 'POST', path: '/beacon', public: true },
    { method: 'GET', path: '/summary', public: false },
  ],
  mcp_tools: [
    {
      name: 'plugin_privacy_analytics_summary',
      description: 'Read top pages, referrers, UTM campaigns, and daily pageview counts.',
      read_only: true,
    },
    {
      name: 'plugin_privacy_analytics_reset',
      description: 'Clear stored analytics counters for a specific domain or all domains.',
      read_only: false,
    },
  ],
  settings_schema: [
    {
      key: 'respect_dnt',
      label: 'Respect DNT / Global Privacy Control',
      type: 'boolean',
      description: 'Skip beacon firing when browser sends Do-Not-Track or GPC.',
      default: true,
    },
    {
      key: 'track_utm',
      label: 'Track UTM Campaign Parameters',
      type: 'boolean',
      description: 'Aggregate utm_source and utm_campaign dimensions without cookies.',
      default: true,
    },
    {
      key: 'retention_days',
      label: 'Daily Rollup Retention (days)',
      type: 'number',
      description: 'Maximum number of daily buckets retained in plugin storage.',
      default: 90,
    },
    {
      key: 'exclude_paths',
      label: 'Excluded Path Prefixes (JSON array)',
      type: 'json',
      description: 'Array of path prefixes to ignore (e.g. ["/preview", "/internal"]).',
      default: ['/api', '/mcp', '/_plugins'],
    },
  ],
  default_settings: {
    respect_dnt: true,
    track_utm: true,
    retention_days: 90,
    exclude_paths: ['/api', '/mcp', '/_plugins'],
  },
};

const privacyAnalyticsPhp = `<?php
declare(strict_types=1);

use PapiHost\\Plugins\\PluginContext;

return static function (PluginContext $ctx): void {
    $normalizePath = static function (string $raw): string {
        $path = trim(explode('?', $raw, 2)[0]);
        if ($path === '' || !str_starts_with($path, '/')) {
            return '/';
        }
        return substr($path, 0, 180);
    };

    $sanitizeLabel = static function (string $raw, int $max = 80): string {
        $clean = preg_replace('/[^A-Za-z0-9._:\\/\\- ]+/', '', trim($raw));
        return substr(is_string($clean) ? $clean : '', 0, $max);
    };

    $ctx->on('front_site.html_filter', static function (string $html, array $req, PluginContext $c): string {
        $path = (string) ($req['path'] ?? '/');
        $excluded = $c->getSetting('exclude_paths', ['/api', '/mcp', '/_plugins']);
        if (is_array($excluded)) {
            foreach ($excluded as $prefix) {
                $p = trim((string) $prefix);
                if ($p !== '' && str_starts_with($path, $p)) {
                    return $html;
                }
            }
        }

        $respectDnt = (bool) $c->getSetting('respect_dnt', true) ? 'true' : 'false';
        $trackUtm = (bool) $c->getSetting('track_utm', true) ? 'true' : 'false';
        $script = '<script data-papihost-plugin="privacy-analytics">(function(){'
            . 'if(' . $respectDnt . '&&(navigator.doNotTrack==="1"||navigator.globalPrivacyControl===true))return;'
            . 'var q=new URLSearchParams(location.search);'
            . 'var payload={path:location.pathname||"/",ref:document.referrer?document.referrer.slice(0,200):"",'
            . 'utm_source:' . $trackUtm . '?(q.get("utm_source")||"").slice(0,60):"",'
            . 'utm_campaign:' . $trackUtm . '?(q.get("utm_campaign")||"").slice(0,60):""};'
            . 'var body=JSON.stringify(payload);'
            . 'if(navigator.sendBeacon){navigator.sendBeacon("/_plugins/privacy-analytics/beacon",new Blob([body],{type:"application/json"}));}'
            . 'else{fetch("/_plugins/privacy-analytics/beacon",{method:"POST",headers:{"Content-Type":"application/json"},body:body,keepalive:true}).catch(function(){});}'
            . '})();</script>';

        if (stripos($html, '</body>') !== false) {
            return (string) preg_replace('/<\\/body>/i', $script . '</body>', $html, 1);
        }
        return $html . $script;
    });

    $ctx->route('POST', '/beacon', static function (array $req, PluginContext $c) use ($normalizePath, $sanitizeLabel): array {
        $headers = is_array($req['headers'] ?? null) ? $req['headers'] : [];
        if ((bool) $c->getSetting('respect_dnt', true)) {
            $dnt = trim((string) ($headers['dnt'] ?? $headers['sec-gpc'] ?? ''));
            if ($dnt === '1') {
                return ['status' => 204, 'headers' => ['Cache-Control' => 'no-store'], 'body' => ''];
            }
        }

        $rawBody = is_string($req['body'] ?? null) ? $req['body'] : '';
        $data = $rawBody !== '' ? json_decode($rawBody, true) : [];
        if (!is_array($data)) {
            $data = [];
        }

        $host = strtolower(trim((string) ($req['host'] ?? $c->currentDomain() ?? 'default')));
        if ($host === '') {
            $host = 'default';
        }
        $day = gmdate('Y-m-d');
        $path = $normalizePath((string) ($data['path'] ?? '/'));

        $refHost = '';
        $rawRef = trim((string) ($data['ref'] ?? ''));
        if ($rawRef !== '') {
            $parsedRef = parse_url($rawRef);
            if (is_array($parsedRef) && isset($parsedRef['host'])) {
                $candidateRef = strtolower((string) $parsedRef['host']);
                if ($candidateRef !== $host) {
                    $refHost = $sanitizeLabel($candidateRef, 100);
                }
            }
        }

        $utmSource = (bool) $c->getSetting('track_utm', true)
            ? $sanitizeLabel((string) ($data['utm_source'] ?? ''), 60)
            : '';
        $utmCampaign = (bool) $c->getSetting('track_utm', true)
            ? $sanitizeLabel((string) ($data['utm_campaign'] ?? ''), 60)
            : '';

        $bucketKey = 'day:' . $host . ':' . $day;
        $bucket = $c->kvGet($bucketKey, [
            'host' => $host,
            'day' => $day,
            'views' => 0,
            'paths' => [],
            'referrers' => [],
            'utm_sources' => [],
            'utm_campaigns' => [],
            'unique_hashes' => [],
        ]);
        if (!is_array($bucket)) {
            $bucket = ['host' => $host, 'day' => $day, 'views' => 0, 'paths' => [], 'referrers' => [], 'utm_sources' => [], 'utm_campaigns' => [], 'unique_hashes' => []];
        }

        $bucket['views'] = (int) ($bucket['views'] ?? 0) + 1;
        $bucket['paths'][$path] = (int) ($bucket['paths'][$path] ?? 0) + 1;
        if ($refHost !== '') {
            $bucket['referrers'][$refHost] = (int) ($bucket['referrers'][$refHost] ?? 0) + 1;
        }
        if ($utmSource !== '') {
            $bucket['utm_sources'][$utmSource] = (int) ($bucket['utm_sources'][$utmSource] ?? 0) + 1;
        }
        if ($utmCampaign !== '') {
            $bucket['utm_campaigns'][$utmCampaign] = (int) ($bucket['utm_campaigns'][$utmCampaign] ?? 0) + 1;
        }

        // Daily rotating non-reversible visitor fingerprint (no cookies, no IP stored)
        $ua = (string) ($headers['user-agent'] ?? '');
        $ip = (string) ($req['remote_addr'] ?? '0.0.0.0');
        $visitorHash = substr(hash('sha256', $day . '|' . $host . '|' . $ip . '|' . $ua), 0, 12);
        $uniques = is_array($bucket['unique_hashes'] ?? null) ? $bucket['unique_hashes'] : [];
        if (count($uniques) < 2000 && !in_array($visitorHash, $uniques, true)) {
            $uniques[] = $visitorHash;
        }
        $bucket['unique_hashes'] = $uniques;

        // Cap maps to prevent unbounded KV growth
        foreach (['paths', 'referrers', 'utm_sources', 'utm_campaigns'] as $mapKey) {
            if (is_array($bucket[$mapKey] ?? null) && count($bucket[$mapKey]) > 250) {
                arsort($bucket[$mapKey]);
                $bucket[$mapKey] = array_slice($bucket[$mapKey], 0, 250, true);
            }
        }

        $c->kvSet($bucketKey, $bucket);

        return [
            'status' => 204,
            'headers' => ['Cache-Control' => 'no-store, max-age=0'],
            'body' => '',
        ];
    }, true);

    $buildSummary = static function (PluginContext $c, string $hostFilter = '', int $days = 30): array {
        $days = max(1, min(365, $days));
        $cutoff = gmdate('Y-m-d', time() - ($days * 86400));
        $prefix = $hostFilter !== '' ? 'day:' . strtolower(trim($hostFilter)) . ':' : 'day:';
        $all = $c->kvList($prefix);

        $totalViews = 0;
        $approxUniques = 0;
        $paths = [];
        $referrers = [];
        $utmSources = [];
        $daily = [];

        foreach ($all as $bucket) {
            if (!is_array($bucket)) {
                continue;
            }
            $day = (string) ($bucket['day'] ?? '');
            if ($day === '' || $day < $cutoff) {
                continue;
            }
            $views = (int) ($bucket['views'] ?? 0);
            $uniques = is_array($bucket['unique_hashes'] ?? null) ? count($bucket['unique_hashes']) : 0;
            $totalViews += $views;
            $approxUniques += $uniques;
            $daily[$day] = [
                'views' => (int) ($daily[$day]['views'] ?? 0) + $views,
                'uniques' => (int) ($daily[$day]['uniques'] ?? 0) + $uniques,
            ];
            foreach ((array) ($bucket['paths'] ?? []) as $p => $cnt) {
                $paths[(string) $p] = (int) ($paths[(string) $p] ?? 0) + (int) $cnt;
            }
            foreach ((array) ($bucket['referrers'] ?? []) as $r => $cnt) {
                $referrers[(string) $r] = (int) ($referrers[(string) $r] ?? 0) + (int) $cnt;
            }
            foreach ((array) ($bucket['utm_sources'] ?? []) as $u => $cnt) {
                $utmSources[(string) $u] = (int) ($utmSources[(string) $u] ?? 0) + (int) $cnt;
            }
        }

        arsort($paths);
        arsort($referrers);
        arsort($utmSources);
        ksort($daily);

        return [
            'ok' => true,
            'host' => $hostFilter !== '' ? strtolower(trim($hostFilter)) : 'all',
            'days' => $days,
            'total_views' => $totalViews,
            'approx_daily_uniques' => $approxUniques,
            'top_paths' => array_slice($paths, 0, 25, true),
            'top_referrers' => array_slice($referrers, 0, 20, true),
            'top_utm_sources' => array_slice($utmSources, 0, 20, true),
            'daily' => $daily,
        ];
    };

    $ctx->route('GET', '/summary', static function (array $req, PluginContext $c) use ($buildSummary): array {
        $query = is_array($req['query'] ?? null) ? $req['query'] : [];
        $host = trim((string) ($query['host'] ?? $req['host'] ?? ''));
        $days = (int) ($query['days'] ?? 30);
        return $buildSummary($c, $host, $days);
    }, false);

    $ctx->registerMcpTool(
        'plugin_privacy_analytics_summary',
        'Read cookieless pageview counts, top paths, referrers, and UTM campaign stats.',
        [
            'type' => 'object',
            'properties' => [
                'host' => ['type' => 'string', 'description' => 'Optional domain hostname filter'],
                'days' => ['type' => 'integer', 'description' => 'Lookback window in days (default 30)'],
            ],
        ],
        static function (array $args, PluginContext $c) use ($buildSummary): array {
            return $buildSummary($c, (string) ($args['host'] ?? ''), (int) ($args['days'] ?? 30));
        },
        true
    );

    $ctx->registerMcpTool(
        'plugin_privacy_analytics_reset',
        'Reset stored analytics rollup buckets for a specific domain or all domains.',
        [
            'type' => 'object',
            'properties' => [
                'host' => ['type' => 'string', 'description' => 'Optional domain hostname to clear (blank clears all)'],
            ],
        ],
        static function (array $args, PluginContext $c): array {
            $host = strtolower(trim((string) ($args['host'] ?? '')));
            $prefix = $host !== '' ? 'day:' . $host . ':' : 'day:';
            $keys = array_keys($c->kvList($prefix));
            foreach ($keys as $k) {
                $c->kvDelete((string) $k);
            }
            return ['ok' => true, 'deleted_buckets' => count($keys), 'host' => $host !== '' ? $host : 'all'];
        },
        false
    );
};
`;

export const privacyAnalyticsPlugin = createPluginDefinition(
  'privacy-analytics',
  'analytics',
  'Cookieless, GDPR-friendly pageview, referrer, and UTM campaign analytics with daily rotating hashes and MCP summaries.',
  ['Cookieless sendBeacon tracker', 'Respects DNT & Global Privacy Control', 'MCP summary & reset tools'],
  'Install and enable, visit any hosted HTML page to trigger POST /_plugins/privacy-analytics/beacon, then call plugin_privacy_analytics_summary.',
  privacyAnalyticsManifest,
  privacyAnalyticsPhp,
  `# Privacy Analytics Beacon\n\nCookieless pageview, referrer, and UTM analytics built for PapiHost 1p–1,000p+ sites without third-party trackers.\n\n## Routes\n- \`POST /_plugins/privacy-analytics/beacon\` (public)\n- \`GET /_plugins/privacy-analytics/summary\` (admin)\n\n## MCP Tools\n- \`plugin_privacy_analytics_summary\` (read-only)\n- \`plugin_privacy_analytics_reset\` (write)\n`
);
