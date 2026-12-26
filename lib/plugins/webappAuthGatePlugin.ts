import type { PluginManifest } from '../pluginManifest';
import { createPluginDefinition } from './types';

export const webappAuthGateManifest: PluginManifest = {
  schema_version: '1.0',
  slug: 'webapp-auth-gate',
  name: 'WebApp Auth & Member Gate',
  version: '1.0.0',
  description:
    'SQLite-backed user authentication with password_hash, magic-link email login, HMAC-signed HttpOnly session cookies, RBAC roles, and gated path prefixes.',
  author: 'PapiHost Core',
  license: 'MIT',
  min_php: '8.1',
  entry: 'plugin.php',
  capabilities: ['storage_sqlite', 'http_routes', 'hooks', 'mail_send', 'secret_ref', 'mcp_tools'],
  hooks: ['front_site.before_render'],
  routes: [
    { method: 'POST', path: '/register', public: true },
    { method: 'POST', path: '/login', public: true },
    { method: 'POST', path: '/magic-link', public: true },
    { method: 'GET', path: '/verify', public: true },
    { method: 'POST', path: '/logout', public: true },
    { method: 'GET', path: '/me', public: true },
  ],
  mcp_tools: [
    {
      name: 'plugin_webapp_auth_gate_list_users',
      description: 'List registered member accounts, roles, and active status (never exposes password hashes).',
      read_only: true,
    },
    {
      name: 'plugin_webapp_auth_gate_set_role',
      description: 'Update a member account role (member, editor, admin) or disabled flag.',
      read_only: false,
    },
  ],
  settings_schema: [
    {
      key: 'protected_prefixes',
      label: 'Protected Route Prefixes (JSON array)',
      type: 'json',
      description: 'URL prefixes that require an authenticated session (e.g. ["/app", "/members"]).',
      default: ['/app', '/members'],
    },
    {
      key: 'login_path',
      label: 'Login Redirect Path',
      type: 'string',
      description: 'Relative path unauthenticated visitors are redirected to.',
      default: '/login',
    },
    {
      key: 'allow_registration',
      label: 'Allow Self-Service Registration',
      type: 'boolean',
      description: 'Enable POST /_plugins/webapp-auth-gate/register for new accounts.',
      default: true,
    },
    {
      key: 'session_secret_alias',
      label: 'Session Signing Secret Alias',
      type: 'string',
      description: 'Key name in config.php plugins.plugin_secrets used for HMAC session cookies.',
      default: 'auth_session_secret',
    },
    {
      key: 'session_ttl_sec',
      label: 'Session Lifetime (seconds)',
      type: 'number',
      description: 'Duration before an HttpOnly session cookie expires (default 7 days).',
      default: 604800,
    },
  ],
  default_settings: {
    protected_prefixes: ['/app', '/members'],
    login_path: '/login',
    allow_registration: true,
    session_secret_alias: 'auth_session_secret',
    session_ttl_sec: 604800,
  },
};

const webappAuthGatePhp = `<?php
declare(strict_types=1);

use PapiHost\\Plugins\\PluginContext;

return static function (PluginContext $ctx): void {
    $initDb = static function (PluginContext $c): \\PDO {
        $pdo = $c->getSqlite();
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS auth_users ('
            . 'id INTEGER PRIMARY KEY AUTOINCREMENT,'
            . 'email TEXT NOT NULL UNIQUE,'
            . 'password_hash TEXT NOT NULL DEFAULT "",'
            . 'display_name TEXT NOT NULL DEFAULT "",'
            . 'role TEXT NOT NULL DEFAULT "member",'
            . 'disabled INTEGER NOT NULL DEFAULT 0,'
            . 'created_at TEXT NOT NULL,'
            . 'last_login_at TEXT)'
        );
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS auth_magic_tokens ('
            . 'token_hash TEXT PRIMARY KEY,'
            . 'user_id INTEGER NOT NULL,'
            . 'expires_at INTEGER NOT NULL,'
            . 'used INTEGER NOT NULL DEFAULT 0,'
            . 'FOREIGN KEY(user_id) REFERENCES auth_users(id) ON DELETE CASCADE)'
        );
        return $pdo;
    };

    $signingKey = static function (PluginContext $c): string {
        $alias = trim((string) $c->getSetting('session_secret_alias', 'auth_session_secret'));
        $secret = $alias !== '' ? $c->getSecret($alias) : null;
        if ($secret === null || strlen($secret) < 16) {
            throw new \\RuntimeException('Configure plugins.plugin_secrets["' . ($alias !== '' ? $alias : 'auth_session_secret') . '"] (min 16 chars) before using webapp-auth-gate.');
        }
        return $secret;
    };

    $issueCookie = static function (array $user, PluginContext $c) use ($signingKey): string {
        $ttl = max(300, min(2592000, (int) $c->getSetting('session_ttl_sec', 604800)));
        $payload = [
            'uid' => (int) $user['id'],
            'email' => (string) $user['email'],
            'role' => (string) $user['role'],
            'exp' => time() + $ttl,
        ];
        $encoded = rtrim(strtr(base64_encode((string) json_encode($payload)), '+/', '-_'), '=');
        $sig = hash_hmac('sha256', $encoded, $signingKey($c));
        return 'ph_session=' . $encoded . '.' . $sig . '; Path=/; Max-Age=' . $ttl . '; HttpOnly; Secure; SameSite=Lax';
    };

    $readSession = static function (array $req, PluginContext $c) use ($signingKey, $initDb): ?array {
        $headers = is_array($req['headers'] ?? null) ? $req['headers'] : [];
        $cookie = (string) ($headers['cookie'] ?? '');
        if ($cookie === '' || preg_match('/(?:^|;\\s*)ph_session=([A-Za-z0-9_-]+)\\.([a-f0-9]{64})/', $cookie, $m) !== 1) {
            return null;
        }
        try {
            $expected = hash_hmac('sha256', $m[1], $signingKey($c));
        } catch (\\Throwable) {
            return null;
        }
        if (!hash_equals($expected, $m[2])) {
            return null;
        }
        $raw = base64_decode(strtr($m[1], '-_', '+/'), true);
        if (!is_string($raw)) {
            return null;
        }
        $claims = json_decode($raw, true);
        if (!is_array($claims) || (int) ($claims['exp'] ?? 0) < time()) {
            return null;
        }

        $pdo = $initDb($c);
        $stmt = $pdo->prepare('SELECT id, email, display_name, role, disabled FROM auth_users WHERE id = :id LIMIT 1');
        $stmt->execute([':id' => (int) ($claims['uid'] ?? 0)]);
        $user = $stmt->fetch();
        if (!is_array($user) || (int) $user['disabled'] === 1) {
            return null;
        }
        return $user;
    };

    $ctx->on('front_site.before_render', static function (array $req, PluginContext $c) use ($readSession): ?array {
        $path = (string) ($req['path'] ?? '/');
        $prefixes = $c->getSetting('protected_prefixes', ['/app', '/members']);
        if (!is_array($prefixes)) {
            return null;
        }
        $protected = false;
        foreach ($prefixes as $prefix) {
            $p = '/' . ltrim(trim((string) $prefix), '/');
            if ($p !== '/' && ($path === $p || str_starts_with($path, rtrim($p, '/') . '/'))) {
                $protected = true;
                break;
            }
        }
        if (!$protected) {
            return null;
        }

        $user = $readSession($req, $c);
        if ($user !== null) {
            return null;
        }

        $loginPath = '/' . ltrim(trim((string) $c->getSetting('login_path', '/login')), '/');
        return [
            'status' => 302,
            'headers' => [
                'Location' => $loginPath . '?next=' . rawurlencode($path),
                'Cache-Control' => 'no-store, max-age=0',
            ],
            'body' => '',
        ];
    });

    $ctx->route('POST', '/register', static function (array $req, PluginContext $c) use ($initDb, $issueCookie): array {
        if (!(bool) $c->getSetting('allow_registration', true)) {
            return ['status' => 403, 'body' => ['ok' => false, 'error' => 'Self-service registration is disabled.']];
        }
        $body = json_decode((string) ($req['body'] ?? ''), true);
        if (!is_array($body)) {
            return ['status' => 400, 'body' => ['ok' => false, 'error' => 'Invalid JSON payload.']];
        }
        $email = strtolower(trim((string) ($body['email'] ?? '')));
        $password = (string) ($body['password'] ?? '');
        $name = substr(trim((string) ($body['display_name'] ?? '')), 0, 80);

        if (filter_var($email, FILTER_VALIDATE_EMAIL) === false) {
            return ['status' => 422, 'body' => ['ok' => false, 'error' => 'Please enter a valid email address.']];
        }
        if (strlen($password) < 10 || strlen($password) > 128) {
            return ['status' => 422, 'body' => ['ok' => false, 'error' => 'Password must be between 10 and 128 characters.']];
        }

        $pdo = $initDb($c);
        $now = gmdate('c');
        $hash = password_hash($password, PASSWORD_DEFAULT);
        try {
            $stmt = $pdo->prepare('INSERT INTO auth_users (email, password_hash, display_name, role, created_at, last_login_at) VALUES (:e, :h, :n, "member", :c, :c)');
            $stmt->execute([':e' => $email, ':h' => $hash, ':n' => $name, ':c' => $now]);
            $uid = (int) $pdo->lastInsertId();
        } catch (\\PDOException) {
            return ['status' => 409, 'body' => ['ok' => false, 'error' => 'An account with this email already exists.']];
        }

        $user = ['id' => $uid, 'email' => $email, 'display_name' => $name, 'role' => 'member'];
        return [
            'status' => 201,
            'headers' => [
                'Content-Type' => 'application/json; charset=utf-8',
                'Set-Cookie' => $issueCookie($user, $c),
                'Cache-Control' => 'no-store',
            ],
            'body' => json_encode(['ok' => true, 'user' => $user]) ?: '{}',
        ];
    }, true);

    $ctx->route('POST', '/login', static function (array $req, PluginContext $c) use ($initDb, $issueCookie): array {
        $body = json_decode((string) ($req['body'] ?? ''), true);
        if (!is_array($body)) {
            return ['status' => 400, 'body' => ['ok' => false, 'error' => 'Invalid JSON payload.']];
        }
        $email = strtolower(trim((string) ($body['email'] ?? '')));
        $password = (string) ($body['password'] ?? '');

        $pdo = $initDb($c);
        $stmt = $pdo->prepare('SELECT id, email, password_hash, display_name, role, disabled FROM auth_users WHERE email = :e LIMIT 1');
        $stmt->execute([':e' => $email]);
        $user = $stmt->fetch();

        if (!is_array($user) || (int) $user['disabled'] === 1 || $user['password_hash'] === '' || !password_verify($password, (string) $user['password_hash'])) {
            return ['status' => 401, 'body' => ['ok' => false, 'error' => 'Invalid email or password.']];
        }

        $pdo->prepare('UPDATE auth_users SET last_login_at = :t WHERE id = :id')->execute([':t' => gmdate('c'), ':id' => (int) $user['id']]);

        $publicUser = ['id' => (int) $user['id'], 'email' => $user['email'], 'display_name' => $user['display_name'], 'role' => $user['role']];
        return [
            'status' => 200,
            'headers' => [
                'Content-Type' => 'application/json; charset=utf-8',
                'Set-Cookie' => $issueCookie($publicUser, $c),
                'Cache-Control' => 'no-store',
            ],
            'body' => json_encode(['ok' => true, 'user' => $publicUser]) ?: '{}',
        ];
    }, true);

    $ctx->route('POST', '/magic-link', static function (array $req, PluginContext $c) use ($initDb): array {
        $body = json_decode((string) ($req['body'] ?? ''), true);
        $email = strtolower(trim((string) (is_array($body) ? ($body['email'] ?? '') : '')));
        if (filter_var($email, FILTER_VALIDATE_EMAIL) === false) {
            return ['status' => 422, 'body' => ['ok' => false, 'error' => 'Valid email is required.']];
        }
        $pdo = $initDb($c);
        $stmt = $pdo->prepare('SELECT id, email, disabled FROM auth_users WHERE email = :e LIMIT 1');
        $stmt->execute([':e' => $email]);
        $user = $stmt->fetch();

        if (is_array($user) && (int) $user['disabled'] === 0) {
            $rawToken = bin2hex(random_bytes(24));
            $tokenHash = hash('sha256', $rawToken);
            $expires = time() + 900;
            $pdo->prepare('INSERT INTO auth_magic_tokens (token_hash, user_id, expires_at, used) VALUES (:h, :u, :x, 0)')
                ->execute([':h' => $tokenHash, ':u' => (int) $user['id'], ':x' => $expires]);

            $host = strtolower(trim((string) ($req['host'] ?? $c->currentDomain() ?? 'example.com')));
            $verifyUrl = 'https://' . $host . '/_plugins/webapp-auth-gate/verify?token=' . $rawToken;
            $c->sendMail([
                'to' => $email,
                'subject' => 'Your sign-in link for ' . $host,
                'text' => "Click this single-use link (valid 15 minutes) to sign in:\\n\\n" . $verifyUrl,
            ]);
        }

        // Always return generic 200 to prevent account enumeration
        return ['status' => 200, 'body' => ['ok' => true, 'message' => 'If an account exists for that email, a sign-in link has been sent.']];
    }, true);

    $ctx->route('GET', '/verify', static function (array $req, PluginContext $c) use ($initDb, $issueCookie): array {
        $query = is_array($req['query'] ?? null) ? $req['query'] : [];
        $token = trim((string) ($query['token'] ?? ''));
        if (!preg_match('/^[a-f0-9]{48}$/', $token)) {
            return ['status' => 400, 'body' => ['ok' => false, 'error' => 'Invalid or expired sign-in token.']];
        }
        $pdo = $initDb($c);
        $tokenHash = hash('sha256', $token);
        $stmt = $pdo->prepare(
            'SELECT t.token_hash, t.expires_at, t.used, u.id, u.email, u.display_name, u.role, u.disabled '
            . 'FROM auth_magic_tokens t JOIN auth_users u ON u.id = t.user_id WHERE t.token_hash = :h LIMIT 1'
        );
        $stmt->execute([':h' => $tokenHash]);
        $row = $stmt->fetch();

        if (!is_array($row) || (int) $row['used'] === 1 || (int) $row['expires_at'] < time() || (int) $row['disabled'] === 1) {
            return ['status' => 401, 'body' => ['ok' => false, 'error' => 'Sign-in link has expired or was already used.']];
        }

        $pdo->prepare('UPDATE auth_magic_tokens SET used = 1 WHERE token_hash = :h')->execute([':h' => $tokenHash]);
        $pdo->prepare('UPDATE auth_users SET last_login_at = :t WHERE id = :id')->execute([':t' => gmdate('c'), ':id' => (int) $row['id']]);

        $user = ['id' => (int) $row['id'], 'email' => $row['email'], 'display_name' => $row['display_name'], 'role' => $row['role']];
        return [
            'status' => 302,
            'headers' => [
                'Location' => '/app/',
                'Set-Cookie' => $issueCookie($user, $c),
                'Cache-Control' => 'no-store',
            ],
            'body' => '',
        ];
    }, true);

    $ctx->route('POST', '/logout', static function (): array {
        return [
            'status' => 200,
            'headers' => [
                'Content-Type' => 'application/json; charset=utf-8',
                'Set-Cookie' => 'ph_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax',
                'Cache-Control' => 'no-store',
            ],
            'body' => '{"ok":true}',
        ];
    }, true);

    $ctx->route('GET', '/me', static function (array $req, PluginContext $c) use ($readSession): array {
        $user = $readSession($req, $c);
        if ($user === null) {
            return ['status' => 401, 'headers' => ['Content-Type' => 'application/json; charset=utf-8', 'Cache-Control' => 'no-store'], 'body' => '{"ok":false,"authenticated":false}'];
        }
        return [
            'status' => 200,
            'headers' => ['Content-Type' => 'application/json; charset=utf-8', 'Cache-Control' => 'no-store'],
            'body' => json_encode(['ok' => true, 'authenticated' => true, 'user' => $user]) ?: '{}',
        ];
    }, true);

    $ctx->registerMcpTool(
        'plugin_webapp_auth_gate_list_users',
        'List registered member accounts, roles, and last login timestamps.',
        [
            'type' => 'object',
            'properties' => [
                'limit' => ['type' => 'integer'],
            ],
        ],
        static function (array $args, PluginContext $c) use ($initDb): array {
            $limit = max(1, min(200, (int) ($args['limit'] ?? 50)));
            $pdo = $initDb($c);
            $rows = $pdo->query('SELECT id, email, display_name, role, disabled, created_at, last_login_at FROM auth_users ORDER BY id DESC LIMIT ' . $limit)->fetchAll();
            return ['ok' => true, 'count' => count($rows), 'users' => $rows];
        },
        true
    );

    $ctx->registerMcpTool(
        'plugin_webapp_auth_gate_set_role',
        'Assign a role (member, editor, admin) or disable/enable a member account.',
        [
            'type' => 'object',
            'properties' => [
                'email' => ['type' => 'string'],
                'role' => ['type' => 'string', 'enum' => ['member', 'editor', 'admin']],
                'disabled' => ['type' => 'boolean'],
            ],
            'required' => ['email'],
        ],
        static function (array $args, PluginContext $c) use ($initDb): array {
            $email = strtolower(trim((string) ($args['email'] ?? '')));
            $pdo = $initDb($c);
            $updates = [];
            $params = [':e' => $email];
            if (isset($args['role']) && in_array((string) $args['role'], ['member', 'editor', 'admin'], true)) {
                $updates[] = 'role = :r';
                $params[':r'] = (string) $args['role'];
            }
            if (array_key_exists('disabled', $args)) {
                $updates[] = 'disabled = :d';
                $params[':d'] = !empty($args['disabled']) ? 1 : 0;
            }
            if ($updates === []) {
                return ['ok' => false, 'error' => 'Provide role and/or disabled flag to update.'];
            }
            $stmt = $pdo->prepare('UPDATE auth_users SET ' . implode(', ', $updates) . ' WHERE email = :e');
            $stmt->execute($params);
            return ['ok' => true, 'updated' => $stmt->rowCount(), 'email' => $email];
        },
        false
    );
};
`;

export const webappAuthGatePlugin = createPluginDefinition(
  'webapp-auth-gate',
  'auth',
  'SQLite user accounts with password_hash, single-use magic-link emails, HMAC HttpOnly sessions, RBAC roles, and gated route prefixes.',
  ['password_hash + magic-link login', 'HMAC-SHA256 HttpOnly Secure cookies', 'Protected prefixes & MCP role management'],
  'Configure plugins.plugin_secrets["auth_session_secret"], enable plugin, register via POST /_plugins/webapp-auth-gate/register, and check GET /_plugins/webapp-auth-gate/me.',
  webappAuthGateManifest,
  webappAuthGatePhp,
  `# WebApp Auth & Member Gate\n\nProvides full member authentication (email/password + single-use magic links), HMAC-signed \`HttpOnly; Secure; SameSite=Lax\` session cookies backed by \`secret_ref\`, and route prefix gating via \`front_site.before_render\`.\n\n## Routes\n- \`POST /_plugins/webapp-auth-gate/register\` (public)\n- \`POST /_plugins/webapp-auth-gate/login\` (public)\n- \`POST /_plugins/webapp-auth-gate/magic-link\` (public)\n- \`GET /_plugins/webapp-auth-gate/verify\` (public)\n- \`POST /_plugins/webapp-auth-gate/logout\` (public)\n- \`GET /_plugins/webapp-auth-gate/me\` (public)\n\n## MCP Tools\n- \`plugin_webapp_auth_gate_list_users\` (read-only)\n- \`plugin_webapp_auth_gate_set_role\` (write)\n`
);
