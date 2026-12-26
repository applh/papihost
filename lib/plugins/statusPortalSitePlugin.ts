import type { PluginManifest } from '../pluginManifest';
import type { ExamplePluginDefinition } from './types';

export const STATUS_PORTAL_SITE_MANIFEST: PluginManifest = {
  schema_version: '1.1',
  slug: 'status-portal-site',
  name: 'Public Status & Incident Portal Site App',
  version: '1.0.0',
  description:
    'Domain Site App for service uptime and incident timelines: 1-inode static portal, per-domain SQLite incidents API, dynamic /incident/<id> SSR, sitemap hook, and Core /_forms subscriber intake.',
  author: 'PapiHost Core',
  license: 'MIT',
  min_php: '8.1',
  entry: 'plugin.php',
  capabilities: ['site_app', 'http_routes', 'hooks', 'storage', 'storage_sqlite', 'mcp_tools'],
  hooks: [
    'plugin.installed',
    'plugin.upgraded',
    'front_site.not_found',
    'seo.sitemap_urls',
    'form.submitted',
  ],
  routes: [
    { method: 'GET', path: '/status', public: true },
    { method: 'GET', path: '/incidents', public: true },
    { method: 'POST', path: '/incidents', public: false },
    { method: 'GET', path: '/subscribers', public: false },
  ],
  mcp_tools: [
    {
      name: 'plugin_status_portal_site_summary',
      description:
        'Return current service health, open incidents, and subscriber count for this Status Portal domain.',
      read_only: true,
    },
    {
      name: 'plugin_status_portal_site_post_incident',
      description:
        'Publish or resolve an incident in this Status Portal domain SQLite database.',
      read_only: false,
    },
  ],
  settings_schema: [
    {
      key: 'brand_name',
      label: 'Service / Brand Name',
      type: 'string',
      description: 'Displayed in the status page header and SSR incident pages.',
      default: 'Acme Cloud Status',
    },
    {
      key: 'default_region',
      label: 'Primary Region Label',
      type: 'string',
      description: 'Shown beside component uptime rows.',
      default: 'eu-west-1',
    },
    {
      key: 'show_subscriber_count',
      label: 'Show Subscriber Count Publicly',
      type: 'boolean',
      description: 'Include total alert subscribers in GET /api/status metadata.',
      default: true,
    },
  ],
  default_settings: {
    brand_name: 'Acme Cloud Status',
    default_region: 'eu-west-1',
    show_subscriber_count: true,
  },
  site: {
    docroot: 'site',
    spa_fallback: false,
    mount_prefix: '/api',
    dynamic_fallback: true,
    cache_html: false,
    cacheable_paths: ['/assets/*'],
    dynamic_paths: ['/api/*', '/incident/*'],
    isolated_storage: 'per_domain',
    safe_mode_static_fallback: true,
  },
};

const statusPortalPhp = `<?php
declare(strict_types=1);

use PapiHost\\Plugins\\PluginContext;

return static function (PluginContext $ctx): void {
    $ensureSchema = static function (PluginContext $c): \\PDO {
        $pdo = $c->getSqlite();
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS components (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT "operational",
                uptime_30d TEXT NOT NULL DEFAULT "99.98%",
                updated_at TEXT NOT NULL
            )'
        );
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS incidents (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                severity TEXT NOT NULL DEFAULT "minor",
                state TEXT NOT NULL DEFAULT "investigating",
                summary TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )'
        );
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS subscribers (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                email TEXT NOT NULL,
                channel TEXT NOT NULL DEFAULT "email",
                created_at TEXT NOT NULL
            )'
        );

        $compCount = (int) $pdo->query('SELECT COUNT(*) FROM components')->fetchColumn();
        if ($compCount === 0) {
            $now = gmdate('c');
            $stmt = $pdo->prepare('INSERT INTO components (name, status, uptime_30d, updated_at) VALUES (?, ?, ?, ?)');
            foreach ([
                ['Public Edge & Static ZIP CDN', 'operational', '99.99%'],
                ['Control Plane API & MCP Gateway', 'operational', '99.97%'],
                ['Core Forms & Webhook Relay', 'operational', '99.95%'],
            ] as $row) {
                $stmt->execute([$row[0], $row[1], $row[2], $now]);
            }
        }

        $incCount = (int) $pdo->query('SELECT COUNT(*) FROM incidents')->fetchColumn();
        if ($incCount === 0) {
            $now = gmdate('c');
            $stmt = $pdo->prepare(
                'INSERT INTO incidents (title, severity, state, summary, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
            );
            $stmt->execute([
                'Scheduled EU edge cache warm-up completed',
                'maintenance',
                'resolved',
                'Tier-1 static cache pre-warming finished with zero elevated latency across managed domains.',
                $now,
                $now,
            ]);
        }

        return $pdo;
    };

    $ctx->on('plugin.installed', static function (array $payload, PluginContext $c) use ($ensureSchema): void {
        $ensureSchema($c);
    });

    $ctx->on('plugin.upgraded', static function (array $payload, PluginContext $c) use ($ensureSchema): void {
        $ensureSchema($c);
        $c->kvSet('last_migration_version', $c->version());
    });

    $ctx->on('form.submitted', static function (array $payload, PluginContext $c) use ($ensureSchema): void {
        $formId = (string) ($payload['form_id'] ?? '');
        if ($formId !== 'subscribe') {
            return;
        }
        $fields = is_array($payload['data'] ?? null) ? $payload['data'] : [];
        $email = strtolower(trim((string) ($fields['email'] ?? '')));
        $channel = trim((string) ($fields['channel'] ?? 'email')) ?: 'email';
        if ($email === '' || strlen($email) > 180) {
            return;
        }
        $pdo = $ensureSchema($c);
        $stmt = $pdo->prepare('INSERT INTO subscribers (email, channel, created_at) VALUES (?, ?, ?)');
        $stmt->execute([$email, $channel, gmdate('c')]);
    });

    $ctx->on('seo.sitemap_urls', static function (array $urls, array $req, PluginContext $c) use ($ensureSchema): array {
        $pdo = $ensureSchema($c);
        $rows = $pdo->query('SELECT id, updated_at FROM incidents ORDER BY id DESC LIMIT 100')->fetchAll(\\PDO::FETCH_ASSOC);
        foreach ($rows as $row) {
            $urls[] = [
                'loc' => '/incident/' . (int) $row['id'],
                'lastmod' => (string) ($row['updated_at'] ?? gmdate('c')),
                'changefreq' => 'daily',
                'priority' => '0.6',
            ];
        }
        return $urls;
    });

    $ctx->route('GET', '/status', static function (array $req, PluginContext $c) use ($ensureSchema): array {
        $pdo = $ensureSchema($c);
        $components = $pdo->query('SELECT id, name, status, uptime_30d, updated_at FROM components ORDER BY id ASC')->fetchAll(\\PDO::FETCH_ASSOC);
        $incidents = $pdo->query('SELECT id, title, severity, state, summary, created_at, updated_at FROM incidents ORDER BY id DESC LIMIT 20')->fetchAll(\\PDO::FETCH_ASSOC);
        $openCount = 0;
        foreach ($incidents as $inc) {
            if (($inc['state'] ?? '') !== 'resolved') {
                $openCount++;
            }
        }
        $out = [
            'ok' => true,
            'brand_name' => (string) $c->getSetting('brand_name', 'Acme Cloud Status'),
            'region' => (string) $c->getSetting('default_region', 'eu-west-1'),
            'host' => $c->activeHost(),
            'isolated' => $c->isPerDomainIsolated(),
            'overall_status' => $openCount > 0 ? 'degraded' : 'operational',
            'open_incidents' => $openCount,
            'components' => $components,
            'incidents' => $incidents,
        ];
        if ((bool) $c->getSetting('show_subscriber_count', true)) {
            $out['subscriber_count'] = (int) $pdo->query('SELECT COUNT(*) FROM subscribers')->fetchColumn();
        }
        return $out;
    }, true);

    $ctx->route('GET', '/incidents', static function (array $req, PluginContext $c) use ($ensureSchema): array {
        $pdo = $ensureSchema($c);
        $rows = $pdo->query('SELECT id, title, severity, state, summary, created_at, updated_at FROM incidents ORDER BY id DESC LIMIT 50')->fetchAll(\\PDO::FETCH_ASSOC);
        return ['ok' => true, 'count' => count($rows), 'incidents' => $rows];
    }, true);

    $ctx->route('POST', '/incidents', static function (array $req, PluginContext $c) use ($ensureSchema): array {
        $body = is_array($req['body'] ?? null) ? $req['body'] : [];
        $title = trim((string) ($body['title'] ?? ''));
        $summary = trim((string) ($body['summary'] ?? ''));
        $severity = strtolower(trim((string) ($body['severity'] ?? 'minor')));
        $state = strtolower(trim((string) ($body['state'] ?? 'investigating')));
        if (!in_array($severity, ['maintenance', 'minor', 'major', 'critical'], true)) {
            $severity = 'minor';
        }
        if (!in_array($state, ['investigating', 'identified', 'monitoring', 'resolved'], true)) {
            $state = 'investigating';
        }
        if ($title === '' || $summary === '') {
            return [
                'status' => 422,
                'headers' => ['Content-Type' => 'application/json; charset=utf-8'],
                'body' => json_encode(['ok' => false, 'error' => 'title and summary are required.']),
            ];
        }
        $pdo = $ensureSchema($c);
        $now = gmdate('c');
        $stmt = $pdo->prepare('INSERT INTO incidents (title, severity, state, summary, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
        $stmt->execute([$title, $severity, $state, $summary, $now, $now]);
        return [
            'status' => 201,
            'headers' => ['Content-Type' => 'application/json; charset=utf-8'],
            'body' => json_encode(['ok' => true, 'id' => (int) $pdo->lastInsertId(), 'created_at' => $now]),
        ];
    }, false);

    $ctx->route('GET', '/subscribers', static function (array $req, PluginContext $c) use ($ensureSchema): array {
        $pdo = $ensureSchema($c);
        $rows = $pdo->query('SELECT id, email, channel, created_at FROM subscribers ORDER BY id DESC LIMIT 100')->fetchAll(\\PDO::FETCH_ASSOC);
        return ['ok' => true, 'count' => count($rows), 'subscribers' => $rows];
    }, false);

    $ctx->on('front_site.not_found', static function (array $req, PluginContext $c) use ($ensureSchema): ?array {
        $path = (string) ($req['path'] ?? '/');
        if (preg_match('#^/incident/([0-9]+)$#', $path, $m) !== 1) {
            return null;
        }
        $id = (int) $m[1];
        $pdo = $ensureSchema($c);
        $stmt = $pdo->prepare('SELECT id, title, severity, state, summary, created_at, updated_at FROM incidents WHERE id = ?');
        $stmt->execute([$id]);
        $row = $stmt->fetch(\\PDO::FETCH_ASSOC);
        if (!is_array($row)) {
            return null;
        }
        $brand = htmlspecialchars((string) $c->getSetting('brand_name', 'Acme Cloud Status'), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $title = htmlspecialchars((string) $row['title'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $summary = nl2br(htmlspecialchars((string) $row['summary'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8'));
        $sev = htmlspecialchars((string) $row['severity'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $state = htmlspecialchars((string) $row['state'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $created = htmlspecialchars((string) $row['created_at'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');

        $html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            . '<title>' . $title . ' — ' . $brand . '</title>'
            . '<link rel="stylesheet" href="/assets/styles.css"></head><body>'
            . '<main class="shell"><a class="back" href="/">&larr; Back to ' . $brand . '</a>'
            . '<article class="panel"><div class="meta-line">' . strtoupper($sev) . ' &middot; ' . strtoupper($state) . ' &middot; ' . $created . '</div>'
            . '<h1>' . $title . '</h1><p class="body">' . $summary . '</p></article></main></body></html>';

        return [
            'status' => 200,
            'headers' => [
                'Content-Type' => 'text/html; charset=utf-8',
                'Cache-Control' => 'no-store',
            ],
            'body' => $html,
        ];
    });

    $ctx->registerMcpTool(
        'plugin_status_portal_site_summary',
        'Return current service health, open incidents, and subscriber count for this Status Portal domain.',
        ['type' => 'object', 'properties' => new \\stdClass()],
        static function (array $args, PluginContext $c) use ($ensureSchema): array {
            $pdo = $ensureSchema($c);
            $components = $pdo->query('SELECT name, status, uptime_30d FROM components ORDER BY id ASC')->fetchAll(\\PDO::FETCH_ASSOC);
            $incidents = $pdo->query('SELECT id, title, severity, state, created_at FROM incidents ORDER BY id DESC LIMIT 10')->fetchAll(\\PDO::FETCH_ASSOC);
            $subscribers = (int) $pdo->query('SELECT COUNT(*) FROM subscribers')->fetchColumn();
            return [
                'brand_name' => (string) $c->getSetting('brand_name', 'Acme Cloud Status'),
                'host' => $c->activeHost(),
                'components' => $components,
                'recent_incidents' => $incidents,
                'subscriber_count' => $subscribers,
            ];
        },
        true
    );

    $ctx->registerMcpTool(
        'plugin_status_portal_site_post_incident',
        'Publish or resolve an incident in this Status Portal domain SQLite database.',
        [
            'type' => 'object',
            'required' => ['title', 'summary'],
            'properties' => [
                'title' => ['type' => 'string', 'description' => 'Short incident headline.'],
                'summary' => ['type' => 'string', 'description' => 'Customer-facing incident update.'],
                'severity' => ['type' => 'string', 'enum' => ['maintenance', 'minor', 'major', 'critical']],
                'state' => ['type' => 'string', 'enum' => ['investigating', 'identified', 'monitoring', 'resolved']],
            ],
        ],
        static function (array $args, PluginContext $c) use ($ensureSchema): array {
            $title = trim((string) ($args['title'] ?? ''));
            $summary = trim((string) ($args['summary'] ?? ''));
            if ($title === '' || $summary === '') {
                throw new \\InvalidArgumentException('title and summary are required.');
            }
            $severity = strtolower(trim((string) ($args['severity'] ?? 'minor')));
            $state = strtolower(trim((string) ($args['state'] ?? 'investigating')));
            if (!in_array($severity, ['maintenance', 'minor', 'major', 'critical'], true)) {
                $severity = 'minor';
            }
            if (!in_array($state, ['investigating', 'identified', 'monitoring', 'resolved'], true)) {
                $state = 'investigating';
            }
            $pdo = $ensureSchema($c);
            $now = gmdate('c');
            $stmt = $pdo->prepare('INSERT INTO incidents (title, severity, state, summary, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
            $stmt->execute([$title, $severity, $state, $summary, $now, $now]);
            return [
                'ok' => true,
                'id' => (int) $pdo->lastInsertId(),
                'url' => '/incident/' . (int) $pdo->lastInsertId(),
                'severity' => $severity,
                'state' => $state,
            ];
        },
        false
    );
};
`;

const statusPortalIndexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>System Status — PapiHost Status Portal Site App</title>
    <link rel="stylesheet" href="/assets/styles.css" />
  </head>
  <body>
    <main class="shell">
      <header class="header">
        <div>
          <p class="eyebrow" id="meta-line">PapiHost Site App &middot; plugin_site</p>
          <h1 id="brand-name">System Status</h1>
        </div>
        <div id="overall-status" class="status-banner">Checking live status...</div>
      </header>

      <section class="panel">
        <h2>Core Services</h2>
        <div id="components-list" class="stack"></div>
      </section>

      <section class="panel">
        <h2>Incident Timeline</h2>
        <div id="incidents-list" class="stack"></div>
      </section>

      <section class="panel">
        <h2>Subscribe to Incident Alerts</h2>
        <p class="muted">
          Handled natively by the PapiHost Core Forms Engine (<code>/_forms/subscribe</code>) and bridged into this
          Site App via the <code>form.submitted</code> hook.
        </p>
        <form id="subscribe-form" class="subscribe-form" action="/_forms/subscribe" method="post">
          <input type="email" name="email" required placeholder="ops@example.com" />
          <select name="channel">
            <option value="email">Email Digest</option>
            <option value="critical-only">Critical Outages Only</option>
          </select>
          <button type="submit">Subscribe</button>
        </form>
        <p id="subscribe-status" class="muted" role="status"></p>
      </section>
    </main>
    <script src="/assets/app.js" defer></script>
  </body>
</html>
`;

const statusPortalCss = `:root {
  color-scheme: light;
  --bg: #f8fafc;
  --surface: #ffffff;
  --border: #e2e8f0;
  --ink: #0f172a;
  --muted: #475569;
  --ok: #15803d;
  --warn: #b45309;
  --accent: #1d4ed8;
}
* { box-sizing: border-box; }
body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--ink); line-height: 1.5; }
.shell { max-width: 820px; margin: 0 auto; padding: 36px 20px 64px; }
.header { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 16px; margin-bottom: 24px; }
.eyebrow { margin: 0 0 6px; font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
h1 { margin: 0; font-size: 28px; letter-spacing: -0.02em; }
h2 { margin: 0 0 12px; font-size: 16px; }
.status-banner { font-size: 13px; font-weight: 600; color: var(--ok); border: 1px solid #bbf7d0; background: #f0fdf4; padding: 8px 14px; border-radius: 8px; }
.status-banner.degraded { color: var(--warn); border-color: #fde68a; background: #fffbeb; }
.panel { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 20px; margin-bottom: 18px; }
.stack { display: grid; gap: 10px; }
.row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 0; border-top: 1px solid #f1f5f9; }
.row:first-child { border-top: 0; padding-top: 0; }
.muted, .meta-line { font-size: 12px; color: var(--muted); }
.ok-text { color: var(--ok); font-weight: 600; font-size: 13px; }
.subscribe-form { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 12px; }
.subscribe-form input, .subscribe-form select { flex: 1 1 200px; border: 1px solid var(--border); border-radius: 8px; padding: 9px 12px; font: inherit; }
.subscribe-form button { border: 0; border-radius: 8px; background: var(--accent); color: #fff; font-weight: 600; padding: 9px 16px; cursor: pointer; }
.back { display: inline-block; margin-bottom: 16px; color: var(--accent); text-decoration: none; font-weight: 600; font-size: 13px; }
`;

const statusPortalJs = `(function () {
  const brandEl = document.getElementById('brand-name');
  const metaEl = document.getElementById('meta-line');
  const overallEl = document.getElementById('overall-status');
  const compEl = document.getElementById('components-list');
  const incEl = document.getElementById('incidents-list');
  const formEl = document.getElementById('subscribe-form');
  const subStatusEl = document.getElementById('subscribe-status');

  function esc(v) {
    return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  async function loadStatus() {
    try {
      const res = await fetch('/api/status', { headers: { Accept: 'application/json' } });
      const data = await res.json();
      if (!res.ok || !data.ok) return;
      if (brandEl && data.brand_name) brandEl.textContent = data.brand_name;
      if (metaEl) {
        const subPart = typeof data.subscriber_count === 'number' ? ' · ' + data.subscriber_count + ' subscribers' : '';
        metaEl.textContent = (data.host || 'status-portal-site') + ' · ' + (data.region || 'global') + subPart;
      }
      if (overallEl) {
        const degraded = data.overall_status !== 'operational';
        overallEl.textContent = degraded ? data.open_incidents + ' Active Incident(s)' : 'All Systems Operational';
        overallEl.classList.toggle('degraded', degraded);
      }
      if (compEl && Array.isArray(data.components)) {
        compEl.innerHTML = data.components
          .map(function (c) {
            return '<div class="row"><div><strong>' + esc(c.name) + '</strong><div class="muted">30d uptime: ' + esc(c.uptime_30d) + '</div></div><span class="ok-text">' + esc(c.status) + '</span></div>';
          })
          .join('');
      }
      if (incEl && Array.isArray(data.incidents)) {
        incEl.innerHTML = data.incidents
          .map(function (i) {
            return '<div class="row"><div><a href="/incident/' + Number(i.id) + '"><strong>' + esc(i.title) + '</strong></a><div class="muted">' + esc(i.severity) + ' · ' + esc(i.state) + ' · ' + esc(i.created_at) + '</div><p>' + esc(i.summary) + '</p></div></div>';
          })
          .join('');
      }
    } catch {
      if (overallEl) overallEl.textContent = 'Static Fallback Mode';
    }
  }

  if (formEl) {
    formEl.addEventListener('submit', async function (e) {
      e.preventDefault();
      if (subStatusEl) subStatusEl.textContent = 'Subscribing...';
      const fd = new FormData(formEl);
      try {
        const res = await fetch('/_forms/subscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ email: fd.get('email'), channel: fd.get('channel') }),
        });
        if (res.ok) {
          formEl.reset();
          if (subStatusEl) subStatusEl.textContent = 'Subscribed via Core Forms Engine.';
          loadStatus();
        } else {
          if (subStatusEl) subStatusEl.textContent = 'Subscription rejected by /_forms/subscribe.';
        }
      } catch {
        if (subStatusEl) subStatusEl.textContent = 'Network error submitting form.';
      }
    });
  }

  loadStatus();
})();
`;

const statusSubscribeFormJson =
  JSON.stringify(
    {
      id: 'subscribe',
      title: 'Incident Alert Subscription',
      fields: [
        { name: 'email', type: 'email', required: true, maxLength: 180 },
        { name: 'channel', type: 'select', required: true, options: ['email', 'critical-only'] },
      ],
      honeypot: '_website',
      rateLimitPerMinute: 10,
    },
    null,
    2
  ) + '\n';

const statusPortalReadme = `# Public Status & Incident Portal Site App (\`status-portal-site\`)

Ecosystem showcase **Site App (\`schema_version: "1.1"\`)** combining:
- **Core Framework**: 1-inode \`site.zip\` static shell, Tier-1 Apache cache for \`/assets/*\`, declarative Domain Form (\`site/.papihost/forms/subscribe.json\`) served by \`/_forms/subscribe\`, per-domain SQLite, and graceful \`safe_mode_static_fallback: true\`.
- **Site App Backend**: Clean \`/api/status\` & \`/api/incidents\` endpoints, dynamic SSR \`/incident/<id>\`, \`seo.sitemap_urls\` hook, \`form.submitted\` subscriber sync, and read/write MCP tools.
- **Recommended Companion Plugins**: \`security-headers\`, \`maintenance-banner\`, \`sitemap-seo-suite\`, \`webhook-audit\`, \`cache-warmer-edge\`.
`;

export const statusPortalSitePlugin: ExamplePluginDefinition = {
  id: 'status-portal-site',
  slug: STATUS_PORTAL_SITE_MANIFEST.slug,
  name: STATUS_PORTAL_SITE_MANIFEST.name,
  version: STATUS_PORTAL_SITE_MANIFEST.version,
  category: 'site-app',
  summary:
    'Ecosystem Site App combining 1-inode static uptime UI, /api/status SQLite backend, /incident/<id> SSR, seo.sitemap_urls publishing, and Core /_forms/subscribe hook integration.',
  highlights: [
    'Site App v1.1 + Core /_forms/subscribe bridge',
    'Dynamic /incident/<id> SSR + seo.sitemap_urls hook',
    'Graceful safe_mode_static_fallback + MCP tools',
  ],
  testScenario:
    'Deploy to status.example.com alongside security-headers, maintenance-banner, and webhook-audit. Post an incident via plugin_status_portal_site_post_incident and inspect /incident/2 + /api/status.',
  manifest: STATUS_PORTAL_SITE_MANIFEST,
  files: {
    'plugin.json': JSON.stringify(STATUS_PORTAL_SITE_MANIFEST, null, 2) + '\n',
    'plugin.php': statusPortalPhp,
    'site/index.html': statusPortalIndexHtml,
    'site/assets/styles.css': statusPortalCss,
    'site/assets/app.js': statusPortalJs,
    'site/.papihost/forms/subscribe.json': statusSubscribeFormJson,
    'README.md': statusPortalReadme,
  },
};
