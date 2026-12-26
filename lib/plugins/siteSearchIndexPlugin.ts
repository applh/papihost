import type { PluginManifest } from '../pluginManifest';
import { createPluginDefinition } from './types';

export const siteSearchIndexManifest: PluginManifest = {
  schema_version: '1.0',
  slug: 'site-search-index',
  name: 'Site Search & Full-Text Index',
  version: '1.0.0',
  description:
    'SQLite-backed full-text search engine for 100p–1,000p+ docs, blogs, and directories with public /query API, auto-reindexing on publish, and Cmd+K search overlay.',
  author: 'PapiHost Core',
  license: 'MIT',
  min_php: '8.1',
  entry: 'plugin.php',
  capabilities: ['storage_sqlite', 'http_routes', 'front_site_inject', 'domain_zip_manifest', 'hooks', 'mcp_tools'],
  hooks: ['domain.published', 'front_site.html_filter'],
  routes: [
    { method: 'GET', path: '/query', public: true },
    { method: 'POST', path: '/reindex', public: false },
  ],
  mcp_tools: [
    {
      name: 'plugin_site_search_index_reindex',
      description: 'Index or upsert searchable pages for a managed domain into the plugin SQLite database.',
      read_only: false,
    },
    {
      name: 'plugin_site_search_index_query',
      description: 'Run a full-text search query against indexed pages for a domain.',
      read_only: true,
    },
    {
      name: 'plugin_site_search_index_stats',
      description: 'Return document counts and last reindex timestamp per domain.',
      read_only: true,
    },
  ],
  settings_schema: [
    {
      key: 'inject_search_widget',
      label: 'Inject Cmd+K Search Widget',
      type: 'boolean',
      description: 'Adds a lightweight keyboard-accessible search modal to hosted HTML pages.',
      default: true,
    },
    {
      key: 'max_results',
      label: 'Max Results Per Query',
      type: 'number',
      description: 'Maximum number of matches returned by /_plugins/site-search-index/query.',
      default: 12,
    },
    {
      key: 'placeholder',
      label: 'Search Input Placeholder',
      type: 'string',
      description: 'Placeholder text inside the injected search modal.',
      default: 'Search docs and pages...',
    },
  ],
  default_settings: {
    inject_search_widget: true,
    max_results: 12,
    placeholder: 'Search docs and pages...',
  },
};

const siteSearchIndexPhp = `<?php
declare(strict_types=1);

use PapiHost\\Plugins\\PluginContext;

return static function (PluginContext $ctx): void {
    $initDb = static function (PluginContext $c): \\PDO {
        $pdo = $c->getSqlite();
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS search_docs ('
            . 'id INTEGER PRIMARY KEY AUTOINCREMENT,'
            . 'host TEXT NOT NULL,'
            . 'path TEXT NOT NULL,'
            . 'title TEXT NOT NULL,'
            . 'description TEXT NOT NULL DEFAULT "",'
            . 'body TEXT NOT NULL DEFAULT "",'
            . 'tags TEXT NOT NULL DEFAULT "",'
            . 'updated_at TEXT NOT NULL,'
            . 'UNIQUE(host, path))'
        );
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_search_docs_host ON search_docs(host)');
        return $pdo;
    };

    $reindexHost = static function (PluginContext $c, string $host, array $customDocs = []) use ($initDb): array {
        $cleanHost = strtolower(trim($host));
        if ($cleanHost === '') {
            return ['ok' => false, 'error' => 'Host is required.'];
        }
        $pdo = $initDb($c);
        $now = gmdate('c');
        $indexed = 0;

        $stmt = $pdo->prepare(
            'INSERT INTO search_docs (host, path, title, description, body, tags, updated_at) '
            . 'VALUES (:host, :path, :title, :description, :body, :tags, :updated_at) '
            . 'ON CONFLICT(host, path) DO UPDATE SET '
            . 'title=excluded.title, description=excluded.description, body=excluded.body, tags=excluded.tags, updated_at=excluded.updated_at'
        );

        if ($customDocs !== []) {
            foreach ($customDocs as $doc) {
                if (!is_array($doc)) {
                    continue;
                }
                $path = '/' . ltrim(trim((string) ($doc['path'] ?? '/')), '/');
                $title = substr(trim((string) ($doc['title'] ?? $path)), 0, 180);
                $desc = substr(trim((string) ($doc['description'] ?? '')), 0, 400);
                $body = substr(trim((string) ($doc['body'] ?? '')), 0, 8000);
                $tags = substr(trim((string) ($doc['tags'] ?? '')), 0, 200);
                $stmt->execute([
                    ':host' => $cleanHost,
                    ':path' => $path,
                    ':title' => $title !== '' ? $title : $path,
                    ':description' => $desc,
                    ':body' => $body,
                    ':tags' => $tags,
                    ':updated_at' => $now,
                ]);
                $indexed++;
            }
        } else {
            $routes = $c->listDomainRoutes($cleanHost);
            foreach ($routes as $route) {
                $path = '/' . ltrim((string) $route, '/');
                $label = trim($path, '/');
                $title = $label === '' ? 'Home' : ucwords(str_replace(['-', '_', '/'], ' ', $label));
                $stmt->execute([
                    ':host' => $cleanHost,
                    ':path' => $path,
                    ':title' => substr($title, 0, 180),
                    ':description' => 'Page ' . $path . ' on ' . $cleanHost,
                    ':body' => $title . ' ' . $path,
                    ':tags' => 'route',
                    ':updated_at' => $now,
                ]);
                $indexed++;
            }
        }

        return ['ok' => true, 'host' => $cleanHost, 'indexed_count' => $indexed, 'updated_at' => $now];
    };

    $runQuery = static function (PluginContext $c, string $host, string $q, int $limit = 12) use ($initDb): array {
        $cleanHost = strtolower(trim($host));
        $term = trim($q);
        $limit = max(1, min(50, $limit));
        if ($term === '') {
            return ['ok' => true, 'host' => $cleanHost, 'query' => '', 'count' => 0, 'results' => []];
        }

        $pdo = $initDb($c);
        $like = '%' . str_replace(['%', '_'], ['\\%', '\\_'], $term) . '%';
        $sql = 'SELECT path, title, description, tags, updated_at, '
            . '(CASE WHEN lower(title) LIKE lower(:q1) ESCAPE "\\\\" THEN 10 ELSE 0 END + '
            . ' CASE WHEN lower(tags) LIKE lower(:q2) ESCAPE "\\\\" THEN 5 ELSE 0 END + '
            . ' CASE WHEN lower(description) LIKE lower(:q3) ESCAPE "\\\\" THEN 3 ELSE 0 END + '
            . ' CASE WHEN lower(body) LIKE lower(:q4) ESCAPE "\\\\" THEN 1 ELSE 0 END) AS score '
            . 'FROM search_docs WHERE (:host = "" OR host = :host2) '
            . 'AND (lower(title) LIKE lower(:q5) ESCAPE "\\\\" OR lower(description) LIKE lower(:q6) ESCAPE "\\\\" '
            . 'OR lower(body) LIKE lower(:q7) ESCAPE "\\\\" OR lower(tags) LIKE lower(:q8) ESCAPE "\\\\") '
            . 'ORDER BY score DESC, updated_at DESC LIMIT :lim';

        $stmt = $pdo->prepare($sql);
        for ($i = 1; $i <= 8; $i++) {
            $stmt->bindValue(':q' . $i, $like, \\PDO::PARAM_STR);
        }
        $stmt->bindValue(':host', $cleanHost, \\PDO::PARAM_STR);
        $stmt->bindValue(':host2', $cleanHost, \\PDO::PARAM_STR);
        $stmt->bindValue(':lim', $limit, \\PDO::PARAM_INT);
        $stmt->execute();
        $rows = $stmt->fetchAll();

        return [
            'ok' => true,
            'host' => $cleanHost !== '' ? $cleanHost : 'all',
            'query' => $term,
            'count' => count($rows),
            'results' => $rows,
        ];
    };

    $ctx->on('domain.published', static function (array $payload, PluginContext $c) use ($reindexHost): void {
        $host = strtolower(trim((string) ($payload['host'] ?? $payload['primary_host'] ?? '')));
        if ($host !== '') {
            $reindexHost($c, $host);
        }
    });

    $ctx->on('front_site.html_filter', static function (string $html, array $req, PluginContext $c): string {
        if (!(bool) $c->getSetting('inject_search_widget', true)) {
            return $html;
        }
        $placeholder = htmlspecialchars((string) $c->getSetting('placeholder', 'Search docs and pages...'), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $widget = '<div id="ph-search-modal" hidden style="position:fixed;inset:0;z-index:2147483100;background:rgba(15,23,42,.55);display:none;align-items:flex-start;justify-content:center;padding-top:12vh;font-family:system-ui,-apple-system,sans-serif">'
            . '<div style="width:min(560px,92vw);background:#fff;border-radius:14px;border:1px solid #cbd5e1;box-shadow:0 24px 60px rgba(15,23,42,.25);overflow:hidden">'
            . '<div style="padding:12px 14px;border-bottom:1px solid #e2e8f0;display:flex;gap:8px;align-items:center">'
            . '<input id="ph-search-input" type="search" placeholder="' . $placeholder . '" aria-label="Search site" style="flex:1;border:none;outline:none;font-size:14px;color:#0f172a" />'
            . '<button type="button" id="ph-search-close" style="border:1px solid #cbd5e1;background:#f8fafc;border-radius:6px;padding:3px 8px;font-size:11px;cursor:pointer;color:#475569">Esc</button>'
            . '</div><div id="ph-search-results" style="max-height:55vh;overflow:auto;padding:8px"></div></div></div>'
            . '<script data-papihost-plugin="site-search-index">(function(){'
            . 'var modal=document.getElementById("ph-search-modal"),input=document.getElementById("ph-search-input"),list=document.getElementById("ph-search-results"),closeBtn=document.getElementById("ph-search-close");'
            . 'if(!modal||!input||!list)return;'
            . 'function openM(){modal.hidden=false;modal.style.display="flex";input.focus();}'
            . 'function closeM(){modal.hidden=true;modal.style.display="none";}'
            . 'document.addEventListener("keydown",function(e){if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="k"){e.preventDefault();openM();}else if(e.key==="Escape"&&!modal.hidden){closeM();}});'
            . 'if(closeBtn)closeBtn.addEventListener("click",closeM);'
            . 'modal.addEventListener("click",function(e){if(e.target===modal)closeM();});'
            . 'var timer=null;input.addEventListener("input",function(){clearTimeout(timer);var q=input.value.trim();if(!q){list.textContent="";return;}'
            . 'timer=setTimeout(function(){fetch("/_plugins/site-search-index/query?q="+encodeURIComponent(q)).then(function(r){return r.json();}).then(function(d){'
            . 'list.textContent="";var rows=(d&&Array.isArray(d.results))?d.results:[];'
            . 'if(!rows.length){var p=document.createElement("p");p.textContent="No matching pages found.";p.style.cssText="padding:12px;font-size:13px;color:#64748b;margin:0";list.appendChild(p);return;}'
            . 'rows.forEach(function(item){var a=document.createElement("a");a.href=item.path||"/";a.style.cssText="display:block;padding:10px 12px;border-radius:8px;text-decoration:none;color:#0f172a";'
            . 'var t=document.createElement("div");t.textContent=item.title||item.path;t.style.cssText="font-weight:600;font-size:14px";'
            . 'var s=document.createElement("div");s.textContent=item.description||item.path;s.style.cssText="font-size:12px;color:#64748b;margin-top:2px";'
            . 'a.appendChild(t);a.appendChild(s);list.appendChild(a);});}).catch(function(){});},180);});})();</script>';

        if (stripos($html, '</body>') !== false) {
            return (string) preg_replace('/<\\/body>/i', $widget . '</body>', $html, 1);
        }
        return $html . $widget;
    });

    $ctx->route('GET', '/query', static function (array $req, PluginContext $c) use ($runQuery): array {
        $query = is_array($req['query'] ?? null) ? $req['query'] : [];
        $q = trim((string) ($query['q'] ?? ''));
        $host = trim((string) ($query['host'] ?? $req['host'] ?? $c->currentDomain() ?? ''));
        $limit = (int) ($query['limit'] ?? $c->getSetting('max_results', 12));
        return $runQuery($c, $host, $q, $limit);
    }, true);

    $ctx->route('POST', '/reindex', static function (array $req, PluginContext $c) use ($reindexHost): array {
        $raw = is_string($req['body'] ?? null) ? $req['body'] : '';
        $body = $raw !== '' ? json_decode($raw, true) : [];
        if (!is_array($body)) {
            $body = [];
        }
        $host = trim((string) ($body['host'] ?? $req['host'] ?? $c->currentDomain() ?? ''));
        $docs = is_array($body['documents'] ?? null) ? $body['documents'] : [];
        return $reindexHost($c, $host, $docs);
    }, false);

    $ctx->registerMcpTool(
        'plugin_site_search_index_reindex',
        'Index or upsert pages for a domain into the SQLite full-text search index.',
        [
            'type' => 'object',
            'properties' => [
                'host' => ['type' => 'string', 'description' => 'Managed domain hostname'],
                'documents' => ['type' => 'array', 'description' => 'Optional explicit documents [{path, title, description, body, tags}]'],
            ],
            'required' => ['host'],
        ],
        static function (array $args, PluginContext $c) use ($reindexHost): array {
            $docs = is_array($args['documents'] ?? null) ? $args['documents'] : [];
            return $reindexHost($c, (string) ($args['host'] ?? ''), $docs);
        },
        false
    );

    $ctx->registerMcpTool(
        'plugin_site_search_index_query',
        'Query the SQLite site search index for matching pages.',
        [
            'type' => 'object',
            'properties' => [
                'host' => ['type' => 'string', 'description' => 'Domain hostname filter'],
                'q' => ['type' => 'string', 'description' => 'Search query text'],
                'limit' => ['type' => 'integer', 'description' => 'Max results (1-50)'],
            ],
            'required' => ['q'],
        ],
        static function (array $args, PluginContext $c) use ($runQuery): array {
            return $runQuery($c, (string) ($args['host'] ?? ''), (string) ($args['q'] ?? ''), (int) ($args['limit'] ?? 12));
        },
        true
    );

    $ctx->registerMcpTool(
        'plugin_site_search_index_stats',
        'Return indexed document counts grouped by domain.',
        ['type' => 'object', 'properties' => new \\stdClass()],
        static function (array $args, PluginContext $c) use ($initDb): array {
            $pdo = $initDb($c);
            $rows = $pdo->query('SELECT host, COUNT(*) AS documents, MAX(updated_at) AS last_indexed FROM search_docs GROUP BY host ORDER BY host ASC')->fetchAll();
            return ['ok' => true, 'domains' => $rows];
        },
        true
    );
};
`;

export const siteSearchIndexPlugin = createPluginDefinition(
  'site-search-index',
  'search',
  'SQLite full-text search index for 100p–1,000p+ sites with public /query API, auto-reindex on publish, and Cmd+K search modal.',
  ['Sandboxed SQLite search table', 'Auto-reindexes on domain.published', 'Lightweight Cmd+K search overlay'],
  'Install and enable, run plugin_site_search_index_reindex for your domain, then query GET /_plugins/site-search-index/query?q=docs.',
  siteSearchIndexManifest,
  siteSearchIndexPhp,
  `# Site Search & Full-Text Index\n\nIndexes pages into an isolated per-plugin SQLite database and exposes fast ranked search at \`GET /_plugins/site-search-index/query?q=...\` plus a keyboard-accessible \`Cmd+K\` search modal.\n\n## Routes\n- \`GET /_plugins/site-search-index/query\` (public)\n- \`POST /_plugins/site-search-index/reindex\` (admin)\n\n## MCP Tools\n- \`plugin_site_search_index_reindex\` (write)\n- \`plugin_site_search_index_query\` (read-only)\n- \`plugin_site_search_index_stats\` (read-only)\n`
);
