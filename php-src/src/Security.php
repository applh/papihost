<?php
declare(strict_types=1);

namespace PapiHost;

final class Security
{
    /** @var array<string, mixed> */
    private array $config;

    /** @var string[] */
    private const BLOCKED_SEGMENTS = [
        'config.php',
        'config.example.php',
        '.env',
        '.env.local',
        '.env.production',
        '.htpasswd',
        'php.ini',
        '.user.ini',
        '.papihost-data',
        '.papihost-backups',
    ];

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(array $config)
    {
        $this->config = $config;
        $this->ensureDirectory((string) $config['data_dir']);
        $this->ensureDirectory((string) $config['backup_dir']);
        $this->ensureDirectory((string) $config['site_root']);
    }

    public function ensureDirectory(string $path): void
    {
        if (!is_dir($path)) {
            mkdir($path, 0750, true);
        }
    }

    /**
     * Authenticates an incoming HTTP request using HMAC-SHA256, replay nonces,
     * optional IP allowlist, and file-backed rate limiting.
     *
     * @return array{ok: bool, status: int, error?: string}
     */
    public function authenticateRequest(string $method, string $action, string $rawBody): array
    {
        $apiKey = (string) ($this->config['api_key'] ?? '');
        $hmacSecret = (string) ($this->config['hmac_secret'] ?? '');

        if (
            $apiKey === '' ||
            $hmacSecret === '' ||
            str_starts_with($apiKey, 'REPLACE_WITH_') ||
            str_starts_with($hmacSecret, 'REPLACE_WITH_')
        ) {
            return [
                'ok' => false,
                'status' => 503,
                'error' => 'Agent credentials are not configured in config/config.php.',
            ];
        }

        // Optional IP allowlist
        $allowedIps = $this->config['allowed_ips'] ?? [];
        if (is_array($allowedIps) && count($allowedIps) > 0) {
            $remoteIp = (string) ($_SERVER['REMOTE_ADDR'] ?? '');
            if (!in_array($remoteIp, $allowedIps, true)) {
                return [
                    'ok' => false,
                    'status' => 403,
                    'error' => 'Client IP is not on the allowlist.',
                ];
            }
        }

        $headerKey = $this->getHeader('X-PapiHost-Key');
        $headerTimestamp = $this->getHeader('X-PapiHost-Timestamp');
        $headerNonce = $this->getHeader('X-PapiHost-Nonce');
        $headerSignature = $this->getHeader('X-PapiHost-Signature');

        if ($headerKey === '' || $headerTimestamp === '' || $headerNonce === '' || $headerSignature === '') {
            return [
                'ok' => false,
                'status' => 401,
                'error' => 'Missing required PapiHost authentication headers.',
            ];
        }

        if (!hash_equals($apiKey, $headerKey)) {
            return [
                'ok' => false,
                'status' => 401,
                'error' => 'Invalid API key.',
            ];
        }

        if (!ctype_digit($headerTimestamp)) {
            return [
                'ok' => false,
                'status' => 401,
                'error' => 'Invalid timestamp header.',
            ];
        }

        $tolerance = (int) ($this->config['timestamp_tolerance_sec'] ?? 300);
        $now = time();
        $reqTs = (int) $headerTimestamp;
        if (abs($now - $reqTs) > $tolerance) {
            return [
                'ok' => false,
                'status' => 401,
                'error' => 'Request timestamp outside replay tolerance window.',
            ];
        }

        if (!preg_match('/^[a-zA-Z0-9_-]{12,128}$/', $headerNonce)) {
            return [
                'ok' => false,
                'status' => 401,
                'error' => 'Invalid nonce format.',
            ];
        }

        $bodyHash = hash('sha256', $rawBody);
        $canonical = implode("\n", [
            strtoupper($method),
            $action,
            $headerTimestamp,
            $headerNonce,
            $bodyHash,
        ]);
        $expectedSignature = hash_hmac('sha256', $canonical, $hmacSecret);

        if (!hash_equals($expectedSignature, strtolower($headerSignature))) {
            return [
                'ok' => false,
                'status' => 401,
                'error' => 'Invalid HMAC signature.',
            ];
        }

        if (!$this->consumeNonce($headerNonce, $now, $tolerance)) {
            return [
                'ok' => false,
                'status' => 409,
                'error' => 'Duplicate request nonce detected.',
            ];
        }

        if (!$this->checkRateLimit($headerKey, $now)) {
            return [
                'ok' => false,
                'status' => 429,
                'error' => 'Rate limit exceeded.',
            ];
        }

        return ['ok' => true, 'status' => 200];
    }

    /**
     * Authenticates an incoming native PHP MCP HTTP request via Authorization: Bearer <token>.
     * Resolves 3 authorization tiers:
     *   - root_admin: config['mcp']['token'] / PAPIHOST_MCP_TOKEN / static admin tokens
     *   - admin:      SQLite admin-scoped token (verified against active member + unexpired admin role)
     *   - member:     SQLite or static member-scoped token (pinned to member's workspace)
     *
     * @return array{
     *   ok: bool,
     *   status: int,
     *   error?: string,
     *   tier?: string,
     *   actor?: string,
     *   scope?: array{kind: string, member_id?: string, allow_email?: bool},
     *   token_id?: ?string,
     *   token_expires_at?: ?string,
     *   role_expires_at?: ?string
     * }
     */
    public function authenticateMcpRequest(): array
    {
        $mcpConfig = is_array($this->config['mcp'] ?? null) ? $this->config['mcp'] : [];
        if (array_key_exists('enabled', $mcpConfig) && $mcpConfig['enabled'] === false) {
            return [
                'ok' => false,
                'status' => 404,
                'error' => 'Direct PHP MCP endpoint is disabled in config/config.php.',
            ];
        }

        // Optional IP allowlist
        $allowedIps = $this->config['allowed_ips'] ?? [];
        if (is_array($allowedIps) && count($allowedIps) > 0) {
            $remoteIp = (string) ($_SERVER['REMOTE_ADDR'] ?? '');
            if (!in_array($remoteIp, $allowedIps, true)) {
                return [
                    'ok' => false,
                    'status' => 403,
                    'error' => 'Client IP is not on the allowlist.',
                ];
            }
        }

        $configuredTokens = $this->getConfiguredMcpTokens($mcpConfig);
        $members = new MemberManager($this, $this->config);

        // Fail closed if neither static tokens nor SQLite tokens exist
        if (count($configuredTokens) === 0 && !$members->hasActiveTokens()) {
            return [
                'ok' => false,
                'status' => 503,
                'error' => 'Direct PHP MCP token is not configured (set mcp.token in config/config.php, PAPIHOST_MCP_TOKEN, or issue a member token).',
            ];
        }

        $bearer = $this->extractBearerToken();
        if ($bearer === '') {
            return [
                'ok' => false,
                'status' => 401,
                'error' => 'Unauthorized. Provide Authorization: Bearer <MCP_TOKEN>.',
            ];
        }

        // 1. Check static config.php / env tokens (root_admin or static member)
        $matched = null;
        foreach ($configuredTokens as $entry) {
            if (hash_equals($entry['token'], $bearer)) {
                $matched = $entry;
                break;
            }
        }

        if ($matched !== null) {
            $now = time();
            $rateKey = 'mcp:' . hash('sha256', $matched['token']);
            if (!$this->checkRateLimit($rateKey, $now)) {
                return [
                    'ok' => false,
                    'status' => 429,
                    'error' => 'Rate limit exceeded.',
                ];
            }

            $scope = $matched['scope'];
            $tier = ($scope['kind'] ?? 'admin') === 'member' ? 'member' : 'root_admin';
            if ($tier === 'root_admin') {
                $scope = ['kind' => 'root_admin'];
            }

            return [
                'ok' => true,
                'status' => 200,
                'tier' => $tier,
                'actor' => $matched['actor'],
                'scope' => $scope,
                'policy' => $matched['policy'] ?? null,
                'token_id' => null,
                'token_expires_at' => null,
                'role_expires_at' => null,
            ];
        }

        // 2. Check dynamic SQLite mcp_tokens (supports member & delegated admin tokens with expiration)
        $dbAuth = $members->authenticateMcpToken($bearer);
        if ($dbAuth['found']) {
            if (!$dbAuth['ok']) {
                return [
                    'ok' => false,
                    'status' => $dbAuth['status'],
                    'error' => $dbAuth['error'] ?? 'Unauthorized.',
                ];
            }

            $now = time();
            $rateKey = 'mcp-db:' . hash('sha256', $bearer);
            if (!$this->checkRateLimit($rateKey, $now)) {
                return [
                    'ok' => false,
                    'status' => 429,
                    'error' => 'Rate limit exceeded.',
                ];
            }

            return [
                'ok' => true,
                'status' => 200,
                'tier' => (string) ($dbAuth['tier'] ?? 'member'),
                'actor' => (string) ($dbAuth['actor'] ?? 'php-mcp'),
                'scope' => $dbAuth['scope'] ?? ['kind' => 'member'],
                'policy' => $dbAuth['policy'] ?? null,
                'token_id' => $dbAuth['token_id'] ?? null,
                'token_expires_at' => $dbAuth['token_expires_at'] ?? null,
                'role_expires_at' => $dbAuth['role_expires_at'] ?? null,
            ];
        }

        return [
            'ok' => false,
            'status' => 401,
            'error' => 'Invalid Direct PHP MCP bearer token. Use a token from config/config.php (mcp.token / PAPIHOST_MCP_TOKEN) or a token minted on this PHP host (not a Next.js Control Plane token).',
        ];
    }

    /**
     * Authenticates an incoming non-MCP POST /ci/ingest request using a dedicated
     * ci_ingest bearer token (config hub.ci_ingest_token, env PAPIHOST_CI_INGEST_TOKEN,
     * or SQLite mcp_tokens with scope="ci_ingest").
     *
     * Security guarantees:
     * - Fails closed with HTTP 503 when no ci_ingest token is configured/active
     * - Hashes both expected and provided tokens with SHA-256 prior to hash_equals()
     * - Never accepts regular MCP admin or member tokens
     *
     * @return array{ok: bool, status: int, error?: string, actor?: string, token_id?: ?string}
     */
    public function authenticateCiIngestRequest(?string $bearerOverride = null): array
    {
        $hubCfg = is_array($this->config['hub'] ?? null) ? $this->config['hub'] : [];
        if (($hubCfg['enabled'] ?? true) === false) {
            return [
                'ok' => false,
                'status' => 503,
                'error' => 'Agent Hub CI status ingest is disabled in server configuration.',
            ];
        }

        $staticTokens = [];
        $cfgToken = trim((string) ($hubCfg['ci_ingest_token'] ?? ''));
        if ($cfgToken !== '') {
            $staticTokens[] = ['token' => $cfgToken, 'actor' => 'ci_ingest:config'];
        }
        $envToken = getenv('PAPIHOST_CI_INGEST_TOKEN');
        if (is_string($envToken) && trim($envToken) !== '') {
            $staticTokens[] = ['token' => trim($envToken), 'actor' => 'ci_ingest:env'];
        }

        $members = new MemberManager($this, $this->config);
        if (count($staticTokens) === 0 && !$members->hasActiveCiIngestTokens()) {
            return [
                'ok' => false,
                'status' => 503,
                'error' => 'CI status ingest is not configured (set hub.ci_ingest_token, PAPIHOST_CI_INGEST_TOKEN, or mint a ci_ingest token).',
            ];
        }

        $bearer = $bearerOverride !== null ? trim($bearerOverride) : $this->extractBearerToken();
        if ($bearer === '') {
            return [
                'ok' => false,
                'status' => 401,
                'error' => 'Unauthorized. Provide Authorization: Bearer <CI_INGEST_TOKEN>.',
            ];
        }

        $providedHash = hash('sha256', $bearer);
        foreach ($staticTokens as $entry) {
            $expectedHash = hash('sha256', $entry['token']);
            if (hash_equals($expectedHash, $providedHash)) {
                $now = time();
                if (!$this->checkRateLimit('ci-ingest:' . $providedHash, $now)) {
                    return ['ok' => false, 'status' => 429, 'error' => 'Rate limit exceeded.'];
                }
                return [
                    'ok' => true,
                    'status' => 200,
                    'actor' => $entry['actor'],
                    'token_id' => null,
                ];
            }
        }

        $dbAuth = $members->authenticateCiIngestToken($bearer);
        if ($dbAuth['found']) {
            if (!$dbAuth['ok']) {
                return [
                    'ok' => false,
                    'status' => $dbAuth['status'],
                    'error' => $dbAuth['error'] ?? 'Unauthorized.',
                ];
            }
            $now = time();
            if (!$this->checkRateLimit('ci-ingest-db:' . $providedHash, $now)) {
                return ['ok' => false, 'status' => 429, 'error' => 'Rate limit exceeded.'];
            }
            return [
                'ok' => true,
                'status' => 200,
                'actor' => (string) ($dbAuth['actor'] ?? 'ci_ingest:db'),
                'token_id' => $dbAuth['token_id'] ?? null,
            ];
        }

        return [
            'ok' => false,
            'status' => 401,
            'error' => 'Invalid CI ingest bearer token.',
        ];
    }

    /**
     * Validates an Origin header for DNS-rebinding / cross-origin protection on /mcp.
     * Requests with no Origin header (CLI/server MCP clients) are permitted.
     *
     * @return array{allowed: bool, matchedOrigin: string}
     */
    public function validateMcpOrigin(): array
    {
        $origin = $this->getHeader('Origin');
        if ($origin === '') {
            return ['allowed' => true, 'matchedOrigin' => ''];
        }

        $mcpConfig = is_array($this->config['mcp'] ?? null) ? $this->config['mcp'] : [];
        $allowedOrigins = is_array($mcpConfig['allowed_origins'] ?? null) ? $mcpConfig['allowed_origins'] : [];

        // Allow explicit configured origins (never wildcard '*')
        foreach ($allowedOrigins as $candidate) {
            if (!is_string($candidate)) {
                continue;
            }
            $trimmed = rtrim(trim($candidate), '/');
            if ($trimmed !== '' && $trimmed !== '*' && strcasecmp($trimmed, rtrim($origin, '/')) === 0) {
                return ['allowed' => true, 'matchedOrigin' => rtrim($origin, '/')];
            }
        }

        // Allow same-origin requests matching the current Host header
        $host = strtolower(trim((string) ($_SERVER['HTTP_HOST'] ?? '')));
        $parsedOrigin = parse_url($origin);
        if (is_array($parsedOrigin) && isset($parsedOrigin['host'])) {
            $originHost = strtolower((string) $parsedOrigin['host']);
            if (isset($parsedOrigin['port'])) {
                $originHost .= ':' . (int) $parsedOrigin['port'];
            }
            if ($host !== '' && $originHost === $host) {
                return ['allowed' => true, 'matchedOrigin' => rtrim($origin, '/')];
            }
        }

        return ['allowed' => false, 'matchedOrigin' => ''];
    }

    /**
     * @param array<string, mixed> $mcpConfig
     * @return array<int, array{
     *   token: string,
     *   actor: string,
     *   scope: array{kind: string, member_id?: string, allow_email?: bool}
     * }>
     */
    private function getConfiguredMcpTokens(array $mcpConfig): array
    {
        $entries = [];

        $envToken = getenv('PAPIHOST_MCP_TOKEN');
        if (is_string($envToken)) {
            $envToken = trim($envToken);
            if ($envToken !== '' && strlen($envToken) >= 16 && !str_starts_with($envToken, 'REPLACE_WITH_')) {
                $entries[] = [
                    'token' => $envToken,
                    'actor' => 'php-mcp:env',
                    'scope' => ['kind' => 'admin'],
                ];
            }
        }

        $primary = trim((string) ($mcpConfig['token'] ?? ''));
        if ($primary !== '' && strlen($primary) >= 16 && !str_starts_with($primary, 'REPLACE_WITH_')) {
            $entries[] = [
                'token' => $primary,
                'actor' => 'php-mcp:admin',
                'scope' => ['kind' => 'admin'],
            ];
        }

        $tokenList = $mcpConfig['tokens'] ?? [];
        if (is_array($tokenList)) {
            foreach ($tokenList as $idx => $item) {
                if (is_string($item)) {
                    $t = trim($item);
                    if ($t !== '' && strlen($t) >= 16 && !str_starts_with($t, 'REPLACE_WITH_')) {
                        $entries[] = [
                            'token' => $t,
                            'actor' => 'php-mcp:token-' . $idx,
                            'scope' => ['kind' => 'admin'],
                        ];
                    }
                    continue;
                }
                if (!is_array($item)) {
                    continue;
                }
                $t = trim((string) ($item['token'] ?? ''));
                if ($t === '' || strlen($t) < 16 || str_starts_with($t, 'REPLACE_WITH_')) {
                    continue;
                }
                $label = trim((string) ($item['label'] ?? ('token-' . $idx)));
                $kind = strtolower(trim((string) ($item['scope'] ?? 'admin')));
                $policy = McpProtocol::sanitizePolicy($item['policy'] ?? null);
                if ($kind === 'member') {
                    $memberId = strtolower(trim((string) ($item['member_id'] ?? '')));
                    if ($memberId === '') {
                        continue;
                    }
                    $entries[] = [
                        'token' => $t,
                        'actor' => 'php-mcp-member:' . $memberId,
                        'scope' => [
                            'kind' => 'member',
                            'member_id' => $memberId,
                            'allow_email' => (bool) ($item['allow_email'] ?? false),
                        ],
                        'policy' => $policy,
                    ];
                } else {
                    $entries[] = [
                        'token' => $t,
                        'actor' => 'php-mcp:' . ($label !== '' ? $label : 'admin'),
                        'scope' => ['kind' => 'admin'],
                        'policy' => $policy,
                    ];
                }
            }
        }

        return $entries;
    }

    private function extractBearerToken(): string
    {
        $auth = $this->getHeader('Authorization');
        if ($auth === '' && isset($_SERVER['REDIRECT_HTTP_AUTHORIZATION'])) {
            $auth = trim((string) $_SERVER['REDIRECT_HTTP_AUTHORIZATION']);
        }
        if ($auth === '' && isset($_SERVER['REDIRECT_REDIRECT_HTTP_AUTHORIZATION'])) {
            $auth = trim((string) $_SERVER['REDIRECT_REDIRECT_HTTP_AUTHORIZATION']);
        }
        if ($auth === '' && function_exists('apache_request_headers')) {
            $headers = @apache_request_headers();
            if (is_array($headers)) {
                foreach ($headers as $k => $v) {
                    if (is_string($k) && strcasecmp($k, 'Authorization') === 0 && is_string($v)) {
                        $auth = trim($v);
                        break;
                    }
                }
            }
        }
        if ($auth === '' && function_exists('getallheaders')) {
            $headers = @getallheaders();
            if (is_array($headers)) {
                foreach ($headers as $k => $v) {
                    if (is_string($k) && strcasecmp($k, 'Authorization') === 0 && is_string($v)) {
                        $auth = trim($v);
                        break;
                    }
                }
            }
        }
        if ($auth === '') {
            return '';
        }
        if (preg_match('/^Bearer\s+(.+)$/i', $auth, $matches) === 1) {
            return trim($matches[1]);
        }
        return '';
    }

    /**
     * Resolves a user-supplied relative path strictly within site_root.
     *
     * @throws \RuntimeException
     */
    public function resolveSafePath(string $relativePath, bool $mustExist = false): string
    {
        if (str_contains($relativePath, "\0")) {
            throw new \RuntimeException('Invalid null byte in path.');
        }

        $normalized = str_replace('\\', '/', trim($relativePath));
        $normalized = ltrim($normalized, '/');

        $segments = array_values(array_filter(explode('/', $normalized), static fn(string $s): bool => $s !== '' && $s !== '.'));
        foreach ($segments as $segment) {
            if ($segment === '..') {
                throw new \RuntimeException('Directory traversal is not permitted.');
            }
            if ($this->isBlockedSegment($segment)) {
                throw new \RuntimeException('Access to protected system file is blocked.');
            }
        }

        $realRoot = realpath((string) $this->config['site_root']);
        if ($realRoot === false) {
            throw new \RuntimeException('Configured site_root does not exist.');
        }
        $realRoot = rtrim($realRoot, DIRECTORY_SEPARATOR);

        if (count($segments) === 0) {
            return $realRoot;
        }

        $candidate = $realRoot . DIRECTORY_SEPARATOR . implode(DIRECTORY_SEPARATOR, $segments);

        if ($mustExist) {
            $resolved = realpath($candidate);
            if ($resolved === false) {
                throw new \RuntimeException('Path does not exist.');
            }
            if ($resolved !== $realRoot && !str_starts_with($resolved, $realRoot . DIRECTORY_SEPARATOR)) {
                throw new \RuntimeException('Resolved path escapes site root.');
            }
            if ($this->isProtectedInternalPath($resolved)) {
                throw new \RuntimeException('Access to protected PapiHost internal path is blocked.');
            }
            return $resolved;
        }

        // For paths that may not exist yet, verify the deepest existing ancestor stays inside site_root
        $probe = $candidate;
        while (!file_exists($probe)) {
            $parent = dirname($probe);
            if ($parent === $probe) {
                break;
            }
            $probe = $parent;
        }

        $resolvedAncestor = realpath($probe);
        if (
            $resolvedAncestor === false ||
            ($resolvedAncestor !== $realRoot && !str_starts_with($resolvedAncestor, $realRoot . DIRECTORY_SEPARATOR))
        ) {
            throw new \RuntimeException('Target path escapes site root.');
        }

        if ($this->isProtectedInternalPath($candidate) || $this->isProtectedInternalPath($resolvedAncestor)) {
            throw new \RuntimeException('Access to protected PapiHost internal path is blocked.');
        }

        return $candidate;
    }

    public function isBlockedSegment(string $segment): bool
    {
        return in_array(strtolower($segment), self::BLOCKED_SEGMENTS, true);
    }

    /**
     * Prevents managed-site operations from touching confidential PapiHost directories
     * (config/, storage/, src/, bin/, bootstrap.php, data_dir, backup_dir) even when
     * site_root points to a parent folder.
     */
    public function isProtectedInternalPath(string $absolutePath): bool
    {
        $normalized = $this->normalizeComparablePath($absolutePath);
        foreach ($this->getProtectedInternalPaths() as $protected) {
            if ($normalized === $protected || str_starts_with($normalized, $protected . '/')) {
                return true;
            }
        }
        return false;
    }

    /**
     * @return string[]
     */
    private function getProtectedInternalPaths(): array
    {
        $pluginsCfg = is_array($this->config['plugins'] ?? null) ? $this->config['plugins'] : [];
        $candidates = [
            (string) ($this->config['data_dir'] ?? ''),
            (string) ($this->config['backup_dir'] ?? ''),
            (string) ($this->config['workspaces_dir'] ?? ''),
            (string) ($pluginsCfg['storage_dir'] ?? ''),
        ];

        if (defined('PAPIHOST_ROOT')) {
            $root = (string) PAPIHOST_ROOT;
            $candidates[] = $root . DIRECTORY_SEPARATOR . 'config';
            $candidates[] = $root . DIRECTORY_SEPARATOR . 'storage';
            $candidates[] = $root . DIRECTORY_SEPARATOR . 'src';
            $candidates[] = $root . DIRECTORY_SEPARATOR . 'bin';
            $candidates[] = $root . DIRECTORY_SEPARATOR . 'bootstrap.php';
        }

        $resolved = [];
        foreach ($candidates as $path) {
            if ($path === '') {
                continue;
            }
            $real = realpath($path);
            $resolved[] = $this->normalizeComparablePath($real !== false ? $real : $path);
        }

        return array_values(array_unique($resolved));
    }

    private function normalizeComparablePath(string $path): string
    {
        $real = realpath($path);
        $target = $real !== false ? $real : $path;
        return rtrim(str_replace('\\', '/', $target), '/');
    }

    public function isReadOnly(): bool
    {
        return (bool) ($this->config['read_only'] ?? false);
    }

    public function getSiteRoot(): string
    {
        $realRoot = realpath((string) $this->config['site_root']);
        return $realRoot !== false ? rtrim($realRoot, DIRECTORY_SEPARATOR) : (string) $this->config['site_root'];
    }

    public function writeAuditLog(string $action, string $status, array $meta = []): void
    {
        $logFile = rtrim((string) $this->config['data_dir'], DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'audit.log';
        $entry = json_encode([
            'ts' => gmdate('c'),
            'ip' => $_SERVER['REMOTE_ADDR'] ?? 'cli',
            'action' => $action,
            'status' => $status,
            'meta' => $meta,
        ], JSON_UNESCAPED_SLASHES);

        if ($entry !== false) {
            @file_put_contents($logFile, $entry . "\n", FILE_APPEND | LOCK_EX);
        }
    }

    private function getHeader(string $name): string
    {
        $serverKey = 'HTTP_' . strtoupper(str_replace('-', '_', $name));
        if (isset($_SERVER[$serverKey])) {
            return trim((string) $_SERVER[$serverKey]);
        }
        if (function_exists('getallheaders')) {
            $headers = getallheaders();
            if (is_array($headers)) {
                foreach ($headers as $k => $v) {
                    if (strcasecmp((string) $k, $name) === 0) {
                        return trim((string) $v);
                    }
                }
            }
        }
        return '';
    }

    private function consumeNonce(string $nonce, int $now, int $tolerance): bool
    {
        $file = rtrim((string) $this->config['data_dir'], DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'nonces.json';
        $fp = @fopen($file, 'c+');
        if ($fp === false) {
            return true;
        }

        flock($fp, LOCK_EX);
        $raw = stream_get_contents($fp);
        $nonces = is_string($raw) && $raw !== '' ? json_decode($raw, true) : [];
        if (!is_array($nonces)) {
            $nonces = [];
        }

        // Prune expired nonces
        $cutoff = $now - ($tolerance * 2);
        foreach ($nonces as $k => $ts) {
            if ((int) $ts < $cutoff) {
                unset($nonces[$k]);
            }
        }

        if (isset($nonces[$nonce])) {
            flock($fp, LOCK_UN);
            fclose($fp);
            return false;
        }

        $nonces[$nonce] = $now;
        ftruncate($fp, 0);
        rewind($fp);
        fwrite($fp, (string) json_encode($nonces));
        flock($fp, LOCK_UN);
        fclose($fp);
        return true;
    }

    private function checkRateLimit(string $key, int $now): bool
    {
        $limit = max(10, (int) ($this->config['rate_limit_per_min'] ?? 120));
        $bucket = hash('sha256', $key) . '_' . intdiv($now, 60);
        $file = rtrim((string) $this->config['data_dir'], DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'ratelimit.json';

        $fp = @fopen($file, 'c+');
        if ($fp === false) {
            return true;
        }

        flock($fp, LOCK_EX);
        $raw = stream_get_contents($fp);
        $data = is_string($raw) && $raw !== '' ? json_decode($raw, true) : [];
        if (!is_array($data)) {
            $data = [];
        }

        $currentMinute = intdiv($now, 60);
        foreach ($data as $k => $entry) {
            if (!is_array($entry) || (int) ($entry['min'] ?? 0) < $currentMinute - 1) {
                unset($data[$k]);
            }
        }

        $count = (int) ($data[$bucket]['count'] ?? 0) + 1;
        $data[$bucket] = ['min' => $currentMinute, 'count' => $count];

        ftruncate($fp, 0);
        rewind($fp);
        fwrite($fp, (string) json_encode($data));
        flock($fp, LOCK_UN);
        fclose($fp);

        return $count <= $limit;
    }
}
