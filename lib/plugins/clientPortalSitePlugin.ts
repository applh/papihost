import type { PluginManifest } from '../pluginManifest';
import type { ExamplePluginDefinition } from './types';

export const CLIENT_PORTAL_SITE_MANIFEST: PluginManifest = {
  schema_version: '1.1',
  slug: 'client-portal-site',
  name: 'Client Portal & Lead Hub Site App',
  version: '1.0.0',
  description:
    'SPA Client Portal Site App using a custom /app-api mount prefix, strict Safe Mode 503 protection, per-domain SQLite milestones, and Core /_forms/project-brief intake bridged via form.submitted.',
  author: 'PapiHost Core',
  license: 'MIT',
  min_php: '8.1',
  entry: 'plugin.php',
  capabilities: ['site_app', 'http_routes', 'hooks', 'storage', 'storage_sqlite', 'mcp_tools'],
  hooks: ['plugin.installed', 'plugin.upgraded', 'form.submitted'],
  routes: [
    { method: 'GET', path: '/projects', public: true },
    { method: 'POST', path: '/projects', public: false },
    { method: 'GET', path: '/briefs', public: true },
  ],
  mcp_tools: [
    {
      name: 'plugin_client_portal_site_overview',
      description: 'Return active client projects, milestone progress, and received project briefs for this domain.',
      read_only: true,
    },
    {
      name: 'plugin_client_portal_site_add_project',
      description: 'Add a client project milestone to this Client Portal domain SQLite database.',
      read_only: false,
    },
  ],
  settings_schema: [
    {
      key: 'agency_name',
      label: 'Agency / Workspace Name',
      type: 'string',
      description: 'Displayed in the portal header and API overview.',
      default: 'Northstar Studio Portal',
    },
    {
      key: 'account_lead',
      label: 'Account Lead Contact',
      type: 'string',
      description: 'Primary contact displayed to clients inside the portal.',
      default: 'delivery@northstar.example',
    },
  ],
  default_settings: {
    agency_name: 'Northstar Studio Portal',
    account_lead: 'delivery@northstar.example',
  },
  site: {
    docroot: 'site',
    spa_fallback: true,
    mount_prefix: '/app-api',
    dynamic_fallback: false,
    cache_html: false,
    cacheable_paths: ['/assets/*'],
    dynamic_paths: ['/app-api/*'],
    isolated_storage: 'per_domain',
    safe_mode_static_fallback: false,
  },
};

const clientPortalPhp = `<?php
declare(strict_types=1);

use PapiHost\\Plugins\\PluginContext;

return static function (PluginContext $ctx): void {
    $ensureSchema = static function (PluginContext $c): \\PDO {
        $pdo = $c->getSqlite();
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS projects (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                client_name TEXT NOT NULL,
                milestone TEXT NOT NULL,
                stage TEXT NOT NULL DEFAULT "in_progress",
                due_date TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )'
        );
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS briefs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                sender_name TEXT NOT NULL,
                sender_email TEXT NOT NULL,
                scope TEXT NOT NULL,
                budget_tier TEXT NOT NULL DEFAULT "standard",
                created_at TEXT NOT NULL
            )'
        );

        $count = (int) $pdo->query('SELECT COUNT(*) FROM projects')->fetchColumn();
        if ($count === 0) {
            $now = gmdate('c');
            $stmt = $pdo->prepare('INSERT INTO projects (client_name, milestone, stage, due_date, updated_at) VALUES (?, ?, ?, ?, ?)');
            foreach ([
                ['Helios Energy', 'Site App Migration & Security Headers', 'in_progress', '2026-05-15'],
                ['Verve Retail', 'Multi-Domain Staging Rollout', 'review', '2026-05-28'],
            ] as $row) {
                $stmt->execute([$row[0], $row[1], $row[2], $row[3], $now]);
            }
        }
        return $pdo;
    };

    $ctx->on('plugin.installed', static function (array $payload, PluginContext $c) use ($ensureSchema): void {
        $ensureSchema($c);
    });

    $ctx->on('plugin.upgraded', static function (array $payload, PluginContext $c) use ($ensureSchema): void {
        $ensureSchema($c);
        $c->kvSet('schema_version', $c->version());
    });

    $ctx->on('form.submitted', static function (array $payload, PluginContext $c) use ($ensureSchema): void {
        if ((string) ($payload['form_id'] ?? '') !== 'project-brief') {
            return;
        }
        $data = is_array($payload['data'] ?? null) ? $payload['data'] : [];
        $name = trim((string) ($data['name'] ?? ''));
        $email = trim((string) ($data['email'] ?? ''));
        $scope = trim((string) ($data['scope'] ?? ''));
        $budget = trim((string) ($data['budget_tier'] ?? 'standard')) ?: 'standard';
        if ($name === '' || $scope === '') {
            return;
        }
        $pdo = $ensureSchema($c);
        $stmt = $pdo->prepare('INSERT INTO briefs (sender_name, sender_email, scope, budget_tier, created_at) VALUES (?, ?, ?, ?, ?)');
        $stmt->execute([$name, $email, $scope, $budget, gmdate('c')]);
    });

    $ctx->route('GET', '/projects', static function (array $req, PluginContext $c) use ($ensureSchema): array {
        $pdo = $ensureSchema($c);
        $rows = $pdo->query('SELECT id, client_name, milestone, stage, due_date, updated_at FROM projects ORDER BY id DESC LIMIT 100')->fetchAll(\\PDO::FETCH_ASSOC);
        return [
            'ok' => true,
            'agency_name' => (string) $c->getSetting('agency_name', 'Northstar Studio Portal'),
            'account_lead' => (string) $c->getSetting('account_lead', 'delivery@northstar.example'),
            'host' => $c->activeHost(),
            'isolated' => $c->isPerDomainIsolated(),
            'projects' => $rows,
        ];
    }, true);

    $ctx->route('POST', '/projects', static function (array $req, PluginContext $c) use ($ensureSchema): array {
        $body = is_array($req['body'] ?? null) ? $req['body'] : [];
        $client = trim((string) ($body['client_name'] ?? ''));
        $milestone = trim((string) ($body['milestone'] ?? ''));
        $stage = strtolower(trim((string) ($body['stage'] ?? 'in_progress')));
        $due = trim((string) ($body['due_date'] ?? 'TBD')) ?: 'TBD';
        if (!in_array($stage, ['planned', 'in_progress', 'review', 'complete'], true)) {
            $stage = 'in_progress';
        }
        if ($client === '' || $milestone === '') {
            return [
                'status' => 422,
                'headers' => ['Content-Type' => 'application/json; charset=utf-8'],
                'body' => json_encode(['ok' => false, 'error' => 'client_name and milestone are required.']),
            ];
        }
        $pdo = $ensureSchema($c);
        $now = gmdate('c');
        $stmt = $pdo->prepare('INSERT INTO projects (client_name, milestone, stage, due_date, updated_at) VALUES (?, ?, ?, ?, ?)');
        $stmt->execute([$client, $milestone, $stage, $due, $now]);
        return [
            'status' => 201,
            'headers' => ['Content-Type' => 'application/json; charset=utf-8'],
            'body' => json_encode(['ok' => true, 'id' => (int) $pdo->lastInsertId()]),
        ];
    }, false);

    $ctx->route('GET', '/briefs', static function (array $req, PluginContext $c) use ($ensureSchema): array {
        $pdo = $ensureSchema($c);
        $rows = $pdo->query('SELECT id, sender_name, sender_email, scope, budget_tier, created_at FROM briefs ORDER BY id DESC LIMIT 50')->fetchAll(\\PDO::FETCH_ASSOC);
        return ['ok' => true, 'count' => count($rows), 'briefs' => $rows];
    }, true);

    $ctx->registerMcpTool(
        'plugin_client_portal_site_overview',
        'Return active client projects, milestone progress, and received project briefs for this domain.',
        ['type' => 'object', 'properties' => new \\stdClass()],
        static function (array $args, PluginContext $c) use ($ensureSchema): array {
            $pdo = $ensureSchema($c);
            $projects = $pdo->query('SELECT id, client_name, milestone, stage, due_date FROM projects ORDER BY id DESC LIMIT 50')->fetchAll(\\PDO::FETCH_ASSOC);
            $briefs = $pdo->query('SELECT id, sender_name, budget_tier, created_at FROM briefs ORDER BY id DESC LIMIT 20')->fetchAll(\\PDO::FETCH_ASSOC);
            return [
                'agency_name' => (string) $c->getSetting('agency_name', 'Northstar Studio Portal'),
                'host' => $c->activeHost(),
                'projects' => $projects,
                'briefs' => $briefs,
            ];
        },
        true
    );

    $ctx->registerMcpTool(
        'plugin_client_portal_site_add_project',
        'Add a client project milestone to this Client Portal domain SQLite database.',
        [
            'type' => 'object',
            'required' => ['client_name', 'milestone'],
            'properties' => [
                'client_name' => ['type' => 'string', 'description' => 'Client organization name.'],
                'milestone' => ['type' => 'string', 'description' => 'Deliverable or milestone summary.'],
                'stage' => ['type' => 'string', 'enum' => ['planned', 'in_progress', 'review', 'complete']],
                'due_date' => ['type' => 'string', 'description' => 'Target ISO date (YYYY-MM-DD).'],
            ],
        ],
        static function (array $args, PluginContext $c) use ($ensureSchema): array {
            $client = trim((string) ($args['client_name'] ?? ''));
            $milestone = trim((string) ($args['milestone'] ?? ''));
            if ($client === '' || $milestone === '') {
                throw new \\InvalidArgumentException('client_name and milestone are required.');
            }
            $stage = strtolower(trim((string) ($args['stage'] ?? 'in_progress')));
            if (!in_array($stage, ['planned', 'in_progress', 'review', 'complete'], true)) {
                $stage = 'in_progress';
            }
            $due = trim((string) ($args['due_date'] ?? 'TBD')) ?: 'TBD';
            $pdo = $ensureSchema($c);
            $now = gmdate('c');
            $stmt = $pdo->prepare('INSERT INTO projects (client_name, milestone, stage, due_date, updated_at) VALUES (?, ?, ?, ?, ?)');
            $stmt->execute([$client, $milestone, $stage, $due, $now]);
            return ['ok' => true, 'id' => (int) $pdo->lastInsertId(), 'stage' => $stage];
        },
        false
    );
};
`;

const clientPortalIndexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Client Portal — PapiHost Site App</title>
    <link rel="stylesheet" href="/assets/styles.css" />
  </head>
  <body>
    <main class="shell">
      <header class="header">
        <div>
          <p class="eyebrow" id="portal-meta">PapiHost Site App &middot; mount_prefix: /app-api &middot; SPA</p>
          <h1 id="agency-name">Client Portal</h1>
        </div>
        <nav class="tabs" aria-label="Portal views">
          <button type="button" data-view="projects" class="active">Deliverables</button>
          <button type="button" data-view="briefs">New Project Brief</button>
        </nav>
      </header>

      <section id="view-projects" class="panel">
        <h2>Active Client Milestones</h2>
        <div id="projects-list" class="stack"></div>
      </section>

      <section id="view-briefs" class="panel" hidden>
        <h2>Submit a Project Brief</h2>
        <p class="muted">
          Validated by PapiHost Core Forms (<code>/_forms/project-brief</code>), hardened by companion
          <code>forms-attachments-captcha</code>, and bridged to per-domain SQLite via <code>form.submitted</code>.
        </p>
        <form id="brief-form" class="form" action="/_forms/project-brief" method="post">
          <input name="name" type="text" required placeholder="Your full name" />
          <input name="email" type="email" required placeholder="you@client.com" />
          <select name="budget_tier">
            <option value="starter">Starter Sprint</option>
            <option value="standard" selected>Standard Engagement</option>
            <option value="enterprise">Enterprise Retainer</option>
          </select>
          <textarea name="scope" rows="3" required placeholder="Outline goals, timeline, and target domains..."></textarea>
          <button type="submit">Submit Brief</button>
        </form>
        <p id="brief-status" class="muted" role="status"></p>
        <h3>Received Briefs</h3>
        <div id="briefs-list" class="stack"></div>
      </section>
    </main>
    <script src="/assets/app.js" defer></script>
  </body>
</html>
`;

const clientPortalCss = `:root {
  color-scheme: light;
  --bg: #f8fafc;
  --surface: #ffffff;
  --border: #e2e8f0;
  --ink: #0f172a;
  --muted: #475569;
  --accent: #1d4ed8;
}
* { box-sizing: border-box; }
body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--ink); line-height: 1.5; }
.shell { max-width: 820px; margin: 0 auto; padding: 36px 20px 64px; }
.header { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 16px; margin-bottom: 24px; }
.eyebrow { margin: 0 0 6px; font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
h1 { margin: 0; font-size: 28px; letter-spacing: -0.02em; }
h2 { margin: 0 0 12px; font-size: 16px; }
h3 { margin: 20px 0 10px; font-size: 14px; }
.tabs { display: flex; gap: 8px; }
.tabs button { border: 1px solid var(--border); background: #fff; color: var(--ink); border-radius: 8px; padding: 8px 14px; font-size: 13px; font-weight: 600; cursor: pointer; }
.tabs button.active { background: var(--accent); border-color: var(--accent); color: #fff; }
.panel { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 20px; }
.stack { display: grid; gap: 10px; }
.row { display: flex; justify-content: space-between; gap: 12px; padding: 10px 0; border-top: 1px solid #f1f5f9; }
.row:first-child { border-top: 0; padding-top: 0; }
.muted { font-size: 12px; color: var(--muted); }
.form { display: grid; gap: 10px; margin-top: 12px; }
.form input, .form select, .form textarea { border: 1px solid var(--border); border-radius: 8px; padding: 9px 12px; font: inherit; }
.form button { justify-self: start; border: 0; border-radius: 8px; background: var(--accent); color: #fff; font-weight: 600; padding: 9px 16px; cursor: pointer; }
`;

const clientPortalJs = `(function () {
  const agencyEl = document.getElementById('agency-name');
  const metaEl = document.getElementById('portal-meta');
  const projectsEl = document.getElementById('projects-list');
  const briefsEl = document.getElementById('briefs-list');
  const viewProjects = document.getElementById('view-projects');
  const viewBriefs = document.getElementById('view-briefs');
  const briefForm = document.getElementById('brief-form');
  const briefStatus = document.getElementById('brief-status');

  function esc(v) {
    return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  document.querySelectorAll('[data-view]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      const target = btn.getAttribute('data-view');
      document.querySelectorAll('[data-view]').forEach(function (b) {
        b.classList.toggle('active', b === btn);
      });
      if (viewProjects) viewProjects.hidden = target !== 'projects';
      if (viewBriefs) viewBriefs.hidden = target !== 'briefs';
    });
  });

  async function loadPortal() {
    try {
      const [pRes, bRes] = await Promise.all([
        fetch('/app-api/projects', { headers: { Accept: 'application/json' } }),
        fetch('/app-api/briefs', { headers: { Accept: 'application/json' } }),
      ]);
      const pData = await pRes.json();
      const bData = await bRes.json();
      if (pData.ok) {
        if (agencyEl && pData.agency_name) agencyEl.textContent = pData.agency_name;
        if (metaEl) metaEl.textContent = (pData.host || 'client-portal-site') + ' · /app-api · Lead: ' + (pData.account_lead || '');
        if (projectsEl && Array.isArray(pData.projects)) {
          projectsEl.innerHTML = pData.projects
            .map(function (p) {
              return '<div class="row"><div><strong>' + esc(p.client_name) + '</strong><div class="muted">' + esc(p.milestone) + '</div></div><div class="muted">' + esc(p.stage) + ' · due ' + esc(p.due_date) + '</div></div>';
            })
            .join('');
        }
      }
      if (bData.ok && briefsEl && Array.isArray(bData.briefs)) {
        briefsEl.innerHTML = bData.briefs.length
          ? bData.briefs
              .map(function (b) {
                return '<div class="row"><div><strong>' + esc(b.sender_name) + '</strong> (' + esc(b.budget_tier) + ')<div class="muted">' + esc(b.scope) + '</div></div></div>';
              })
              .join('')
          : '<p class="muted">No briefs submitted yet.</p>';
      }
    } catch {
      if (projectsEl) projectsEl.innerHTML = '<p class="muted">Unable to reach /app-api/projects.</p>';
    }
  }

  if (briefForm) {
    briefForm.addEventListener('submit', async function (e) {
      e.preventDefault();
      const fd = new FormData(briefForm);
      const res = await fetch('/_forms/project-brief', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          name: fd.get('name'),
          email: fd.get('email'),
          budget_tier: fd.get('budget_tier'),
          scope: fd.get('scope'),
        }),
      });
      if (briefStatus) briefStatus.textContent = res.ok ? 'Brief submitted and synced to portal SQLite.' : 'Submission blocked.';
      if (res.ok) {
        briefForm.reset();
        loadPortal();
      }
    });
  }

  loadPortal();
})();
`;

const projectBriefFormJson =
  JSON.stringify(
    {
      id: 'project-brief',
      title: 'Client Project Brief Intake',
      fields: [
        { name: 'name', type: 'text', required: true, maxLength: 120 },
        { name: 'email', type: 'email', required: true, maxLength: 180 },
        { name: 'budget_tier', type: 'select', required: true, options: ['starter', 'standard', 'enterprise'] },
        { name: 'scope', type: 'textarea', required: true, maxLength: 2000 },
      ],
      honeypot: '_company_url',
      rateLimitPerMinute: 6,
    },
    null,
    2
  ) + '\n';

const clientPortalReadme = `# Client Portal & Lead Hub Site App (\`client-portal-site\`)

Authenticated SPA **Site App (\`schema_version: "1.1"\`)** showcasing:
- **Custom API Mount Prefix (\`/app-api\`)** + **\`spa_fallback: true\`** + **\`safe_mode_static_fallback: false\`** (returns \`503\` rather than exposing stale HTML during Safe Mode).
- **Cross-Feature Bridge**: Declarative \`site/.papihost/forms/project-brief.json\` validated by Core \`/_forms/project-brief\` and synced straight into the portal's per-domain SQLite via \`form.submitted\`.
- **Companion Ecosystem Plugins**: \`webapp-auth-gate\`, \`forms-attachments-captcha\`, \`consent-compliance\`, \`security-headers\`, \`webhook-audit\`.
`;

export const clientPortalSitePlugin: ExamplePluginDefinition = {
  id: 'client-portal-site',
  slug: CLIENT_PORTAL_SITE_MANIFEST.slug,
  name: CLIENT_PORTAL_SITE_MANIFEST.name,
  version: CLIENT_PORTAL_SITE_MANIFEST.version,
  category: 'site-app',
  summary:
    'SPA Client Portal Site App with custom /app-api mount prefix, strict Safe Mode 503 protection, per-domain SQLite milestones, and Core /_forms/project-brief hook sync.',
  highlights: [
    'Custom mount_prefix (/app-api) + spa_fallback: true',
    'Core /_forms/project-brief -> form.submitted SQLite bridge',
    'Strict safe_mode_static_fallback: false + MCP tools',
  ],
  testScenario:
    'Deploy to portal.agency.example alongside webapp-auth-gate, forms-attachments-captcha, security-headers, and webhook-audit. Verify /app-api/projects and Core /_forms/project-brief syncing.',
  manifest: CLIENT_PORTAL_SITE_MANIFEST,
  files: {
    'plugin.json': JSON.stringify(CLIENT_PORTAL_SITE_MANIFEST, null, 2) + '\n',
    'plugin.php': clientPortalPhp,
    'site/index.html': clientPortalIndexHtml,
    'site/assets/styles.css': clientPortalCss,
    'site/assets/app.js': clientPortalJs,
    'site/.papihost/forms/project-brief.json': projectBriefFormJson,
    'README.md': clientPortalReadme,
  },
};
