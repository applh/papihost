import type { PluginManifest } from '../pluginManifest';
import type { ExamplePluginDefinition } from './types';

export const DOCS_KB_SITE_MANIFEST: PluginManifest = {
  schema_version: '1.1',
  slug: 'docs-kb-site',
  name: 'Documentation & Knowledge Base Site App',
  version: '1.0.0',
  description:
    'Reusable multi-brand Docs Site App with opt-in Tier-1 HTML caching (cache_html: true), SQLite article search & helpfulness votes, /docs/<slug> SSR, sitemap hook, and Core doc-request form.',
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
    { method: 'GET', path: '/articles', public: true },
    { method: 'GET', path: '/search', public: true },
    { method: 'POST', path: '/feedback', public: true },
  ],
  mcp_tools: [
    {
      name: 'plugin_docs_kb_site_list_articles',
      description: 'List knowledge base articles and helpfulness metrics stored for this docs domain.',
      read_only: true,
    },
    {
      name: 'plugin_docs_kb_site_upsert_article',
      description: 'Create or update a documentation article slug in this domain SQLite knowledge base.',
      read_only: false,
    },
  ],
  settings_schema: [
    {
      key: 'product_name',
      label: 'Product Name',
      type: 'string',
      description: 'Brand title rendered across static and SSR documentation pages.',
      default: 'PapiHost Docs',
    },
    {
      key: 'default_locale',
      label: 'Default Locale',
      type: 'select',
      description: 'Fallback documentation language paired with i18n-locale-router.',
      options: ['en', 'fr', 'de', 'es'],
      default: 'en',
    },
  ],
  default_settings: {
    product_name: 'PapiHost Docs',
    default_locale: 'en',
  },
  site: {
    docroot: 'site',
    spa_fallback: false,
    mount_prefix: '/api',
    dynamic_fallback: true,
    cache_html: true,
    cacheable_paths: ['/assets/*', '/docs/getting-started.html'],
    dynamic_paths: ['/api/*', '/docs/*'],
    isolated_storage: 'per_domain',
    safe_mode_static_fallback: true,
  },
};

const docsKbPhp = `<?php
declare(strict_types=1);

use PapiHost\\Plugins\\PluginContext;

return static function (PluginContext $ctx): void {
    $ensureSchema = static function (PluginContext $c): \\PDO {
        $pdo = $c->getSqlite();
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS articles (
                slug TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                category TEXT NOT NULL DEFAULT "guides",
                body TEXT NOT NULL,
                helpful_yes INTEGER NOT NULL DEFAULT 0,
                helpful_no INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL
            )'
        );
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS doc_requests (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                topic TEXT NOT NULL,
                email TEXT NOT NULL,
                created_at TEXT NOT NULL
            )'
        );

        $count = (int) $pdo->query('SELECT COUNT(*) FROM articles')->fetchColumn();
        if ($count === 0) {
            $now = gmdate('c');
            $stmt = $pdo->prepare(
                'INSERT INTO articles (slug, title, category, body, helpful_yes, helpful_no, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
            );
            foreach ([
                [
                    'deploy-site-app',
                    'Deploy a Site App ZIP in 60 Seconds',
                    'getting-started',
                    'Package your static HTML/CSS/JS inside site/, keep plugin.php at the root, and deploy via papihost_domains_plugin_site_deploy.',
                ],
                [
                    'multi-domain-pinning',
                    '1-to-Many Version Pinning Across Domains',
                    'architecture',
                    'Install docs-kb-site once and bind docs.brand-a.com to v1.0.0 and docs-beta.brand-b.com to v1.1.0 with isolated per-domain SQLite files.',
                ],
                [
                    'tier1-cache-rules',
                    'Combining Tier-1 Apache Cache with Dynamic APIs',
                    'performance',
                    'Enable cache_html: true for static docs while listing /api/* in dynamic_paths so search and feedback votes stay fresh.',
                ],
            ] as $seed) {
                $stmt->execute([$seed[0], $seed[1], $seed[2], $seed[3], 4, 0, $now]);
            }
        }
        return $pdo;
    };

    $ctx->on('plugin.installed', static function (array $payload, PluginContext $c) use ($ensureSchema): void {
        $ensureSchema($c);
    });

    $ctx->on('plugin.upgraded', static function (array $payload, PluginContext $c) use ($ensureSchema): void {
        $ensureSchema($c);
        $c->kvSet('upgraded_to', $c->version());
    });

    $ctx->on('form.submitted', static function (array $payload, PluginContext $c) use ($ensureSchema): void {
        if ((string) ($payload['form_id'] ?? '') !== 'doc-request') {
            return;
        }
        $data = is_array($payload['data'] ?? null) ? $payload['data'] : [];
        $topic = trim((string) ($data['topic'] ?? ''));
        $email = trim((string) ($data['email'] ?? ''));
        if ($topic === '') {
            return;
        }
        $pdo = $ensureSchema($c);
        $stmt = $pdo->prepare('INSERT INTO doc_requests (topic, email, created_at) VALUES (?, ?, ?)');
        $stmt->execute([$topic, $email, gmdate('c')]);
    });

    $ctx->on('seo.sitemap_urls', static function (array $urls, array $req, PluginContext $c) use ($ensureSchema): array {
        $pdo = $ensureSchema($c);
        $rows = $pdo->query('SELECT slug, updated_at FROM articles ORDER BY slug ASC LIMIT 250')->fetchAll(\\PDO::FETCH_ASSOC);
        foreach ($rows as $row) {
            $urls[] = [
                'loc' => '/docs/' . rawurlencode((string) $row['slug']),
                'lastmod' => (string) ($row['updated_at'] ?? gmdate('c')),
                'changefreq' => 'weekly',
                'priority' => '0.8',
            ];
        }
        return $urls;
    });

    $ctx->route('GET', '/articles', static function (array $req, PluginContext $c) use ($ensureSchema): array {
        $pdo = $ensureSchema($c);
        $rows = $pdo->query(
            'SELECT slug, title, category, body, helpful_yes, helpful_no, updated_at FROM articles ORDER BY category ASC, title ASC LIMIT 100'
        )->fetchAll(\\PDO::FETCH_ASSOC);
        return [
            'ok' => true,
            'product_name' => (string) $c->getSetting('product_name', 'PapiHost Docs'),
            'locale' => (string) $c->getSetting('default_locale', 'en'),
            'host' => $c->activeHost(),
            'version' => $c->version(),
            'articles' => $rows,
        ];
    }, true);

    $ctx->route('GET', '/search', static function (array $req, PluginContext $c) use ($ensureSchema): array {
        $queryMap = is_array($req['query'] ?? null) ? $req['query'] : [];
        $q = trim((string) ($queryMap['q'] ?? ''));
        $pdo = $ensureSchema($c);
        if ($q === '') {
            $rows = $pdo->query('SELECT slug, title, category, updated_at FROM articles ORDER BY title ASC LIMIT 20')->fetchAll(\\PDO::FETCH_ASSOC);
            return ['ok' => true, 'query' => '', 'results' => $rows];
        }
        $like = '%' . $q . '%';
        $stmt = $pdo->prepare(
            'SELECT slug, title, category, body, updated_at FROM articles WHERE title LIKE ? OR body LIKE ? OR category LIKE ? ORDER BY title ASC LIMIT 25'
        );
        $stmt->execute([$like, $like, $like]);
        $rows = $stmt->fetchAll(\\PDO::FETCH_ASSOC);
        return ['ok' => true, 'query' => $q, 'count' => count($rows), 'results' => $rows];
    }, true);

    $ctx->route('POST', '/feedback', static function (array $req, PluginContext $c) use ($ensureSchema): array {
        $body = is_array($req['body'] ?? null) ? $req['body'] : [];
        $slug = strtolower(trim((string) ($body['slug'] ?? '')));
        $helpful = (bool) ($body['helpful'] ?? true);
        if ($slug === '' || preg_match('/^[a-z0-9-]+$/', $slug) !== 1) {
            return [
                'status' => 422,
                'headers' => ['Content-Type' => 'application/json; charset=utf-8'],
                'body' => json_encode(['ok' => false, 'error' => 'Valid article slug is required.']),
            ];
        }
        $pdo = $ensureSchema($c);
        $col = $helpful ? 'helpful_yes' : 'helpful_no';
        $stmt = $pdo->prepare('UPDATE articles SET ' . $col . ' = ' . $col . ' + 1 WHERE slug = ?');
        $stmt->execute([$slug]);
        return ['ok' => true, 'slug' => $slug, 'helpful' => $helpful];
    }, true);

    $ctx->on('front_site.not_found', static function (array $req, PluginContext $c) use ($ensureSchema): ?array {
        $path = (string) ($req['path'] ?? '/');
        if (preg_match('#^/docs/([a-z0-9-]+)$#', $path, $m) !== 1) {
            return null;
        }
        $slug = $m[1];
        $pdo = $ensureSchema($c);
        $stmt = $pdo->prepare('SELECT slug, title, category, body, helpful_yes, helpful_no, updated_at FROM articles WHERE slug = ?');
        $stmt->execute([$slug]);
        $row = $stmt->fetch(\\PDO::FETCH_ASSOC);
        if (!is_array($row)) {
            return null;
        }
        $product = htmlspecialchars((string) $c->getSetting('product_name', 'PapiHost Docs'), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $title = htmlspecialchars((string) $row['title'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $category = htmlspecialchars((string) $row['category'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $body = nl2br(htmlspecialchars((string) $row['body'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8'));
        $updated = htmlspecialchars((string) $row['updated_at'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');

        $html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            . '<title>' . $title . ' — ' . $product . '</title>'
            . '<link rel="stylesheet" href="/assets/styles.css"></head><body>'
            . '<main class="shell"><a class="back" href="/">&larr; All ' . $product . '</a>'
            . '<article class="panel"><div class="eyebrow">' . $category . ' &middot; Updated ' . $updated . '</div>'
            . '<h1>' . $title . '</h1><div class="prose">' . $body . '</div></article></main></body></html>';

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
        'plugin_docs_kb_site_list_articles',
        'List knowledge base articles and helpfulness metrics stored for this docs domain.',
        ['type' => 'object', 'properties' => new \\stdClass()],
        static function (array $args, PluginContext $c) use ($ensureSchema): array {
            $pdo = $ensureSchema($c);
            $rows = $pdo->query('SELECT slug, title, category, helpful_yes, helpful_no, updated_at FROM articles ORDER BY slug ASC')->fetchAll(\\PDO::FETCH_ASSOC);
            return ['host' => $c->activeHost(), 'count' => count($rows), 'articles' => $rows];
        },
        true
    );

    $ctx->registerMcpTool(
        'plugin_docs_kb_site_upsert_article',
        'Create or update a documentation article slug in this domain SQLite knowledge base.',
        [
            'type' => 'object',
            'required' => ['slug', 'title', 'body'],
            'properties' => [
                'slug' => ['type' => 'string', 'description' => 'Lowercase URL slug (e.g. quickstart-guide).'],
                'title' => ['type' => 'string', 'description' => 'Article headline.'],
                'category' => ['type' => 'string', 'description' => 'Section label (e.g. guides, api).'],
                'body' => ['type' => 'string', 'description' => 'Plain-text documentation content.'],
            ],
        ],
        static function (array $args, PluginContext $c) use ($ensureSchema): array {
            $slug = strtolower(trim((string) ($args['slug'] ?? '')));
            $title = trim((string) ($args['title'] ?? ''));
            $category = trim((string) ($args['category'] ?? 'guides')) ?: 'guides';
            $body = trim((string) ($args['body'] ?? ''));
            if ($slug === '' || preg_match('/^[a-z0-9-]+$/', $slug) !== 1 || $title === '' || $body === '') {
                throw new \\InvalidArgumentException('Valid lowercase slug, title, and body are required.');
            }
            $pdo = $ensureSchema($c);
            $now = gmdate('c');
            $stmt = $pdo->prepare(
                'INSERT INTO articles (slug, title, category, body, updated_at) VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT(slug) DO UPDATE SET title = excluded.title, category = excluded.category, body = excluded.body, updated_at = excluded.updated_at'
            );
            $stmt->execute([$slug, $title, $category, $body, $now]);
            return ['ok' => true, 'slug' => $slug, 'url' => '/docs/' . $slug, 'updated_at' => $now];
        },
        false
    );
};
`;

const docsIndexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Knowledge Base — PapiHost Docs Site App</title>
    <link rel="stylesheet" href="/assets/styles.css" />
  </head>
  <body>
    <main class="shell">
      <header class="hero">
        <p class="eyebrow" id="docs-meta">PapiHost Site App &middot; cache_html: true</p>
        <h1 id="product-name">Documentation &amp; Knowledge Base</h1>
        <p class="muted">
          Static entry pages served at Tier-1 speed alongside live SQLite search (<code>/api/search</code>) and
          dynamic article SSR (<code>/docs/&lt;slug&gt;</code>).
        </p>
        <div class="search-bar">
          <input id="search-input" type="search" placeholder="Search documentation articles..." />
          <a class="link-btn" href="/docs/getting-started.html">Static Quickstart &rarr;</a>
        </div>
      </header>

      <section class="panel">
        <h2>Articles</h2>
        <div id="articles-list" class="stack"></div>
      </section>

      <section class="panel">
        <h2>Request a Missing Topic</h2>
        <form id="doc-request-form" class="request-form" action="/_forms/doc-request" method="post">
          <input type="text" name="topic" required placeholder="Topic or API guide you need..." />
          <input type="email" name="email" required placeholder="you@company.com" />
          <button type="submit">Send Request</button>
        </form>
        <p id="request-status" class="muted" role="status"></p>
      </section>
    </main>
    <script src="/assets/app.js" defer></script>
  </body>
</html>
`;

const docsGettingStartedHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Getting Started — PapiHost Docs Site App</title>
    <link rel="stylesheet" href="/assets/styles.css" />
  </head>
  <body>
    <main class="shell">
      <a class="back" href="/">&larr; Back to Knowledge Base</a>
      <article class="panel">
        <p class="eyebrow">Static Pre-Rendered Guide &middot; Tier-1 Cacheable</p>
        <h1>Getting Started with 1-to-Many Docs Site Apps</h1>
        <p class="prose">
          This static HTML page is packed inside the immutable 1-inode <code>site.zip</code> and eligible for
          0 ms Apache Tier-1 caching because <code>cache_html: true</code> is enabled in <code>plugin.json</code>.
          Meanwhile, <code>/api/search</code> and <code>/api/feedback</code> stay strictly dynamic.
        </p>
      </article>
    </main>
  </body>
</html>
`;

const docsStylesCss = `:root {
  color-scheme: light;
  --bg: #f8fafc;
  --surface: #ffffff;
  --border: #e2e8f0;
  --ink: #0f172a;
  --muted: #475569;
  --accent: #0f766e;
}
* { box-sizing: border-box; }
body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--ink); line-height: 1.55; }
.shell { max-width: 820px; margin: 0 auto; padding: 36px 20px 64px; }
.hero { margin-bottom: 24px; }
.eyebrow { margin: 0 0 6px; font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--accent); }
h1 { margin: 0 0 8px; font-size: 28px; letter-spacing: -0.02em; }
h2 { margin: 0 0 12px; font-size: 16px; }
.muted { font-size: 13px; color: var(--muted); }
.search-bar { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 16px; }
.search-bar input { flex: 1 1 260px; border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; font: inherit; background: #fff; }
.link-btn { display: inline-flex; align-items: center; padding: 9px 14px; border: 1px solid var(--border); border-radius: 8px; background: #fff; color: var(--ink); text-decoration: none; font-size: 13px; font-weight: 600; }
.panel { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 20px; margin-bottom: 18px; }
.stack { display: grid; gap: 12px; }
.article-row { padding-top: 12px; border-top: 1px solid #f1f5f9; }
.article-row:first-child { padding-top: 0; border-top: 0; }
.article-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.vote-btn { border: 1px solid var(--border); background: #fff; border-radius: 6px; padding: 4px 10px; font-size: 12px; cursor: pointer; }
.request-form { display: flex; flex-wrap: wrap; gap: 10px; }
.request-form input { flex: 1 1 200px; border: 1px solid var(--border); border-radius: 8px; padding: 9px 12px; font: inherit; }
.request-form button { border: 0; border-radius: 8px; background: var(--accent); color: #fff; font-weight: 600; padding: 9px 16px; cursor: pointer; }
.back { display: inline-block; margin-bottom: 16px; color: var(--accent); text-decoration: none; font-weight: 600; font-size: 13px; }
.prose { font-size: 15px; color: #1e293b; }
`;

const docsAppJs = `(function () {
  const listEl = document.getElementById('articles-list');
  const productEl = document.getElementById('product-name');
  const metaEl = document.getElementById('docs-meta');
  const searchEl = document.getElementById('search-input');
  const reqFormEl = document.getElementById('doc-request-form');
  const reqStatusEl = document.getElementById('request-status');

  function esc(v) {
    return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function renderArticles(items) {
    if (!listEl) return;
    if (!items.length) {
      listEl.innerHTML = '<p class="muted">No matching documentation articles.</p>';
      return;
    }
    listEl.innerHTML = items
      .map(function (a) {
        return (
          '<div class="article-row">' +
          '<div class="article-head">' +
          '<a href="/docs/' + encodeURIComponent(a.slug) + '"><strong>' + esc(a.title) + '</strong></a>' +
          '<button class="vote-btn" type="button" data-vote-slug="' + esc(a.slug) + '">Helpful (' + Number(a.helpful_yes || 0) + ')</button>' +
          '</div>' +
          '<div class="muted">' + esc(a.category || 'guides') + '</div>' +
          (a.body ? '<p>' + esc(a.body) + '</p>' : '') +
          '</div>'
        );
      })
      .join('');
  }

  async function loadArticles(query) {
    const endpoint = query ? '/api/search?q=' + encodeURIComponent(query) : '/api/articles';
    try {
      const res = await fetch(endpoint, { headers: { Accept: 'application/json' } });
      const data = await res.json();
      if (!res.ok || !data.ok) return;
      if (productEl && data.product_name) productEl.textContent = data.product_name;
      if (metaEl && data.host) {
        metaEl.textContent = data.host + ' · locale ' + (data.locale || 'en') + ' · v' + (data.version || '1.0.0');
      }
      renderArticles(Array.isArray(data.articles) ? data.articles : Array.isArray(data.results) ? data.results : []);
    } catch {
      if (listEl) listEl.innerHTML = '<p class="muted">Unable to query /api/articles.</p>';
    }
  }

  if (searchEl) {
    searchEl.addEventListener('input', function () {
      loadArticles(searchEl.value.trim());
    });
  }

  if (listEl) {
    listEl.addEventListener('click', async function (e) {
      const target = e.target;
      if (!(target instanceof HTMLElement)) return;
      const slug = target.getAttribute('data-vote-slug');
      if (!slug) return;
      await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug: slug, helpful: true }),
      });
      loadArticles(searchEl ? searchEl.value.trim() : '');
    });
  }

  if (reqFormEl) {
    reqFormEl.addEventListener('submit', async function (e) {
      e.preventDefault();
      const fd = new FormData(reqFormEl);
      const res = await fetch('/_forms/doc-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ topic: fd.get('topic'), email: fd.get('email') }),
      });
      if (reqStatusEl) reqStatusEl.textContent = res.ok ? 'Topic request recorded.' : 'Unable to submit request.';
      if (res.ok) reqFormEl.reset();
    });
  }

  loadArticles('');
})();
`;

const docRequestFormJson =
  JSON.stringify(
    {
      id: 'doc-request',
      title: 'Documentation Topic Request',
      fields: [
        { name: 'topic', type: 'text', required: true, maxLength: 200 },
        { name: 'email', type: 'email', required: true, maxLength: 180 },
      ],
      honeypot: '_website',
      rateLimitPerMinute: 12,
    },
    null,
    2
  ) + '\n';

const docsKbReadme = `# Documentation & Knowledge Base Site App (\`docs-kb-site\`)

Reusable **1-to-Many Site App (\`schema_version: "1.1"\`)** showcasing:
- **Opt-in Tier-1 HTML Caching (\`cache_html: true\`)** for static documentation pages paired with \`dynamic_paths: ["/api/*", "/docs/*"]\`.
- **Multi-Brand Version Pinning**: Install once and bind across \`docs.product-a.com\` and \`docs-beta.product-b.com\` with isolated per-domain SQLite knowledge bases.
- **Companion Ecosystem Plugins**: \`site-search-index\`, \`sitemap-seo-suite\`, \`seo-redirects\`, \`i18n-locale-router\`, \`privacy-analytics\`.
`;

export const docsKbSitePlugin: ExamplePluginDefinition = {
  id: 'docs-kb-site',
  slug: DOCS_KB_SITE_MANIFEST.slug,
  name: DOCS_KB_SITE_MANIFEST.name,
  version: DOCS_KB_SITE_MANIFEST.version,
  category: 'site-app',
  summary:
    'Multi-brand Docs Site App combining opt-in Tier-1 HTML caching (cache_html: true), live SQLite search & feedback votes, /docs/<slug> SSR, sitemap hook, and Core doc-request form.',
  highlights: [
    'Opt-in cache_html: true + /api/* dynamic exclusions',
    '1-to-many domain version pinning + per-domain SQLite',
    'Dynamic /docs/<slug> SSR + seo.sitemap_urls + MCP upsert',
  ],
  testScenario:
    'Install once, bind to docs.brand-a.com and docs.brand-b.com with different product_name overrides, enable sitemap-seo-suite + seo-redirects, and upsert an article via plugin_docs_kb_site_upsert_article.',
  manifest: DOCS_KB_SITE_MANIFEST,
  files: {
    'plugin.json': JSON.stringify(DOCS_KB_SITE_MANIFEST, null, 2) + '\n',
    'plugin.php': docsKbPhp,
    'site/index.html': docsIndexHtml,
    'site/docs/getting-started.html': docsGettingStartedHtml,
    'site/assets/styles.css': docsStylesCss,
    'site/assets/app.js': docsAppJs,
    'site/.papihost/forms/doc-request.json': docRequestFormJson,
    'README.md': docsKbReadme,
  },
};
