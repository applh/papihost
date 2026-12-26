import { SITE_APP_STARTER_MANIFEST } from '../pluginManifest';
import type { ExamplePluginDefinition } from './types';

const siteAppStarterPhp = `<?php
declare(strict_types=1);

use PapiHost\\Plugins\\PluginContext;

return static function (PluginContext $ctx): void {
    $ensureSchema = static function (PluginContext $c): \\PDO {
        $pdo = $c->getSqlite();
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS notes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                body TEXT NOT NULL,
                tag TEXT NOT NULL DEFAULT "update",
                created_at TEXT NOT NULL
            )'
        );
        return $pdo;
    };

    $ctx->on('plugin.installed', static function (array $payload, PluginContext $c) use ($ensureSchema): void {
        $pdo = $ensureSchema($c);
        $count = (int) $pdo->query('SELECT COUNT(*) FROM notes')->fetchColumn();
        if ($count === 0) {
            $stmt = $pdo->prepare('INSERT INTO notes (title, body, tag, created_at) VALUES (?, ?, ?, ?)');
            $stmt->execute([
                'Welcome to PapiHost Site Apps',
                'Static assets are served from an immutable 1-inode site.zip while /api/* and /note/<id> run cleanly against this domain SQLite database.',
                'release',
                gmdate('c'),
            ]);
        }
    });

    $ctx->on('plugin.upgraded', static function (array $payload, PluginContext $c) use ($ensureSchema): void {
        $ensureSchema($c);
        $c->kvSet('last_upgraded_from', (string) ($payload['from_version'] ?? ''));
        $c->kvSet('last_upgraded_to', (string) ($payload['to_version'] ?? $c->version()));
    });

    $ctx->route('GET', '/items', static function (array $req, PluginContext $c) use ($ensureSchema): array {
        $pdo = $ensureSchema($c);
        $rows = $pdo->query('SELECT id, title, body, tag, created_at FROM notes ORDER BY id DESC LIMIT 100')->fetchAll(\\PDO::FETCH_ASSOC);
        return [
            'ok' => true,
            'site_title' => (string) $c->getSetting('site_title', 'Domain Notes & Changelog'),
            'host' => $c->activeHost(),
            'isolated' => $c->isPerDomainIsolated(),
            'version' => $c->version(),
            'items' => $rows,
        ];
    }, true);

    $ctx->route('POST', '/items', static function (array $req, PluginContext $c) use ($ensureSchema): array {
        if (!$c->getSetting('allow_public_post', true)) {
            return [
                'status' => 403,
                'headers' => ['Content-Type' => 'application/json; charset=utf-8'],
                'body' => json_encode(['ok' => false, 'error' => 'Public submissions are disabled in plugin settings.']),
            ];
        }
        $bodyData = is_array($req['body'] ?? null) ? $req['body'] : [];
        $title = trim((string) ($bodyData['title'] ?? ''));
        $body = trim((string) ($bodyData['body'] ?? ''));
        $tag = strtolower(trim((string) ($bodyData['tag'] ?? 'update')));
        if (!in_array($tag, ['update', 'release', 'notice', 'fix'], true)) {
            $tag = 'update';
        }
        if ($title === '' || strlen($title) > 140 || $body === '' || strlen($body) > 2000) {
            return [
                'status' => 422,
                'headers' => ['Content-Type' => 'application/json; charset=utf-8'],
                'body' => json_encode(['ok' => false, 'error' => 'title (1-140 chars) and body (1-2000 chars) are required.']),
            ];
        }

        $pdo = $ensureSchema($c);
        $createdAt = gmdate('c');
        $stmt = $pdo->prepare('INSERT INTO notes (title, body, tag, created_at) VALUES (?, ?, ?, ?)');
        $stmt->execute([$title, $body, $tag, $createdAt]);
        $id = (int) $pdo->lastInsertId();

        return [
            'status' => 201,
            'headers' => ['Content-Type' => 'application/json; charset=utf-8'],
            'body' => json_encode([
                'ok' => true,
                'item' => [
                    'id' => $id,
                    'title' => $title,
                    'body' => $body,
                    'tag' => $tag,
                    'created_at' => $createdAt,
                ],
            ]),
        ];
    }, true);

    $ctx->route('DELETE', '/items/:id', static function (array $req, PluginContext $c) use ($ensureSchema): array {
        $params = is_array($req['params'] ?? null) ? $req['params'] : [];
        $id = (int) ($params['id'] ?? 0);
        if ($id <= 0) {
            return [
                'status' => 400,
                'headers' => ['Content-Type' => 'application/json; charset=utf-8'],
                'body' => json_encode(['ok' => false, 'error' => 'Invalid item id.']),
            ];
        }
        $pdo = $ensureSchema($c);
        $stmt = $pdo->prepare('DELETE FROM notes WHERE id = ?');
        $stmt->execute([$id]);
        return ['ok' => true, 'deleted_id' => $id];
    }, true);

    $ctx->on('front_site.not_found', static function (array $req, PluginContext $c) use ($ensureSchema): ?array {
        $path = (string) ($req['path'] ?? '/');
        if (preg_match('#^/note/([0-9]+)$#', $path, $m) !== 1) {
            return null;
        }
        $id = (int) $m[1];
        $pdo = $ensureSchema($c);
        $stmt = $pdo->prepare('SELECT id, title, body, tag, created_at FROM notes WHERE id = ?');
        $stmt->execute([$id]);
        $row = $stmt->fetch(\\PDO::FETCH_ASSOC);
        if (!is_array($row)) {
            return null;
        }

        $siteTitle = htmlspecialchars((string) $c->getSetting('site_title', 'Domain Notes & Changelog'), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $title = htmlspecialchars((string) $row['title'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $body = nl2br(htmlspecialchars((string) $row['body'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8'));
        $tag = htmlspecialchars((string) $row['tag'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $created = htmlspecialchars((string) $row['created_at'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');

        $html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            . '<title>' . $title . ' — ' . $siteTitle . '</title>'
            . '<link rel="stylesheet" href="/assets/styles.css"></head><body>'
            . '<main class="shell"><a class="back" href="/">&larr; Back to ' . $siteTitle . '</a>'
            . '<article class="card"><span class="tag">' . $tag . '</span><h1>' . $title . '</h1>'
            . '<p class="meta">Published ' . $created . '</p><div class="body">' . $body . '</div></article>'
            . '</main></body></html>';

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
        'plugin_site_app_starter_list_items',
        'List published notes/changelog items stored in this domain SQLite database.',
        ['type' => 'object', 'properties' => new \\stdClass()],
        static function (array $args, PluginContext $c) use ($ensureSchema): array {
            $pdo = $ensureSchema($c);
            $rows = $pdo->query('SELECT id, title, body, tag, created_at FROM notes ORDER BY id DESC LIMIT 50')->fetchAll(\\PDO::FETCH_ASSOC);
            return ['count' => count($rows), 'items' => $rows];
        },
        true
    );

    $ctx->registerMcpTool(
        'plugin_site_app_starter_add_item',
        'Add a new note or changelog entry to this Site App domain database.',
        [
            'type' => 'object',
            'required' => ['title', 'body'],
            'properties' => [
                'title' => ['type' => 'string', 'description' => 'Entry title (1-140 chars).'],
                'body' => ['type' => 'string', 'description' => 'Plain-text entry body (1-2000 chars).'],
                'tag' => ['type' => 'string', 'enum' => ['update', 'release', 'notice', 'fix']],
            ],
        ],
        static function (array $args, PluginContext $c) use ($ensureSchema): array {
            $title = trim((string) ($args['title'] ?? ''));
            $body = trim((string) ($args['body'] ?? ''));
            $tag = strtolower(trim((string) ($args['tag'] ?? 'update')));
            if ($title === '' || $body === '') {
                throw new \\InvalidArgumentException('title and body are required.');
            }
            if (!in_array($tag, ['update', 'release', 'notice', 'fix'], true)) {
                $tag = 'update';
            }
            $pdo = $ensureSchema($c);
            $createdAt = gmdate('c');
            $stmt = $pdo->prepare('INSERT INTO notes (title, body, tag, created_at) VALUES (?, ?, ?, ?)');
            $stmt->execute([$title, $body, $tag, $createdAt]);
            return [
                'ok' => true,
                'id' => (int) $pdo->lastInsertId(),
                'title' => $title,
                'tag' => $tag,
                'created_at' => $createdAt,
            ];
        },
        false
    );
};
`;

const siteIndexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Domain Notes &amp; Changelog — PapiHost Site App</title>
    <link rel="stylesheet" href="/assets/styles.css" />
  </head>
  <body>
    <main class="shell">
      <header class="hero">
        <span class="eyebrow">PapiHost Site App &middot; plugin_site</span>
        <h1 id="site-title">Domain Notes &amp; Changelog</h1>
        <p class="subtitle">
          Static frontend served from an immutable 1-inode <code>site.zip</code>, paired with a clean
          <code>/api/*</code> PHP backend and per-domain SQLite storage.
        </p>
      </header>

      <section class="card">
        <h2>Post a new entry</h2>
        <form id="note-form" class="form">
          <div class="row">
            <label>
              <span>Title</span>
              <input id="note-title" name="title" type="text" required maxlength="140" placeholder="v1.1.0 deployed to production" />
            </label>
            <label>
              <span>Tag</span>
              <select id="note-tag" name="tag">
                <option value="update">Update</option>
                <option value="release">Release</option>
                <option value="notice">Notice</option>
                <option value="fix">Fix</option>
              </select>
            </label>
          </div>
          <label>
            <span>Details</span>
            <textarea id="note-body" name="body" rows="3" required maxlength="2000" placeholder="Describe what changed for visitors on this domain..."></textarea>
          </label>
          <div class="actions">
            <button type="submit">Publish Entry</button>
            <span id="form-status" class="status" role="status"></span>
          </div>
        </form>
      </section>

      <section class="feed">
        <div class="feed-header">
          <h2>Recent entries</h2>
          <span id="meta-info" class="meta"></span>
        </div>
        <div id="items-list" class="items"></div>
      </section>
    </main>
    <script src="/assets/app.js" defer></script>
  </body>
</html>
`;

const siteStylesCss = `:root {
  color-scheme: light;
  --bg: #f8fafc;
  --card: #ffffff;
  --border: #e2e8f0;
  --ink: #0f172a;
  --muted: #475569;
  --accent: #0f766e;
  --accent-hover: #115e59;
}

* {
  box-sizing: border-box;
}

body {
  margin: 0;
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  background: var(--bg);
  color: var(--ink);
  line-height: 1.5;
}

.shell {
  max-width: 780px;
  margin: 0 auto;
  padding: 40px 20px 72px;
}

.hero {
  margin-bottom: 28px;
}

.eyebrow {
  display: inline-block;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--accent);
  margin-bottom: 8px;
}

h1 {
  margin: 0 0 8px;
  font-size: 30px;
  letter-spacing: -0.02em;
}

h2 {
  margin: 0 0 14px;
  font-size: 18px;
}

.subtitle {
  margin: 0;
  color: var(--muted);
}

.card {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 20px;
  margin-bottom: 24px;
}

.form {
  display: grid;
  gap: 14px;
}

.row {
  display: grid;
  grid-template-columns: 1fr 160px;
  gap: 12px;
}

@media (max-width: 600px) {
  .row {
    grid-template-columns: 1fr;
  }
}

label {
  display: grid;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
}

input,
select,
textarea {
  width: 100%;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px 12px;
  font: inherit;
  color: var(--ink);
  background: #fff;
}

.actions {
  display: flex;
  align-items: center;
  gap: 12px;
}

button {
  appearance: none;
  border: 0;
  border-radius: 8px;
  background: var(--accent);
  color: #fff;
  font: 600 14px/1 inherit;
  padding: 10px 16px;
  cursor: pointer;
}

button:hover {
  background: var(--accent-hover);
}

button.ghost {
  background: transparent;
  color: #b91c1c;
  border: 1px solid #fecaca;
  padding: 6px 10px;
  font-size: 12px;
}

.feed-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}

.items {
  display: grid;
  gap: 12px;
}

.item-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 6px;
}

.tag {
  display: inline-block;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--accent);
  background: #f0fdfa;
  border: 1px solid #99f6e4;
  border-radius: 999px;
  padding: 2px 8px;
}

.meta,
.status {
  font-size: 12px;
  color: var(--muted);
}

.back {
  display: inline-block;
  margin-bottom: 16px;
  color: var(--accent);
  text-decoration: none;
  font-weight: 600;
}
`;

const siteAppJs = `(function () {
  const listEl = document.getElementById('items-list');
  const titleEl = document.getElementById('site-title');
  const metaEl = document.getElementById('meta-info');
  const formEl = document.getElementById('note-form');
  const statusEl = document.getElementById('form-status');

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  async function loadItems() {
    if (!listEl) return;
    listEl.innerHTML = '<p class="meta">Loading entries...</p>';
    try {
      const res = await fetch('/api/items', { headers: { Accept: 'application/json' } });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        listEl.innerHTML = '<p class="meta">Failed to load items.</p>';
        return;
      }
      if (titleEl && data.site_title) titleEl.textContent = data.site_title;
      if (metaEl) {
        metaEl.textContent = (data.host ? data.host + ' · ' : '') + (data.isolated ? 'per-domain SQLite' : 'shared SQLite');
      }
      const items = Array.isArray(data.items) ? data.items : [];
      if (items.length === 0) {
        listEl.innerHTML = '<p class="meta">No entries yet. Publish the first note above.</p>';
        return;
      }
      listEl.innerHTML = items
        .map(function (item) {
          return (
            '<article class="card">' +
            '<div class="item-head">' +
            '<span class="tag">' + escapeHtml(item.tag || 'update') + '</span>' +
            '<button class="ghost" data-delete-id="' + Number(item.id) + '" type="button">Delete</button>' +
            '</div>' +
            '<h3><a href="/note/' + Number(item.id) + '">' + escapeHtml(item.title) + '</a></h3>' +
            '<p>' + escapeHtml(item.body) + '</p>' +
            '<p class="meta">' + escapeHtml(item.created_at || '') + '</p>' +
            '</article>'
          );
        })
        .join('');
    } catch {
      listEl.innerHTML = '<p class="meta">Network error contacting /api/items.</p>';
    }
  }

  if (listEl) {
    listEl.addEventListener('click', async function (e) {
      const target = e.target;
      if (!(target instanceof HTMLElement)) return;
      const id = target.getAttribute('data-delete-id');
      if (!id) return;
      await fetch('/api/items/' + encodeURIComponent(id), { method: 'DELETE' });
      loadItems();
    });
  }

  if (formEl) {
    formEl.addEventListener('submit', async function (e) {
      e.preventDefault();
      if (statusEl) statusEl.textContent = 'Publishing...';
      const titleInput = document.getElementById('note-title');
      const bodyInput = document.getElementById('note-body');
      const tagInput = document.getElementById('note-tag');
      try {
        const res = await fetch('/api/items', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: titleInput ? titleInput.value : '',
            body: bodyInput ? bodyInput.value : '',
            tag: tagInput ? tagInput.value : 'update',
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          if (statusEl) statusEl.textContent = data.error || 'Failed to publish.';
          return;
        }
        formEl.reset();
        if (statusEl) statusEl.textContent = 'Published!';
        loadItems();
      } catch {
        if (statusEl) statusEl.textContent = 'Network error.';
      }
    });
  }

  loadItems();
})();
`;

const siteAppStarterReadme = `# Domain Notes & Changelog Site App (\`site-app-starter\`)

Reference **PapiHost Site App** (\`schema_version: "1.1"\`, capability \`site_app\`) designed to be deployed directly to a managed domain in \`plugin_site\` mode.

## Archive Structure
- \`plugin.json\` — Manifest v1.1 declaring \`site.docroot: "site"\`, \`mount_prefix: "/api"\`, \`isolated_storage: "per_domain"\`, and \`dynamic_fallback: true\`.
- \`plugin.php\` — Backend PHP routes (\`GET /items\`, \`POST /items\`, \`DELETE /items/:id\`), \`front_site.not_found\` SSR handler for \`/note/<id>\`, \`plugin.upgraded\` hook, and MCP tools.
- \`site/\` — Strictly static frontend packed into an immutable 1-inode \`site.zip\` on install (\`index.html\`, \`assets/styles.css\`, \`assets/app.js\`).

## Deploy to a Domain
- **1-to-1 bespoke deploy**: \`papihost_domains_plugin_site_deploy\` with this ZIP and \`host: "notes.example.com"\`.
- **1-to-many reusable binding**: Install once, then call \`papihost_domains_plugin_site_bind\` for each domain (\`alpha.example.com\`, \`beta.example.com\`) to get isolated per-domain SQLite storage (\`storage/domains/<host>/data/site-app-starter.sqlite\`).
`;

export const siteAppStarterPlugin: ExamplePluginDefinition = {
  id: 'site-app-starter',
  slug: SITE_APP_STARTER_MANIFEST.slug,
  name: SITE_APP_STARTER_MANIFEST.name,
  version: SITE_APP_STARTER_MANIFEST.version,
  category: 'site-app',
  summary:
    'Reference full-stack Site App ZIP: static frontend in site/ packed into 1-inode site.zip + clean /api/* backend, per-domain SQLite isolation, dynamic /note/<id> SSR, and MCP tools.',
  highlights: [
    'Manifest v1.1 site_app (static site/ + clean /api/* mount)',
    'Per-domain isolated SQLite DB & pre-upgrade snapshots',
    'Dynamic /note/<id> SSR fallback + read/write MCP tools',
  ],
  testScenario:
    'Deploy directly to a domain via Domains -> Plugin Site (Site App) or bind to multiple domains to verify isolated per-domain SQLite data, /api/items CRUD, and /note/1 SSR.',
  manifest: SITE_APP_STARTER_MANIFEST,
  files: {
    'plugin.json': JSON.stringify(SITE_APP_STARTER_MANIFEST, null, 2) + '\n',
    'plugin.php': siteAppStarterPhp,
    'site/index.html': siteIndexHtml,
    'site/assets/styles.css': siteStylesCss,
    'site/assets/app.js': siteAppJs,
    'README.md': siteAppStarterReadme,
  },
};
