import type { PluginManifest } from '../pluginManifest';
import { createPluginDefinition } from './types';

export const consentComplianceManifest: PluginManifest = {
  schema_version: '1.0',
  slug: 'consent-compliance',
  name: 'Consent & Compliance Bar',
  version: '1.0.0',
  description:
    'GDPR/ePrivacy cookie consent banner, deferred data-consent-category script gating, Permissions-Policy hardening, and anonymized consent receipt audit log.',
  author: 'PapiHost Core',
  license: 'MIT',
  min_php: '8.1',
  entry: 'plugin.php',
  capabilities: ['front_site_inject', 'http_headers', 'http_routes', 'storage', 'hooks', 'mcp_tools'],
  hooks: ['front_site.html_filter', 'http.response_headers'],
  routes: [
    { method: 'POST', path: '/log', public: true },
    { method: 'GET', path: '/audit', public: false },
  ],
  mcp_tools: [
    {
      name: 'plugin_consent_compliance_audit',
      description: 'Inspect recent anonymized consent receipts and active compliance settings.',
      read_only: true,
    },
  ],
  settings_schema: [
    {
      key: 'banner_text',
      label: 'Banner Message',
      type: 'string',
      description: 'Plain-text consent notice shown to first-time visitors.',
      required: true,
      default: 'We use strictly necessary storage and optional analytics to improve this site.',
    },
    {
      key: 'policy_url',
      label: 'Privacy Policy URL',
      type: 'string',
      description: 'Relative path or HTTPS URL to your privacy policy page.',
      default: '/privacy',
    },
    {
      key: 'policy_version',
      label: 'Policy Version',
      type: 'string',
      description: 'Version stamp stored in consent receipts; bump to re-prompt visitors.',
      default: '2026-01',
    },
    {
      key: 'categories',
      label: 'Consent Categories (JSON array)',
      type: 'json',
      description: 'Optional opt-in script categories controlled via data-consent-category.',
      default: ['necessary', 'analytics', 'marketing'],
    },
  ],
  default_settings: {
    banner_text: 'We use strictly necessary storage and optional analytics to improve this site.',
    policy_url: '/privacy',
    policy_version: '2026-01',
    categories: ['necessary', 'analytics', 'marketing'],
  },
};

const consentCompliancePhp = `<?php
declare(strict_types=1);

use PapiHost\\Plugins\\PluginContext;

return static function (PluginContext $ctx): void {
    $ctx->on('http.response_headers', static function (array $headers, array $req, PluginContext $c): array {
        if (!isset($headers['Permissions-Policy'])) {
            $headers['Permissions-Policy'] = 'camera=(), microphone=(), geolocation=(), interest-cohort=()';
        }
        $headers['X-Consent-Policy-Version'] = preg_replace('/[^A-Za-z0-9._-]/', '', (string) $c->getSetting('policy_version', '2026-01')) ?: '2026-01';
        return $headers;
    });

    $ctx->on('front_site.html_filter', static function (string $html, array $req, PluginContext $c): string {
        $text = htmlspecialchars((string) $c->getSetting('banner_text', 'We use cookies to improve your experience.'), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $rawPolicyUrl = trim((string) $c->getSetting('policy_url', '/privacy'));
        $safePolicyUrl = (str_starts_with($rawPolicyUrl, '/') || preg_match('/^https:\\/\\//i', $rawPolicyUrl) === 1)
            ? htmlspecialchars($rawPolicyUrl, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8')
            : '/privacy';
        $policyVersion = preg_replace('/[^A-Za-z0-9._-]/', '', (string) $c->getSetting('policy_version', '2026-01')) ?: '2026-01';
        $verJson = json_encode($policyVersion, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT);

        $snippet = '<div id="ph-consent-bar" role="dialog" aria-label="Cookie consent" hidden '
            . 'style="position:fixed;left:16px;right:16px;bottom:16px;z-index:2147483000;max-width:720px;margin:0 auto;'
            . 'background:#0f172a;color:#f8fafc;border:1px solid #334155;border-radius:12px;padding:14px 16px;'
            . 'font-family:system-ui,-apple-system,sans-serif;font-size:13px;line-height:1.45;display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;box-shadow:0 12px 32px rgba(15,23,42,.35)">'
            . '<div style="flex:1 1 320px">' . $text . ' <a href="' . $safePolicyUrl . '" style="color:#93c5fd;text-decoration:underline">Privacy policy</a></div>'
            . '<div style="display:flex;gap:8px;flex-shrink:0">'
            . '<button type="button" data-ph-consent="essential" style="padding:7px 12px;border-radius:8px;border:1px solid #475569;background:#1e293b;color:#f8fafc;cursor:pointer;font-size:12px;font-weight:600">Essential only</button>'
            . '<button type="button" data-ph-consent="all" style="padding:7px 12px;border-radius:8px;border:none;background:#2563eb;color:#ffffff;cursor:pointer;font-size:12px;font-weight:600">Accept all</button>'
            . '</div></div>'
            . '<script data-papihost-plugin="consent-compliance">(function(){'
            . 'var ver=' . $verJson . ',key="ph_consent_"+ver,bar=document.getElementById("ph-consent-bar");'
            . 'function activate(cats){document.querySelectorAll("script[type=\\"text/plain\\"][data-consent-category]").forEach(function(el){'
            . 'var cat=el.getAttribute("data-consent-category")||"";if(cats.indexOf(cat)===-1)return;'
            . 'var s=document.createElement("script");if(el.src)s.src=el.src;else s.textContent=el.textContent;s.setAttribute("data-consent-activated",cat);el.parentNode.replaceChild(s,el);});}'
            . 'var saved=null;try{saved=JSON.parse(localStorage.getItem(key)||"null");}catch(e){}'
            . 'if(saved&&Array.isArray(saved.categories)){activate(saved.categories);return;}'
            . 'if(bar)bar.hidden=false;'
            . 'function choose(mode){var cats=mode==="all"?["necessary","analytics","marketing"]:["necessary"];'
            . 'try{localStorage.setItem(key,JSON.stringify({version:ver,categories:cats,ts:new Date().toISOString()}));}catch(e){}'
            . 'if(bar)bar.hidden=true;activate(cats);'
            . 'fetch("/_plugins/consent-compliance/log",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({version:ver,categories:cats})}).catch(function(){});}'
            . 'if(bar){bar.querySelectorAll("[data-ph-consent]").forEach(function(btn){btn.addEventListener("click",function(){choose(btn.getAttribute("data-ph-consent"));});});}'
            . '})();</script>';

        if (stripos($html, '</body>') !== false) {
            return (string) preg_replace('/<\\/body>/i', $snippet . '</body>', $html, 1);
        }
        return $html . $snippet;
    });

    $ctx->route('POST', '/log', static function (array $req, PluginContext $c): array {
        $raw = is_string($req['body'] ?? null) ? $req['body'] : '';
        $parsed = $raw !== '' ? json_decode($raw, true) : [];
        if (!is_array($parsed)) {
            return ['status' => 400, 'body' => ['ok' => false, 'error' => 'Invalid JSON payload.']];
        }

        $allowedCats = $c->getSetting('categories', ['necessary', 'analytics', 'marketing']);
        if (!is_array($allowedCats)) {
            $allowedCats = ['necessary', 'analytics', 'marketing'];
        }
        $chosen = [];
        foreach ((array) ($parsed['categories'] ?? []) as $cat) {
            $cleanCat = strtolower(trim((string) $cat));
            if (in_array($cleanCat, $allowedCats, true) && !in_array($cleanCat, $chosen, true)) {
                $chosen[] = $cleanCat;
            }
        }
        if ($chosen === []) {
            $chosen = ['necessary'];
        }

        $receipt = [
            'receipt_id' => 'cns_' . bin2hex(random_bytes(6)),
            'host' => strtolower(trim((string) ($req['host'] ?? $c->currentDomain() ?? 'default'))),
            'version' => substr(preg_replace('/[^A-Za-z0-9._-]/', '', (string) ($parsed['version'] ?? $c->getSetting('policy_version', '2026-01'))) ?: '2026-01', 0, 32),
            'categories' => $chosen,
            'recorded_at' => gmdate('c'),
        ];

        $log = $c->kvGet('receipts', []);
        if (!is_array($log)) {
            $log = [];
        }
        $log[] = $receipt;
        if (count($log) > 200) {
            $log = array_slice($log, -200);
        }
        $c->kvSet('receipts', $log);

        return ['status' => 201, 'body' => ['ok' => true, 'receipt_id' => $receipt['receipt_id']]];
    }, true);

    $ctx->route('GET', '/audit', static function (array $req, PluginContext $c): array {
        $log = $c->kvGet('receipts', []);
        $items = is_array($log) ? array_reverse($log) : [];
        return [
            'ok' => true,
            'policy_version' => (string) $c->getSetting('policy_version', '2026-01'),
            'count' => count($items),
            'receipts' => array_slice($items, 0, 100),
        ];
    }, false);

    $ctx->registerMcpTool(
        'plugin_consent_compliance_audit',
        'Inspect anonymized GDPR/ePrivacy consent receipts and current consent policy version.',
        [
            'type' => 'object',
            'properties' => [
                'limit' => ['type' => 'integer', 'description' => 'Max receipts to return (1-200)'],
            ],
        ],
        static function (array $args, PluginContext $c): array {
            $limit = max(1, min(200, (int) ($args['limit'] ?? 50)));
            $log = $c->kvGet('receipts', []);
            $items = is_array($log) ? array_reverse($log) : [];
            return [
                'ok' => true,
                'policy_version' => (string) $c->getSetting('policy_version', '2026-01'),
                'total_recorded' => count($items),
                'receipts' => array_slice($items, 0, $limit),
            ];
        },
        true
    );
};
`;

export const consentCompliancePlugin = createPluginDefinition(
  'consent-compliance',
  'compliance',
  'GDPR/ePrivacy consent banner with deferred script activation, Permissions-Policy headers, and anonymized consent receipt audit log.',
  ['Accessible consent dialog', 'data-consent-category script gating', 'Anonymized audit receipts & MCP tool'],
  'Install and enable, load a hosted HTML page, accept or decline consent, then call plugin_consent_compliance_audit.',
  consentComplianceManifest,
  consentCompliancePhp,
  `# Consent & Compliance Bar\n\nInjects an accessible GDPR/ePrivacy consent dialog, activates \`<script type="text/plain" data-consent-category="analytics">\` only after consent, and records anonymized receipts.\n\n## Routes\n- \`POST /_plugins/consent-compliance/log\` (public)\n- \`GET /_plugins/consent-compliance/audit\` (admin)\n\n## MCP Tool\n- \`plugin_consent_compliance_audit\` (read-only)\n`
);
