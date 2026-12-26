import type { PluginManifest } from '../pluginManifest';
import { createPluginDefinition } from './types';

export const communityCommentsManifest: PluginManifest = {
  schema_version: '1.0',
  slug: 'community-comments-feedback',
  name: 'Community Comments & Feedback',
  version: '1.0.0',
  description:
    'SQLite-backed moderated comments, feedback threads, and helpfulness upvotes with honeypot anti-spam, XSS-safe widget.js, and MCP moderation queue.',
  author: 'PapiHost Core',
  license: 'MIT',
  min_php: '8.1',
  entry: 'plugin.php',
  capabilities: ['storage_sqlite', 'http_routes', 'front_site_inject', 'hooks', 'mcp_tools'],
  hooks: ['front_site.html_filter'],
  routes: [
    { method: 'GET', path: '/list', public: true },
    { method: 'POST', path: '/submit', public: true },
    { method: 'POST', path: '/vote', public: true },
    { method: 'GET', path: '/widget.js', public: true },
  ],
  mcp_tools: [
    {
      name: 'plugin_community_comments_feedback_queue',
      description: 'Inspect pending, approved, or rejected community comments awaiting moderation.',
      read_only: true,
    },
    {
      name: 'plugin_community_comments_feedback_moderate',
      description: 'Approve, reject, or delete a community comment by ID.',
      read_only: false,
    },
  ],
  settings_schema: [
    {
      key: 'require_moderation',
      label: 'Require Moderation Before Display',
      type: 'boolean',
      description: 'Hold new comments in pending status until approved via MCP.',
      default: true,
    },
    {
      key: 'auto_inject_script',
      label: 'Auto-Inject Widget Script on Pages with Container',
      type: 'boolean',
      description: 'Load widget.js whenever a page includes <div data-papihost-comments>.',
      default: true,
    },
    {
      key: 'max_comment_length',
      label: 'Max Comment Length (chars)',
      type: 'number',
      description: 'Maximum accepted plain-text comment length (100-4000).',
      default: 1500,
    },
  ],
  default_settings: {
    require_moderation: true,
    auto_inject_script: true,
    max_comment_length: 1500,
  },
};

const communityCommentsPhp = `<?php
declare(strict_types=1);

use PapiHost\\Plugins\\PluginContext;

return static function (PluginContext $ctx): void {
    $initDb = static function (PluginContext $c): \\PDO {
        $pdo = $c->getSqlite();
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS community_comments ('
            . 'id INTEGER PRIMARY KEY AUTOINCREMENT,'
            . 'host TEXT NOT NULL,'
            . 'page_path TEXT NOT NULL,'
            . 'author_name TEXT NOT NULL,'
            . 'body TEXT NOT NULL,'
            . 'status TEXT NOT NULL DEFAULT "pending",'
            . 'upvotes INTEGER NOT NULL DEFAULT 0,'
            . 'ip_hash TEXT NOT NULL DEFAULT "",'
            . 'created_at TEXT NOT NULL)'
        );
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_comments_page ON community_comments(host, page_path, status, created_at)');
        return $pdo;
    };

    $ctx->on('front_site.html_filter', static function (string $html, array $req, PluginContext $c): string {
        if (!(bool) $c->getSetting('auto_inject_script', true)) {
            return $html;
        }
        if (!str_contains($html, 'data-papihost-comments')) {
            return $html;
        }
        $tag = '<script defer src="/_plugins/community-comments-feedback/widget.js"></script>';
        if (stripos($html, '</body>') !== false) {
            return (string) preg_replace('/<\\/body>/i', $tag . '</body>', $html, 1);
        }
        return $html . $tag;
    });

    $ctx->route('GET', '/list', static function (array $req, PluginContext $c) use ($initDb): array {
        $query = is_array($req['query'] ?? null) ? $req['query'] : [];
        $host = strtolower(trim((string) ($query['host'] ?? $req['host'] ?? $c->currentDomain() ?? 'default')));
        $path = '/' . ltrim(trim((string) ($query['path'] ?? '/')), '/');
        $pdo = $initDb($c);
        $stmt = $pdo->prepare(
            'SELECT id, author_name, body, upvotes, created_at FROM community_comments '
            . 'WHERE host = :h AND page_path = :p AND status = "approved" ORDER BY id DESC LIMIT 100'
        );
        $stmt->execute([':h' => $host, ':p' => $path]);
        $rows = $stmt->fetchAll();
        return ['ok' => true, 'path' => $path, 'count' => count($rows), 'comments' => $rows];
    }, true);

    $ctx->route('POST', '/submit', static function (array $req, PluginContext $c) use ($initDb): array {
        $payload = json_decode((string) ($req['body'] ?? ''), true);
        if (!is_array($payload)) {
            return ['status' => 400, 'body' => ['ok' => false, 'error' => 'Invalid JSON payload.']];
        }
        if (trim((string) ($payload['_hp'] ?? '')) !== '') {
            return ['status' => 422, 'body' => ['ok' => false, 'error' => 'Spam check rejected submission.']];
        }

        $host = strtolower(trim((string) ($req['host'] ?? $c->currentDomain() ?? 'default')));
        $path = '/' . ltrim(trim((string) ($payload['path'] ?? '/')), '/');
        $author = substr(trim((string) ($payload['author_name'] ?? '')), 0, 60);
        $maxLen = max(100, min(4000, (int) $c->getSetting('max_comment_length', 1500)));
        $body = substr(trim((string) ($payload['body'] ?? '')), 0, $maxLen);

        if (strlen($author) < 2 || strlen($body) < 3) {
            return ['status' => 422, 'body' => ['ok' => false, 'error' => 'Author name (min 2 chars) and comment body (min 3 chars) are required.']];
        }

        $ip = (string) ($req['remote_addr'] ?? '0.0.0.0');
        $ipHash = substr(hash('sha256', gmdate('Y-m-d') . '|' . $host . '|' . $ip), 0, 16);

        $pdo = $initDb($c);
        // Basic rate limit: max 5 comments per IP hash per day
        $rateStmt = $pdo->prepare('SELECT COUNT(*) AS cnt FROM community_comments WHERE ip_hash = :ih AND created_at >= :since');
        $rateStmt->execute([':ih' => $ipHash, ':since' => gmdate('Y-m-d') . 'T00:00:00Z']);
        $cnt = (int) (($rateStmt->fetch()['cnt'] ?? 0));
        if ($cnt >= 5) {
            return ['status' => 429, 'body' => ['ok' => false, 'error' => 'Comment rate limit reached. Please try again later.']];
        }

        $status = (bool) $c->getSetting('require_moderation', true) ? 'pending' : 'approved';
        $stmt = $pdo->prepare(
            'INSERT INTO community_comments (host, page_path, author_name, body, status, upvotes, ip_hash, created_at) '
            . 'VALUES (:h, :p, :a, :b, :s, 0, :ih, :ts)'
        );
        $stmt->execute([
            ':h' => $host,
            ':p' => substr($path, 0, 180),
            ':a' => $author,
            ':b' => $body,
            ':s' => $status,
            ':ih' => $ipHash,
            ':ts' => gmdate('c'),
        ]);

        return [
            'status' => 201,
            'body' => [
                'ok' => true,
                'id' => (int) $pdo->lastInsertId(),
                'status' => $status,
                'message' => $status === 'pending' ? 'Comment received and queued for moderation.' : 'Comment published.',
            ],
        ];
    }, true);

    $ctx->route('POST', '/vote', static function (array $req, PluginContext $c) use ($initDb): array {
        $payload = json_decode((string) ($req['body'] ?? ''), true);
        $id = is_array($payload) ? (int) ($payload['id'] ?? 0) : 0;
        if ($id <= 0) {
            return ['status' => 400, 'body' => ['ok' => false, 'error' => 'Valid comment id is required.']];
        }
        $pdo = $initDb($c);
        $stmt = $pdo->prepare('UPDATE community_comments SET upvotes = upvotes + 1 WHERE id = :id AND status = "approved"');
        $stmt->execute([':id' => $id]);
        if ($stmt->rowCount() === 0) {
            return ['status' => 404, 'body' => ['ok' => false, 'error' => 'Comment not found.']];
        }
        return ['status' => 200, 'body' => ['ok' => true, 'id' => $id]];
    }, true);

    $ctx->route('GET', '/widget.js', static function (): array {
        $js = '(function(){'
            . 'var root=document.querySelector("[data-papihost-comments]");if(!root)return;'
            . 'var path=root.getAttribute("data-path")||location.pathname||"/";'
            . 'root.textContent="";'
            . 'var list=document.createElement("div");var form=document.createElement("form");'
            . 'var nameIn=document.createElement("input");nameIn.placeholder="Your name";nameIn.required=true;nameIn.style.cssText="display:block;width:100%;margin-bottom:8px;padding:8px;border:1px solid #cbd5e1;border-radius:8px";'
            . 'var bodyIn=document.createElement("textarea");bodyIn.placeholder="Share feedback or ask a question...";bodyIn.required=true;bodyIn.rows=3;bodyIn.style.cssText="display:block;width:100%;margin-bottom:8px;padding:8px;border:1px solid #cbd5e1;border-radius:8px";'
            . 'var btn=document.createElement("button");btn.type="submit";btn.textContent="Post Comment";btn.style.cssText="padding:8px 14px;background:#2563eb;color:#fff;border:none;border-radius:8px;cursor:pointer;font-weight:600";'
            . 'var status=document.createElement("p");status.style.cssText="font-size:13px;color:#475569";'
            . 'form.appendChild(nameIn);form.appendChild(bodyIn);form.appendChild(btn);form.appendChild(status);'
            . 'root.appendChild(form);root.appendChild(list);'
            . 'function load(){fetch("/_plugins/community-comments-feedback/list?path="+encodeURIComponent(path)).then(function(r){return r.json();}).then(function(d){'
            . 'list.textContent="";(d.comments||[]).forEach(function(item){var card=document.createElement("div");card.style.cssText="border:1px solid #e2e8f0;border-radius:10px;padding:12px;margin-top:10px;background:#fff";'
            . 'var h=document.createElement("div");h.textContent=item.author_name+" · "+(item.created_at||"").slice(0,10);h.style.cssText="font-weight:600;font-size:13px;margin-bottom:4px";'
            . 'var p=document.createElement("p");p.textContent=item.body;p.style.cssText="margin:0;font-size:14px;white-space:pre-wrap";'
            . 'card.appendChild(h);card.appendChild(p);list.appendChild(card);});}).catch(function(){});}'
            . 'form.addEventListener("submit",function(e){e.preventDefault();status.textContent="Submitting...";'
            . 'fetch("/_plugins/community-comments-feedback/submit",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({path:path,author_name:nameIn.value,body:bodyIn.value})})'
            . '.then(function(r){return r.json();}).then(function(d){status.textContent=d.message||d.error||"Done.";if(d.ok){bodyIn.value="";load();}});});load();})();';
        return [
            'status' => 200,
            'headers' => [
                'Content-Type' => 'application/javascript; charset=utf-8',
                'Cache-Control' => 'public, max-age=600',
            ],
            'body' => $js,
        ];
    }, true);

    $ctx->registerMcpTool(
        'plugin_community_comments_feedback_queue',
        'Inspect community comments filtered by moderation status (pending, approved, rejected).',
        [
            'type' => 'object',
            'properties' => [
                'status' => ['type' => 'string', 'enum' => ['pending', 'approved', 'rejected']],
                'limit' => ['type' => 'integer'],
            ],
        ],
        static function (array $args, PluginContext $c) use ($initDb): array {
            $status = in_array((string) ($args['status'] ?? 'pending'), ['pending', 'approved', 'rejected'], true)
                ? (string) ($args['status'] ?? 'pending')
                : 'pending';
            $limit = max(1, min(100, (int) ($args['limit'] ?? 50)));
            $pdo = $initDb($c);
            $stmt = $pdo->prepare('SELECT id, host, page_path, author_name, body, status, upvotes, created_at FROM community_comments WHERE status = :s ORDER BY id DESC LIMIT ' . $limit);
            $stmt->execute([':s' => $status]);
            $rows = $stmt->fetchAll();
            return ['ok' => true, 'status' => $status, 'count' => count($rows), 'comments' => $rows];
        },
        true
    );

    $ctx->registerMcpTool(
        'plugin_community_comments_feedback_moderate',
        'Approve, reject, or delete a community comment by numeric ID.',
        [
            'type' => 'object',
            'properties' => [
                'id' => ['type' => 'integer'],
                'action' => ['type' => 'string', 'enum' => ['approve', 'reject', 'delete']],
            ],
            'required' => ['id', 'action'],
        ],
        static function (array $args, PluginContext $c) use ($initDb): array {
            $id = (int) ($args['id'] ?? 0);
            $action = (string) ($args['action'] ?? '');
            if ($id <= 0 || !in_array($action, ['approve', 'reject', 'delete'], true)) {
                return ['ok' => false, 'error' => 'Valid id and action (approve|reject|delete) are required.'];
            }
            $pdo = $initDb($c);
            if ($action === 'delete') {
                $stmt = $pdo->prepare('DELETE FROM community_comments WHERE id = :id');
                $stmt->execute([':id' => $id]);
                return ['ok' => true, 'id' => $id, 'action' => 'deleted', 'affected' => $stmt->rowCount()];
            }
            $nextStatus = $action === 'approve' ? 'approved' : 'rejected';
            $stmt = $pdo->prepare('UPDATE community_comments SET status = :s WHERE id = :id');
            $stmt->execute([':s' => $nextStatus, ':id' => $id]);
            return ['ok' => true, 'id' => $id, 'status' => $nextStatus, 'affected' => $stmt->rowCount()];
        },
        false
    );
};
`;

export const communityCommentsPlugin = createPluginDefinition(
  'community-comments-feedback',
  'community',
  'Moderated SQLite comments, feedback threads, and upvotes with XSS-safe DOM widget, honeypot anti-spam, and MCP moderation queue.',
  ['XSS-safe textContent widget.js', 'SQLite moderation queue & upvotes', 'MCP queue & approve/reject tools'],
  'Install and enable, add <div data-papihost-comments></div> to a page, submit a comment, and moderate it with plugin_community_comments_feedback_moderate.',
  communityCommentsManifest,
  communityCommentsPhp,
  `# Community Comments & Feedback\n\nAdds moderated comments and helpfulness voting to docs, blogs, and directory pages using isolated SQLite storage and an XSS-safe \`widget.js\` embed.\n\n## Routes\n- \`GET /_plugins/community-comments-feedback/list\` (public)\n- \`POST /_plugins/community-comments-feedback/submit\` (public)\n- \`POST /_plugins/community-comments-feedback/vote\` (public)\n- \`GET /_plugins/community-comments-feedback/widget.js\` (public)\n\n## MCP Tools\n- \`plugin_community_comments_feedback_queue\` (read-only)\n- \`plugin_community_comments_feedback_moderate\` (write)\n`
);
