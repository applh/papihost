import type { PluginManifest } from '../pluginManifest';
import { createPluginDefinition } from './types';

export const contentCollectionsCmsManifest: PluginManifest = {
  schema_version: '1.0',
  slug: 'content-collections-cms',
  name: 'Content Collections & Dynamic CMS',
  version: '1.0.0',
  description:
    'SQLite-backed headless & server-rendered CMS for blogs, docs, changelogs, and 1,000p+ programmatic directories with RSS feeds, sitemap hooks, and instant path cache invalidation.',
  author: 'PapiHost Core',
  license: 'MIT',
  min_php: '8.1',
  entry: 'plugin.php',
  capabilities: ['storage_sqlite', 'http_routes', 'hooks', 'cache_purge_path', 'mcp_tools'],
  hooks: ['front_site.before_render', 'seo.sitemap_urls'],
  routes: [
    { method: 'GET', path: '/items', public: true },
    { method: 'GET', path: '/feed.xml', public: true },
  ],
  mcp_tools: [
    {
      name: 'plugin_content_collections_cms_upsert',
      description: 'Create or update a published or draft collection entry and purge its cached route.',
      read_only: false,
    },
    {
      name: 'plugin_content_collections_cms_list',
      description: 'List collection entries filtered by host, collection, status, or category.',
      read_only: true,
    },
    {
      name: 'plugin_content_collections_cms_delete',
      description: 'Delete a collection entry by host, collection, and slug and invalidate its cache path.',
      read_only: false,
    },
  ],
  settings_schema: [
    {
      key: 'collections',
      label: 'Enabled Collections (JSON array)',
      type: 'json',
      description: 'URL prefixes served dynamically from SQLite (e.g. ["blog", "docs", "directory"]).',
      default: ['blog', 'docs', 'directory'],
    },
    {
      key: 'site_title',
      label: 'CMS Site Title',
      type: 'string',
      description: 'Displayed in rendered collection pages and RSS 2.0 feed.',
      default: 'Editorial & Directory Hub',
    },
    {
      key: 'items_per_page',
      label: 'Items Per Index Page',
      type: 'number',
      description: 'Pagination size for collection archive pages (5-100).',
      default: 20,
    },
  ],
  default_settings: {
    collections: ['blog', 'docs', 'directory'],
    site_title: 'Editorial & Directory Hub',
    items_per_page: 20,
  },
};

const contentCollectionsCmsPhp = `<?php
declare(strict_types=1);

use PapiHost\\Plugins\\PluginContext;

return static function (PluginContext $ctx): void {
    $initDb = static function (PluginContext $c): \\PDO {
        $pdo = $c->getSqlite();
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS cms_entries ('
            . 'id INTEGER PRIMARY KEY AUTOINCREMENT,'
            . 'host TEXT NOT NULL,'
            . 'collection TEXT NOT NULL,'
            . 'slug TEXT NOT NULL,'
            . 'title TEXT NOT NULL,'
            . 'summary TEXT NOT NULL DEFAULT "",'
            . 'body TEXT NOT NULL DEFAULT "",'
            . 'category TEXT NOT NULL DEFAULT "",'
            . 'author TEXT NOT NULL DEFAULT "",'
            . 'status TEXT NOT NULL DEFAULT "published",'
            . 'published_at TEXT NOT NULL,'
            . 'updated_at TEXT NOT NULL,'
            . 'UNIQUE(host, collection, slug))'
        );
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_cms_lookup ON cms_entries(host, collection, status, published_at)');
        return $pdo;
    };

    $sanitizeSlug = static function (string $raw): string {
        $clean = strtolower(trim($raw));
        $clean = (string) preg_replace('/[^a-z0-9-]+/', '-', $clean);
        return trim($clean, '-');
    };

    $allowedCollections = static function (PluginContext $c) use ($sanitizeSlug): array {
        $raw = $c->getSetting('collections', ['blog', 'docs', 'directory']);
        $list = [];
        if (is_array($raw)) {
            foreach ($raw as $item) {
                $col = $sanitizeSlug((string) $item);
                if ($col !== '' && !in_array($col, $list, true)) {
                    $list[] = $col;
                }
            }
        }
        return $list !== [] ? $list : ['blog'];
    };

    $renderMarkdownSafe = static function (string $text): string {
        $blocks = preg_split('/\\R{2,}/', trim($text)) ?: [];
        $out = '';
        foreach ($blocks as $block) {
            $trimmed = trim($block);
            if ($trimmed === '') {
                continue;
            }
            if (str_starts_with($trimmed, '## ')) {
                $out .= '<h2>' . htmlspecialchars(substr($trimmed, 3), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '</h2>';
            } elseif (str_starts_with($trimmed, '### ')) {
                $out .= '<h3>' . htmlspecialchars(substr($trimmed, 4), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '</h3>';
            } else {
                $out .= '<p>' . nl2br(htmlspecialchars($trimmed, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8')) . '</p>';
            }
        }
        return $out;
    };

    $renderLayout = static function (string $siteTitle, string $pageTitle, string $bodyHtml): string {
        $st = htmlspecialchars($siteTitle, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $pt = htmlspecialchars($pageTitle, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        return '<!doctype html><html lang="en"><head><meta charset="utf-8" />'
            . '<meta name="viewport" content="width=device-width,initial-scale=1" />'
            . '<title>' . $pt . ' — ' . $st . '</title>'
            . '<style>body{font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#0f172a;margin:0;line-height:1.6}'
            . 'header{background:#fff;border-bottom:1px solid #e2e8f0;padding:16px 24px}'
            . 'main{max-width:780px;margin:32px auto;padding:0 20px}'
            . 'article,.card{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:24px;margin-bottom:16px}'
            . 'a{color:#2563eb;text-decoration:none}a:hover{text-decoration:underline}</style></head>'
            . '<body><header><div style="max-width:780px;margin:0 auto;display:flex;justify-content:space-between;align-items:center">'
            . '<a href="/" style="font-weight:700;color:#0f172a">' . $st . '</a>'
            . '<a href="/_plugins/content-collections-cms/feed.xml" style="font-size:13px">RSS Feed</a></div></header>'
            . '<main>' . $bodyHtml . '</main></body></html>';
    };

    $ctx->on('front_site.before_render', static function (array $req, PluginContext $c) use ($initDb, $allowedCollections, $sanitizeSlug, $renderMarkdownSafe, $renderLayout): ?array {
        $path = trim((string) ($req['path'] ?? '/'), '/');
        if ($path === '') {
            return null;
        }
        $segments = explode('/', $path);
        $col = $sanitizeSlug($segments[0] ?? '');
        if ($col === '' || !in_array($col, $allowedCollections($c), true)) {
            return null;
        }

        $host = strtolower(trim((string) ($req['host'] ?? $c->currentDomain() ?? '')));
        $pdo = $initDb($c);
        $siteTitle = (string) $c->getSetting('site_title', 'Editorial & Directory Hub');

        // Collection index page: /<collection> or /<collection>/
        if (count($segments) === 1) {
            $query = is_array($req['query'] ?? null) ? $req['query'] : [];
            $page = max(1, (int) ($query['page'] ?? 1));
            $perPage = max(5, min(100, (int) $c->getSetting('items_per_page', 20)));
            $offset = ($page - 1) * $perPage;

            $stmt = $pdo->prepare(
                'SELECT slug, title, summary, category, author, published_at FROM cms_entries '
                . 'WHERE (host = :host OR host = "*") AND collection = :col AND status = "published" '
                . 'ORDER BY published_at DESC LIMIT :lim OFFSET :off'
            );
            $stmt->bindValue(':host', $host, \\PDO::PARAM_STR);
            $stmt->bindValue(':col', $col, \\PDO::PARAM_STR);
            $stmt->bindValue(':lim', $perPage, \\PDO::PARAM_INT);
            $stmt->bindValue(':off', $offset, \\PDO::PARAM_INT);
            $stmt->execute();
            $rows = $stmt->fetchAll();

            if ($rows === [] && $page === 1) {
                return null; // Let static ZIP page render if no dynamic entries exist
            }

            $body = '<h1 style="margin-top:0;text-transform:capitalize">' . htmlspecialchars($col, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '</h1>';
            foreach ($rows as $row) {
                $href = '/' . rawurlencode($col) . '/' . rawurlencode((string) $row['slug']) . '/';
                $body .= '<div class="card"><h2 style="margin:0 0 6px;font-size:20px"><a href="' . $href . '">'
                    . htmlspecialchars((string) $row['title'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '</a></h2>'
                    . '<p style="margin:0 0 8px;color:#475569;font-size:14px">' . htmlspecialchars((string) $row['summary'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '</p>'
                    . '<div style="font-size:12px;color:#64748b">' . htmlspecialchars(substr((string) $row['published_at'], 0, 10), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '</div></div>';
            }

            return [
                'status' => 200,
                'headers' => ['Content-Type' => 'text/html; charset=utf-8', 'Cache-Control' => 'public, max-age=300'],
                'body' => $renderLayout($siteTitle, ucfirst($col), $body),
            ];
        }

        // Collection entry detail page: /<collection>/<slug>
        if (count($segments) === 2) {
            $slug = $sanitizeSlug($segments[1]);
            $stmt = $pdo->prepare(
                'SELECT * FROM cms_entries WHERE (host = :host OR host = "*") AND collection = :col AND slug = :slug AND status = "published" LIMIT 1'
            );
            $stmt->execute([':host' => $host, ':col' => $col, ':slug' => $slug]);
            $entry = $stmt->fetch();
            if (!is_array($entry)) {
                return null;
            }

            $body = '<article><p style="font-size:12px;text-transform:uppercase;color:#2563eb;font-weight:700;margin:0 0 8px">'
                . htmlspecialchars((string) ($entry['category'] !== '' ? $entry['category'] : $col), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '</p>'
                . '<h1 style="margin:0 0 12px">' . htmlspecialchars((string) $entry['title'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '</h1>'
                . '<p style="font-size:13px;color:#64748b;margin:0 0 20px">Published ' . htmlspecialchars(substr((string) $entry['published_at'], 0, 10), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8')
                . ($entry['author'] !== '' ? ' · ' . htmlspecialchars((string) $entry['author'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') : '') . '</p>'
                . $renderMarkdownSafe((string) $entry['body'])
                . '<p style="margin-top:24px"><a href="/' . rawurlencode($col) . '/">← Back to ' . htmlspecialchars($col, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '</a></p></article>';

            return [
                'status' => 200,
                'headers' => ['Content-Type' => 'text/html; charset=utf-8', 'Cache-Control' => 'public, max-age=600'],
                'body' => $renderLayout($siteTitle, (string) $entry['title'], $body),
            ];
        }

        return null;
    });

    $ctx->on('seo.sitemap_urls', static function (array $urls, array $context, PluginContext $c) use ($initDb): array {
        $host = strtolower(trim((string) ($context['host'] ?? $c->currentDomain() ?? '')));
        if ($host === '') {
            return $urls;
        }
        $pdo = $initDb($c);
        $stmt = $pdo->prepare(
            'SELECT collection, slug, updated_at FROM cms_entries WHERE (host = :host OR host = "*") AND status = "published" ORDER BY published_at DESC LIMIT 5000'
        );
        $stmt->execute([':host' => $host]);
        foreach ($stmt->fetchAll() as $row) {
            $urls[] = [
                'loc' => 'https://' . $host . '/' . $row['collection'] . '/' . $row['slug'] . '/',
                'lastmod' => substr((string) $row['updated_at'], 0, 10),
                'changefreq' => 'weekly',
                'priority' => '0.7',
            ];
        }
        return $urls;
    });

    $ctx->route('GET', '/items', static function (array $req, PluginContext $c) use ($initDb, $sanitizeSlug): array {
        $query = is_array($req['query'] ?? null) ? $req['query'] : [];
        $host = strtolower(trim((string) ($query['host'] ?? $req['host'] ?? $c->currentDomain() ?? '')));
        $col = $sanitizeSlug((string) ($query['collection'] ?? ''));
        $limit = max(1, min(100, (int) ($query['limit'] ?? 25)));
        $pdo = $initDb($c);

        $sql = 'SELECT collection, slug, title, summary, category, author, published_at, updated_at FROM cms_entries '
            . 'WHERE (host = :host OR host = "*") AND status = "published"';
        $params = [':host' => $host];
        if ($col !== '') {
            $sql .= ' AND collection = :col';
            $params[':col'] = $col;
        }
        $sql .= ' ORDER BY published_at DESC LIMIT ' . $limit;
        $stmt = $pdo->prepare($sql);
        $stmt->execute($params);
        $items = $stmt->fetchAll();
        return ['ok' => true, 'host' => $host, 'count' => count($items), 'items' => $items];
    }, true);

    $ctx->route('GET', '/feed.xml', static function (array $req, PluginContext $c) use ($initDb): array {
        $host = strtolower(trim((string) ($req['host'] ?? $c->currentDomain() ?? 'example.com')));
        $siteTitle = htmlspecialchars((string) $c->getSetting('site_title', 'Editorial & Directory Hub'), ENT_XML1 | ENT_QUOTES, 'UTF-8');
        $pdo = $initDb($c);
        $stmt = $pdo->prepare(
            'SELECT collection, slug, title, summary, published_at FROM cms_entries '
            . 'WHERE (host = :host OR host = "*") AND status = "published" ORDER BY published_at DESC LIMIT 30'
        );
        $stmt->execute([':host' => $host]);
        $rows = $stmt->fetchAll();

        $xml = "<?xml version=\\"1.0\\" encoding=\\"UTF-8\\"?>\\n<rss version=\\"2.0\\"><channel>\\n"
            . "<title>{$siteTitle}</title>\\n<link>https://" . htmlspecialchars($host, ENT_XML1 | ENT_QUOTES, 'UTF-8') . "/</link>\\n"
            . "<description>Latest published content</description>\\n";
        foreach ($rows as $row) {
            $link = 'https://' . $host . '/' . $row['collection'] . '/' . $row['slug'] . '/';
            $xml .= "<item><title>" . htmlspecialchars((string) $row['title'], ENT_XML1 | ENT_QUOTES, 'UTF-8') . "</title>"
                . "<link>" . htmlspecialchars($link, ENT_XML1 | ENT_QUOTES, 'UTF-8') . "</link>"
                . "<description>" . htmlspecialchars((string) $row['summary'], ENT_XML1 | ENT_QUOTES, 'UTF-8') . "</description>"
                . "<pubDate>" . gmdate('r', strtotime((string) $row['published_at']) ?: time()) . "</pubDate></item>\\n";
        }
        $xml .= "</channel></rss>\\n";

        return [
            'status' => 200,
            'headers' => ['Content-Type' => 'application/rss+xml; charset=utf-8', 'Cache-Control' => 'public, max-age=600'],
            'body' => $xml,
        ];
    }, true);

    $ctx->registerMcpTool(
        'plugin_content_collections_cms_upsert',
        'Create or update a CMS collection item in SQLite and purge its public cache paths.',
        [
            'type' => 'object',
            'properties' => [
                'host' => ['type' => 'string', 'description' => 'Domain hostname (or "*" for all domains)'],
                'collection' => ['type' => 'string', 'description' => 'Collection name (e.g. blog, docs, directory)'],
                'slug' => ['type' => 'string', 'description' => 'URL slug for the entry'],
                'title' => ['type' => 'string', 'description' => 'Entry title'],
                'summary' => ['type' => 'string', 'description' => 'Short summary excerpt'],
                'body' => ['type' => 'string', 'description' => 'Entry body text (supports ## and ### headings)'],
                'category' => ['type' => 'string', 'description' => 'Optional category tag'],
                'author' => ['type' => 'string', 'description' => 'Optional author display name'],
                'status' => ['type' => 'string', 'enum' => ['draft', 'published']],
            ],
            'required' => ['host', 'collection', 'slug', 'title'],
        ],
        static function (array $args, PluginContext $c) use ($initDb, $sanitizeSlug): array {
            $host = strtolower(trim((string) ($args['host'] ?? '*')));
            $col = $sanitizeSlug((string) ($args['collection'] ?? 'blog'));
            $slug = $sanitizeSlug((string) ($args['slug'] ?? ''));
            if ($col === '' || $slug === '') {
                return ['ok' => false, 'error' => 'Valid collection and slug are required.'];
            }
            $status = ($args['status'] ?? 'published') === 'draft' ? 'draft' : 'published';
            $now = gmdate('c');
            $pdo = $initDb($c);
            $stmt = $pdo->prepare(
                'INSERT INTO cms_entries (host, collection, slug, title, summary, body, category, author, status, published_at, updated_at) '
                . 'VALUES (:host, :col, :slug, :title, :summary, :body, :cat, :author, :status, :pub, :upd) '
                . 'ON CONFLICT(host, collection, slug) DO UPDATE SET '
                . 'title=excluded.title, summary=excluded.summary, body=excluded.body, category=excluded.category, '
                . 'author=excluded.author, status=excluded.status, updated_at=excluded.updated_at'
            );
            $stmt->execute([
                ':host' => $host,
                ':col' => $col,
                ':slug' => $slug,
                ':title' => substr(trim((string) $args['title']), 0, 200),
                ':summary' => substr(trim((string) ($args['summary'] ?? '')), 0, 400),
                ':body' => substr((string) ($args['body'] ?? ''), 0, 50000),
                ':cat' => substr(trim((string) ($args['category'] ?? '')), 0, 80),
                ':author' => substr(trim((string) ($args['author'] ?? '')), 0, 80),
                ':status' => $status,
                ':pub' => $now,
                ':upd' => $now,
            ]);

            $purged = false;
            if ($host !== '*' && $host !== '') {
                try {
                    $c->purgePublicCachePath($host, '/' . $col . '/' . $slug . '/');
                    $c->purgePublicCachePath($host, '/' . $col . '/');
                    $purged = true;
                } catch (\\Throwable) {
                    $purged = false;
                }
            }

            return [
                'ok' => true,
                'host' => $host,
                'url_path' => '/' . $col . '/' . $slug . '/',
                'status' => $status,
                'cache_purged' => $purged,
            ];
        },
        false
    );

    $ctx->registerMcpTool(
        'plugin_content_collections_cms_list',
        'List CMS collection items stored in SQLite.',
        [
            'type' => 'object',
            'properties' => [
                'host' => ['type' => 'string'],
                'collection' => ['type' => 'string'],
                'status' => ['type' => 'string'],
                'limit' => ['type' => 'integer'],
            ],
        ],
        static function (array $args, PluginContext $c) use ($initDb, $sanitizeSlug): array {
            $pdo = $initDb($c);
            $where = [];
            $params = [];
            if (!empty($args['host'])) {
                $where[] = 'host = :host';
                $params[':host'] = strtolower(trim((string) $args['host']));
            }
            if (!empty($args['collection'])) {
                $where[] = 'collection = :col';
                $params[':col'] = $sanitizeSlug((string) $args['collection']);
            }
            if (!empty($args['status'])) {
                $where[] = 'status = :status';
                $params[':status'] = (string) $args['status'];
            }
            $limit = max(1, min(100, (int) ($args['limit'] ?? 50)));
            $sql = 'SELECT host, collection, slug, title, category, status, published_at, updated_at FROM cms_entries';
            if ($where !== []) {
                $sql .= ' WHERE ' . implode(' AND ', $where);
            }
            $sql .= ' ORDER BY updated_at DESC LIMIT ' . $limit;
            $stmt = $pdo->prepare($sql);
            $stmt->execute($params);
            $rows = $stmt->fetchAll();
            return ['ok' => true, 'count' => count($rows), 'items' => $rows];
        },
        true
    );

    $ctx->registerMcpTool(
        'plugin_content_collections_cms_delete',
        'Delete a CMS collection entry and purge its cached route.',
        [
            'type' => 'object',
            'properties' => [
                'host' => ['type' => 'string'],
                'collection' => ['type' => 'string'],
                'slug' => ['type' => 'string'],
            ],
            'required' => ['host', 'collection', 'slug'],
        ],
        static function (array $args, PluginContext $c) use ($initDb, $sanitizeSlug): array {
            $host = strtolower(trim((string) ($args['host'] ?? '')));
            $col = $sanitizeSlug((string) ($args['collection'] ?? ''));
            $slug = $sanitizeSlug((string) ($args['slug'] ?? ''));
            $pdo = $initDb($c);
            $stmt = $pdo->prepare('DELETE FROM cms_entries WHERE host = :host AND collection = :col AND slug = :slug');
            $stmt->execute([':host' => $host, ':col' => $col, ':slug' => $slug]);
            $deleted = $stmt->rowCount();
            if ($deleted > 0 && $host !== '*' && $host !== '') {
                try {
                    $c->purgePublicCachePrefix($host, '/' . $col . '/');
                } catch (\\Throwable) {
                    // Best-effort cache invalidation
                }
            }
            return ['ok' => true, 'deleted' => $deleted];
        },
        false
    );
};
`;

export const contentCollectionsCmsPlugin = createPluginDefinition(
  'content-collections-cms',
  'cms',
  'SQLite-backed headless & server-rendered CMS for 100p–1,000p+ blogs, docs, and programmatic directories with RSS feeds and instant cache purge.',
  ['SQLite collections (blog, docs, directory)', 'Dynamic SSR + JSON API + RSS 2.0 feed', 'Auto sitemap + granular cache purge'],
  'Install and enable, publish an entry with plugin_content_collections_cms_upsert, visit /blog/<slug>/ and /_plugins/content-collections-cms/feed.xml.',
  contentCollectionsCmsManifest,
  contentCollectionsCmsPhp,
  `# Content Collections & Dynamic CMS\n\nStores structured content entries in isolated SQLite storage, renders collection index & detail routes via \`front_site.before_render\`, publishes an RSS 2.0 feed, adds entries to \`sitemap.xml\`, and purges changed routes via \`cache_purge_path\`.\n\n## Routes\n- \`GET /_plugins/content-collections-cms/items\` (public)\n- \`GET /_plugins/content-collections-cms/feed.xml\` (public)\n\n## MCP Tools\n- \`plugin_content_collections_cms_upsert\` (write)\n- \`plugin_content_collections_cms_list\` (read-only)\n- \`plugin_content_collections_cms_delete\` (write)\n`
);
