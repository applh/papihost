import type { PluginManifest } from '../pluginManifest';
import { createPluginDefinition } from './types';

export const formsAttachmentsCaptchaManifest: PluginManifest = {
  schema_version: '1.0',
  slug: 'forms-attachments-captcha',
  name: 'Forms Attachments & CAPTCHA Guard',
  version: '1.0.0',
  description:
    'Adds Cloudflare Turnstile / hCaptcha verification to Domain Forms via form.before_submit veto hook plus MIME-verified quarantined attachment storage in SQLite.',
  author: 'PapiHost Core',
  license: 'MIT',
  min_php: '8.1',
  entry: 'plugin.php',
  capabilities: ['hooks', 'http_outbound', 'http_routes', 'storage_sqlite', 'secret_ref', 'mcp_tools'],
  hooks: ['form.before_submit', 'front_site.html_filter'],
  routes: [
    { method: 'POST', path: '/upload', public: true },
    { method: 'GET', path: '/download', public: false },
  ],
  mcp_tools: [
    {
      name: 'plugin_forms_attachments_captcha_settings',
      description: 'Inspect active CAPTCHA provider, secret alias status, and allowed attachment MIME types.',
      read_only: true,
    },
    {
      name: 'plugin_forms_attachments_captcha_list_files',
      description: 'List quarantined form attachment records stored in the plugin SQLite database.',
      read_only: true,
    },
  ],
  settings_schema: [
    {
      key: 'captcha_provider',
      label: 'CAPTCHA Provider',
      type: 'select',
      description: 'Server-side challenge verification provider enforced in form.before_submit.',
      options: ['none', 'turnstile', 'hcaptcha'],
      default: 'turnstile',
    },
    {
      key: 'site_key',
      label: 'Public CAPTCHA Site Key',
      type: 'string',
      description: 'Public client widget site key (secret key stays in config.php plugin_secrets).',
      default: '',
    },
    {
      key: 'secret_alias',
      label: 'CAPTCHA Secret Alias',
      type: 'string',
      description: 'Key name inside config.php plugins.plugin_secrets (e.g. turnstile_secret).',
      default: 'turnstile_secret',
    },
    {
      key: 'max_attachment_kb',
      label: 'Max Attachment Size (KB)',
      type: 'number',
      description: 'Maximum accepted attachment size per upload (64-4096 KB).',
      default: 1024,
    },
    {
      key: 'allowed_mimes',
      label: 'Allowed Attachment MIME Types (JSON array)',
      type: 'json',
      description: 'Strict allowlist verified against binary magic bytes.',
      default: ['application/pdf', 'image/png', 'image/jpeg', 'text/plain'],
    },
  ],
  default_settings: {
    captcha_provider: 'turnstile',
    site_key: '',
    secret_alias: 'turnstile_secret',
    max_attachment_kb: 1024,
    allowed_mimes: ['application/pdf', 'image/png', 'image/jpeg', 'text/plain'],
  },
};

const formsAttachmentsCaptchaPhp = `<?php
declare(strict_types=1);

use PapiHost\\Plugins\\PluginContext;

return static function (PluginContext $ctx): void {
    $initDb = static function (PluginContext $c): \\PDO {
        $pdo = $c->getSqlite();
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS form_attachments ('
            . 'id TEXT PRIMARY KEY,'
            . 'host TEXT NOT NULL,'
            . 'filename TEXT NOT NULL,'
            . 'mime_type TEXT NOT NULL,'
            . 'size_bytes INTEGER NOT NULL,'
            . 'sha256 TEXT NOT NULL,'
            . 'content BLOB NOT NULL,'
            . 'created_at TEXT NOT NULL)'
        );
        return $pdo;
    };

    $detectMimeFromMagic = static function (string $bytes): string {
        if (str_starts_with($bytes, "%PDF-")) {
            return 'application/pdf';
        }
        if (str_starts_with($bytes, "\\x89PNG\\r\\n\\x1a\\n")) {
            return 'image/png';
        }
        if (str_starts_with($bytes, "\\xFF\\xD8\\xFF")) {
            return 'image/jpeg';
        }
        if (preg_match('/^[\\x09\\x0A\\x0D\\x20-\\x7E\\x80-\\xFF]*$/', $bytes) === 1 && !str_contains($bytes, "\\x00")) {
            return 'text/plain';
        }
        return 'application/octet-stream';
    };

    $ctx->on('form.before_submit', static function (array $payload, array $reqCtx, PluginContext $c): array {
        $provider = strtolower(trim((string) $c->getSetting('captcha_provider', 'turnstile')));
        if ($provider === '' || $provider === 'none') {
            return ['reject' => false, 'payload' => $payload];
        }

        $alias = trim((string) $c->getSetting('secret_alias', $provider . '_secret'));
        $secret = $c->getSecret($alias);
        if ($secret === null) {
            return [
                'reject' => true,
                'status' => 503,
                'message' => 'CAPTCHA verification secret alias is not configured on the server.',
            ];
        }

        $token = trim((string) (
            $payload['cf-turnstile-response']
            ?? $payload['h-captcha-response']
            ?? $payload['_captcha_token']
            ?? ''
        ));
        if ($token === '' || strlen($token) > 4096) {
            return [
                'reject' => true,
                'status' => 422,
                'message' => 'Please complete the human verification challenge before submitting.',
            ];
        }

        $verifyUrl = $provider === 'hcaptcha'
            ? 'https://api.hcaptcha.com/siteverify'
            : 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

        $verifyBody = [
            'secret' => $secret,
            'response' => $token,
        ];
        $remoteIp = trim((string) ($reqCtx['meta']['remote_addr'] ?? ''));
        if ($remoteIp !== '' && $remoteIp !== '0.0.0.0') {
            $verifyBody['remoteip'] = $remoteIp;
        }

        $resp = $c->httpRequest('POST', $verifyUrl, [
            'headers' => ['Content-Type' => 'application/x-www-form-urlencoded'],
            'body' => http_build_query($verifyBody),
            'timeout' => 8,
        ]);

        $decoded = json_decode($resp['body'], true);
        if ($resp['status'] !== 200 || !is_array($decoded) || empty($decoded['success'])) {
            return [
                'reject' => true,
                'status' => 422,
                'message' => 'CAPTCHA verification failed. Please retry the challenge.',
            ];
        }

        return ['reject' => false, 'payload' => $payload];
    });

    $ctx->on('front_site.html_filter', static function (string $html, array $req, PluginContext $c): string {
        if (!str_contains($html, '<papihost-form')) {
            return $html;
        }
        $provider = strtolower(trim((string) $c->getSetting('captcha_provider', 'turnstile')));
        $siteKey = trim((string) $c->getSetting('site_key', ''));
        if ($provider === 'none' || $siteKey === '') {
            return $html;
        }
        $scriptUrl = $provider === 'hcaptcha'
            ? 'https://js.hcaptcha.com/1/api.js'
            : 'https://challenges.cloudflare.com/turnstile/v0/api.js';
        $tag = '<script src="' . $scriptUrl . '" async defer></script>';
        if (stripos($html, '</head>') !== false) {
            return (string) preg_replace('/<\\/head>/i', $tag . '</head>', $html, 1);
        }
        return $tag . $html;
    });

    $ctx->route('POST', '/upload', static function (array $req, PluginContext $c) use ($initDb, $detectMimeFromMagic): array {
        $payload = json_decode((string) ($req['body'] ?? ''), true);
        if (!is_array($payload)) {
            return ['status' => 400, 'body' => ['ok' => false, 'error' => 'Send JSON with { filename, content_base64 }.']];
        }
        $rawName = basename(trim((string) ($payload['filename'] ?? 'attachment.bin')));
        $safeName = preg_replace('/[^A-Za-z0-9._-]/', '_', $rawName) ?: 'attachment.bin';
        $b64 = (string) ($payload['content_base64'] ?? '');
        $bytes = base64_decode($b64, true);
        if (!is_string($bytes) || $bytes === '') {
            return ['status' => 422, 'body' => ['ok' => false, 'error' => 'Invalid or empty base64 attachment payload.']];
        }

        $maxBytes = max(65536, min(4194304, (int) $c->getSetting('max_attachment_kb', 1024) * 1024));
        if (strlen($bytes) > $maxBytes) {
            return ['status' => 413, 'body' => ['ok' => false, 'error' => 'Attachment exceeds maximum allowed size.']];
        }

        $detectedMime = $detectMimeFromMagic($bytes);
        $allowedMimes = $c->getSetting('allowed_mimes', ['application/pdf', 'image/png', 'image/jpeg', 'text/plain']);
        if (!is_array($allowedMimes) || !in_array($detectedMime, $allowedMimes, true)) {
            return ['status' => 415, 'body' => ['ok' => false, 'error' => 'Detected file type (' . $detectedMime . ') is not permitted.']];
        }

        $id = 'att_' . bin2hex(random_bytes(10));
        $sha = hash('sha256', $bytes);
        $host = strtolower(trim((string) ($req['host'] ?? $c->currentDomain() ?? 'default')));
        $pdo = $initDb($c);
        $stmt = $pdo->prepare(
            'INSERT INTO form_attachments (id, host, filename, mime_type, size_bytes, sha256, content, created_at) '
            . 'VALUES (:id, :h, :fn, :mt, :sz, :sha, :blob, :ts)'
        );
        $stmt->bindValue(':id', $id, \\PDO::PARAM_STR);
        $stmt->bindValue(':h', $host, \\PDO::PARAM_STR);
        $stmt->bindValue(':fn', substr($safeName, 0, 120), \\PDO::PARAM_STR);
        $stmt->bindValue(':mt', $detectedMime, \\PDO::PARAM_STR);
        $stmt->bindValue(':sz', strlen($bytes), \\PDO::PARAM_INT);
        $stmt->bindValue(':sha', $sha, \\PDO::PARAM_STR);
        $stmt->bindValue(':blob', $bytes, \\PDO::PARAM_LOB);
        $stmt->bindValue(':ts', gmdate('c'), \\PDO::PARAM_STR);
        $stmt->execute();

        return [
            'status' => 201,
            'body' => [
                'ok' => true,
                'attachment_id' => $id,
                'filename' => $safeName,
                'mime_type' => $detectedMime,
                'size_bytes' => strlen($bytes),
                'sha256' => $sha,
            ],
        ];
    }, true);

    $ctx->route('GET', '/download', static function (array $req, PluginContext $c) use ($initDb): array {
        $query = is_array($req['query'] ?? null) ? $req['query'] : [];
        $id = trim((string) ($query['id'] ?? ''));
        if (!preg_match('/^att_[a-f0-9]{20}$/', $id)) {
            return ['status' => 400, 'body' => ['ok' => false, 'error' => 'Invalid attachment id.']];
        }
        $pdo = $initDb($c);
        $stmt = $pdo->prepare('SELECT filename, mime_type, content FROM form_attachments WHERE id = :id LIMIT 1');
        $stmt->execute([':id' => $id]);
        $row = $stmt->fetch();
        if (!is_array($row)) {
            return ['status' => 404, 'body' => ['ok' => false, 'error' => 'Attachment not found.']];
        }
        $safeName = preg_replace('/[^A-Za-z0-9._-]/', '_', (string) $row['filename']) ?: 'attachment.bin';
        return [
            'status' => 200,
            'headers' => [
                'Content-Type' => (string) $row['mime_type'],
                'Content-Disposition' => 'attachment; filename="' . $safeName . '"',
                'X-Content-Type-Options' => 'nosniff',
                'Cache-Control' => 'private, no-store',
            ],
            'body' => (string) $row['content'],
        ];
    }, false);

    $ctx->registerMcpTool(
        'plugin_forms_attachments_captcha_settings',
        'Inspect CAPTCHA provider, secret alias availability, and attachment MIME/size policy.',
        ['type' => 'object', 'properties' => new \\stdClass()],
        static function (array $args, PluginContext $c): array {
            $alias = trim((string) $c->getSetting('secret_alias', 'turnstile_secret'));
            $hasSecret = $alias !== '' && $c->getSecret($alias) !== null;
            return [
                'ok' => true,
                'captcha_provider' => (string) $c->getSetting('captcha_provider', 'turnstile'),
                'secret_alias' => $alias,
                'secret_configured' => $hasSecret,
                'max_attachment_kb' => (int) $c->getSetting('max_attachment_kb', 1024),
                'allowed_mimes' => $c->getSetting('allowed_mimes', []),
            ];
        },
        true
    );

    $ctx->registerMcpTool(
        'plugin_forms_attachments_captcha_list_files',
        'List quarantined form attachment metadata stored in SQLite (no binary payload returned).',
        [
            'type' => 'object',
            'properties' => [
                'limit' => ['type' => 'integer'],
            ],
        ],
        static function (array $args, PluginContext $c) use ($initDb): array {
            $limit = max(1, min(100, (int) ($args['limit'] ?? 50)));
            $pdo = $initDb($c);
            $rows = $pdo->query('SELECT id, host, filename, mime_type, size_bytes, sha256, created_at FROM form_attachments ORDER BY created_at DESC LIMIT ' . $limit)->fetchAll();
            return ['ok' => true, 'count' => count($rows), 'files' => $rows];
        },
        true
    );
};
`;

export const formsAttachmentsCaptchaPlugin = createPluginDefinition(
  'forms-attachments-captcha',
  'security',
  'Adds Cloudflare Turnstile / hCaptcha verification to Domain Forms via form.before_submit veto hook plus MIME-verified quarantined attachment storage.',
  ['Turnstile & hCaptcha veto in form.before_submit', 'Magic-byte MIME verification & size caps', 'Admin-only quarantined SQLite attachment downloads'],
  'Configure turnstile_secret in plugins.plugin_secrets, enable plugin, test POST /_plugins/forms-attachments-captcha/upload, and call plugin_forms_attachments_captcha_settings.',
  formsAttachmentsCaptchaManifest,
  formsAttachmentsCaptchaPhp,
  `# Forms Attachments & CAPTCHA Guard\n\nExtends PapiHost Domain Forms with server-side Turnstile or hCaptcha verification inside \`form.before_submit\` and stores MIME-verified file attachments inside isolated SQLite BLOB storage with admin-only download.\n\n## Routes\n- \`POST /_plugins/forms-attachments-captcha/upload\` (public)\n- \`GET /_plugins/forms-attachments-captcha/download\` (admin)\n\n## MCP Tools\n- \`plugin_forms_attachments_captcha_settings\` (read-only)\n- \`plugin_forms_attachments_captcha_list_files\` (read-only)\n`
);
