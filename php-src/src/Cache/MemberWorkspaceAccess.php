<?php
declare(strict_types=1);

namespace PapiHost\Cache;

/**
 * Workspace authorization gate aligned with PapiHost's config/auth conventions.
 *
 * Supports:
 * - `Authorization: Bearer <token>` matching:
 *   1. Optional `PAPIHOST_MCP_TOKEN` environment variable (admin scope)
 *   2. `$config['mcp']['token']` (admin scope)
 *   3. `$config['mcp']['tokens']` entries (`scope === 'admin'` or `scope === 'member'`
 *      pinned to matching `member_id`), compared in constant time via `hash_equals()`
 *   4. Optional dynamic SQLite `mcp_tokens` stored in `$config['data_dir']/members.sqlite`
 *      when present on disk (enforcing revocation, expiration, and active member status)
 * - Optional PHP session check (`$_SESSION['papihost_member_id']`) when no
 *   `Authorization` header is provided.
 *
 * Guarantees `session_write_close()` is invoked before returning on every code path
 * so parallel browser asset requests never block on PHP session file locks.
 */
final class MemberWorkspaceAccess implements WorkspaceAccessInterface
{
    private const MEMBER_ID_REGEX = '/^[a-z0-9][a-z0-9_-]{1,47}$/D';
    private const CONTROL_CHAR_REGEX = '/[\x00-\x1F\x7F]/';
    private const MIN_TOKEN_LENGTH = 16;

    /** @var array<string, mixed> */
    private readonly array $config;

    /** @var array<string, mixed>|null */
    private readonly ?array $server;

    private readonly bool $allowSessionAuth;
    private readonly bool $autoStartSessionWhenCookiePresent;
    private readonly bool $allowEnvToken;

    /**
     * @param array<string, mixed> $config PapiHost configuration array (with optional 'mcp', 'allowed_ips', 'data_dir')
     * @param array<string, mixed>|null $server Optional $_SERVER override for deterministic CLI testing
     * @param bool $allowSessionAuth Whether to permit PHP session-based member authentication when no Authorization header is sent
     * @param bool $autoStartSessionWhenCookiePresent Whether to start an existing PHP session when a session cookie is present (non-CLI)
     * @param bool $allowEnvToken Whether to accept PAPIHOST_MCP_TOKEN from the process environment as an admin token
     */
    public function __construct(
        array $config,
        ?array $server = null,
        bool $allowSessionAuth = true,
        bool $autoStartSessionWhenCookiePresent = true,
        bool $allowEnvToken = true
    ) {
        $this->config = $config;
        $this->server = $server;
        $this->allowSessionAuth = $allowSessionAuth;
        $this->autoStartSessionWhenCookiePresent = $autoStartSessionWhenCookiePresent;
        $this->allowEnvToken = $allowEnvToken;
    }

    /**
     * Authorizes access to `$entryPath` in `$memberId`'s workspace.
     *
     * Always calls `session_write_close()` before returning if a PHP session is active.
     */
    public function authorize(string $memberId, string $entryPath): bool
    {
        try {
            $cleanMemberId = self::normalizeMemberId($memberId);
            if ($cleanMemberId === null) {
                return false;
            }

            // Fail closed on traversal, null bytes, control chars, or empty entry paths
            try {
                SafePath::normalizeZipEntry($entryPath);
            } catch (CacheSecurityException) {
                return false;
            }

            $srv = $this->server ?? $_SERVER;

            // Enforce optional IP allowlist when explicitly configured
            if (!$this->isClientIpAllowed($srv)) {
                return false;
            }

            // If an Authorization header is present, authenticate exclusively via Bearer token
            // (do not silently fall back to ambient session cookies on invalid tokens)
            $rawAuthHeader = self::extractRawAuthorizationHeader($srv, $this->server === null);
            if ($rawAuthHeader !== '') {
                $bearer = self::parseBearerHeader($rawAuthHeader);
                if ($bearer === '') {
                    return false;
                }

                return $this->isTokenAuthorizedForMember($bearer, $cleanMemberId);
            }

            // Otherwise, evaluate optional PHP session authentication
            if (!$this->allowSessionAuth) {
                return false;
            }

            return $this->isSessionAuthorizedForMember($cleanMemberId);
        } finally {
            $this->closeActiveSession();
        }
    }

    /**
     * Verifies whether a raw Bearer token authorizes access to `$memberId`'s workspace.
     *
     * Checks configured static tokens (`PAPIHOST_MCP_TOKEN`, `mcp.token`, `mcp.tokens`)
     * via constant-time `hash_equals()`, then optionally verifies dynamic SQLite tokens
     * in `data_dir/members.sqlite` if the database already exists.
     */
    public function isTokenAuthorizedForMember(string $bearerToken, string $memberId): bool
    {
        $cleanMemberId = self::normalizeMemberId($memberId);
        if ($cleanMemberId === null) {
            return false;
        }

        $candidate = trim($bearerToken);
        if (!self::isUsableToken($candidate)) {
            return false;
        }

        $mcpConfig = is_array($this->config['mcp'] ?? null) ? $this->config['mcp'] : [];
        if (array_key_exists('enabled', $mcpConfig) && $mcpConfig['enabled'] === false) {
            return false;
        }

        // 1. Check static config / environment tokens using constant-time hash_equals()
        $configuredTokens = $this->collectConfiguredTokens($mcpConfig);
        $matchedEntry = null;
        foreach ($configuredTokens as $entry) {
            if (hash_equals($entry['token'], $candidate)) {
                $matchedEntry = $entry;
                // Continue scanning all entries to reduce timing variance across token list length
            }
        }

        if ($matchedEntry !== null) {
            if ($matchedEntry['scope'] === 'admin') {
                return true;
            }

            if ($matchedEntry['scope'] === 'member' && $matchedEntry['member_id'] !== null) {
                return hash_equals($matchedEntry['member_id'], $cleanMemberId);
            }

            return false;
        }

        // 2. Optional read-only check against dynamic SQLite mcp_tokens (when members.sqlite exists)
        return $this->checkDynamicSqliteToken($candidate, $cleanMemberId);
    }

    /**
     * Extracts a Bearer token from HTTP Authorization headers (including IONOS
     * Apache CGI/FastCGI `REDIRECT_HTTP_AUTHORIZATION`).
     *
     * @param array<string, mixed>|null $server Optional $_SERVER array override.
     */
    public static function extractBearerToken(?array $server = null): string
    {
        $srv = $server ?? $_SERVER;
        $rawHeader = self::extractRawAuthorizationHeader($srv, $server === null);
        if ($rawHeader === '') {
            return '';
        }

        return self::parseBearerHeader($rawHeader);
    }

    /**
     * @param array<string, mixed> $mcpConfig
     * @return array<int, array{token: string, scope: string, member_id: ?string}>
     */
    private function collectConfiguredTokens(array $mcpConfig): array
    {
        $entries = [];

        if ($this->allowEnvToken) {
            $envToken = getenv('PAPIHOST_MCP_TOKEN');
            if (is_string($envToken)) {
                $trimmed = trim($envToken);
                if (self::isUsableToken($trimmed)) {
                    $entries[] = [
                        'token' => $trimmed,
                        'scope' => 'admin',
                        'member_id' => null,
                    ];
                }
            }
        }

        $primary = $mcpConfig['token'] ?? null;
        if (is_string($primary)) {
            $trimmed = trim($primary);
            if (self::isUsableToken($trimmed)) {
                $entries[] = [
                    'token' => $trimmed,
                    'scope' => 'admin',
                    'member_id' => null,
                ];
            }
        }

        $tokenList = $mcpConfig['tokens'] ?? [];
        if (is_array($tokenList)) {
            foreach ($tokenList as $item) {
                if (is_string($item)) {
                    $trimmed = trim($item);
                    if (self::isUsableToken($trimmed)) {
                        $entries[] = [
                            'token' => $trimmed,
                            'scope' => 'admin',
                            'member_id' => null,
                        ];
                    }
                    continue;
                }

                if (!is_array($item)) {
                    continue;
                }

                $rawToken = $item['token'] ?? null;
                if (!is_string($rawToken)) {
                    continue;
                }
                $trimmed = trim($rawToken);
                if (!self::isUsableToken($trimmed)) {
                    continue;
                }

                $scope = strtolower(trim((string) ($item['scope'] ?? 'admin')));
                if ($scope === 'admin' || $scope === 'root_admin') {
                    $entries[] = [
                        'token' => $trimmed,
                        'scope' => 'admin',
                        'member_id' => null,
                    ];
                } elseif ($scope === 'member') {
                    $tokenMemberId = self::normalizeMemberId((string) ($item['member_id'] ?? ''));
                    if ($tokenMemberId === null) {
                        continue;
                    }
                    $entries[] = [
                        'token' => $trimmed,
                        'scope' => 'member',
                        'member_id' => $tokenMemberId,
                    ];
                }
            }
        }

        return $entries;
    }

    /**
     * Checks an already-existing SQLite `members.sqlite` database for issued MCP tokens.
     * Performs read-only verification without creating directories or modifying schema.
     */
    private function checkDynamicSqliteToken(string $bearerToken, string $cleanMemberId): bool
    {
        $dataDir = $this->config['data_dir'] ?? null;
        if (!is_string($dataDir) || trim($dataDir) === '' || !extension_loaded('pdo_sqlite')) {
            return false;
        }

        $dbPath = rtrim(trim($dataDir), '/\\') . DIRECTORY_SEPARATOR . 'members.sqlite';
        if (!is_file($dbPath) || is_link($dbPath) || !is_readable($dbPath)) {
            return false;
        }

        try {
            $pdo = new \PDO('sqlite:' . $dbPath, null, null, [
                \PDO::ATTR_ERRMODE => \PDO::ERRMODE_EXCEPTION,
                \PDO::ATTR_DEFAULT_FETCH_MODE => \PDO::FETCH_ASSOC,
                \PDO::ATTR_EMULATE_PREPARES => false,
                \PDO::ATTR_TIMEOUT => 3,
            ]);
            $pdo->exec('PRAGMA busy_timeout = 3000');
            $pdo->exec('PRAGMA query_only = ON');

            $incomingHash = hash('sha256', $bearerToken);
            $stmt = $pdo->prepare(
                'SELECT member_id, token_hash, scope, expires_at, revoked_at '
                . 'FROM mcp_tokens WHERE token_hash = :token_hash LIMIT 1'
            );
            $stmt->bindValue(':token_hash', $incomingHash, \PDO::PARAM_STR);
            $stmt->execute();

            $row = $stmt->fetch();
            if (!is_array($row) || !hash_equals((string) ($row['token_hash'] ?? ''), $incomingHash)) {
                return false;
            }

            // Reject revoked tokens
            if (is_string($row['revoked_at'] ?? null) && $row['revoked_at'] !== '') {
                return false;
            }

            // Reject expired tokens
            $now = time();
            $expiresAt = is_string($row['expires_at'] ?? null) && $row['expires_at'] !== ''
                ? $row['expires_at']
                : null;
            if ($expiresAt !== null) {
                $expTs = strtotime($expiresAt);
                if ($expTs === false || $now >= $expTs) {
                    return false;
                }
            }

            $scope = strtolower(trim((string) ($row['scope'] ?? 'member')));
            $tokenMemberId = is_string($row['member_id'] ?? null) && $row['member_id'] !== ''
                ? self::normalizeMemberId($row['member_id'])
                : null;

            // Verify associated member account is still active (and admin role unexpired if delegated)
            if ($tokenMemberId !== null) {
                $mStmt = $pdo->prepare(
                    'SELECT id, role, role_expires_at, status FROM members WHERE id = :id LIMIT 1'
                );
                $mStmt->bindValue(':id', $tokenMemberId, \PDO::PARAM_STR);
                $mStmt->execute();
                $member = $mStmt->fetch();

                if (!is_array($member) || strtolower((string) ($member['status'] ?? '')) !== 'active') {
                    return false;
                }

                if ($scope === 'admin') {
                    if (strtolower((string) ($member['role'] ?? '')) !== 'admin') {
                        return false;
                    }
                    $roleExp = is_string($member['role_expires_at'] ?? null) && $member['role_expires_at'] !== ''
                        ? $member['role_expires_at']
                        : null;
                    if ($roleExp !== null) {
                        $roleExpTs = strtotime($roleExp);
                        if ($roleExpTs === false || $now >= $roleExpTs) {
                            return false;
                        }
                    }
                    return true;
                }

                if ($scope === 'member') {
                    return hash_equals($tokenMemberId, $cleanMemberId);
                }

                return false;
            }

            // Standalone non-member admin token
            return $scope === 'admin';
        } catch (\Throwable) {
            return false;
        }
    }

    private function isSessionAuthorizedForMember(string $cleanMemberId): bool
    {
        $sessionStatus = session_status();

        if ($sessionStatus === PHP_SESSION_NONE && $this->autoStartSessionWhenCookiePresent && PHP_SAPI !== 'cli') {
            $sessionName = session_name();
            if (
                is_string($sessionName)
                && $sessionName !== ''
                && isset($_COOKIE[$sessionName])
                && is_string($_COOKIE[$sessionName])
                && trim($_COOKIE[$sessionName]) !== ''
                && !headers_sent()
            ) {
                @session_start([
                    'use_strict_mode' => true,
                    'cache_limiter' => '',
                ]);
                $sessionStatus = session_status();
            }
        }

        // Only trust $_SESSION when a session is active (or in CLI unit tests where $_SESSION is populated directly)
        $canReadSession = ($sessionStatus === PHP_SESSION_ACTIVE)
            || (PHP_SAPI === 'cli' && isset($_SESSION) && is_array($_SESSION));

        if (!$canReadSession || !isset($_SESSION['papihost_member_id']) || !is_string($_SESSION['papihost_member_id'])) {
            return false;
        }

        $sessionMemberId = self::normalizeMemberId($_SESSION['papihost_member_id']);
        if ($sessionMemberId === null) {
            return false;
        }

        return hash_equals($sessionMemberId, $cleanMemberId);
    }

    /**
     * Releases any active PHP session lock immediately so parallel asset requests
     * are never serialized behind ZIP extraction or chunked file streaming.
     */
    private function closeActiveSession(): void
    {
        if (session_status() === PHP_SESSION_ACTIVE) {
            @session_write_close();
        }
    }

    /**
     * @param array<string, mixed> $server
     */
    private function isClientIpAllowed(array $server): bool
    {
        $allowedIps = $this->config['allowed_ips'] ?? [];
        if (!is_array($allowedIps) || count($allowedIps) === 0) {
            return true;
        }

        $remoteIp = trim((string) ($server['REMOTE_ADDR'] ?? ''));
        if ($remoteIp === '') {
            return false;
        }

        return in_array($remoteIp, $allowedIps, true);
    }

    /**
     * @param array<string, mixed> $server
     */
    private static function extractRawAuthorizationHeader(array $server, bool $allowGetAllHeaders): string
    {
        if (isset($server['HTTP_AUTHORIZATION']) && is_string($server['HTTP_AUTHORIZATION'])) {
            $val = trim($server['HTTP_AUTHORIZATION']);
            if ($val !== '') {
                return $val;
            }
        }

        if (isset($server['REDIRECT_HTTP_AUTHORIZATION']) && is_string($server['REDIRECT_HTTP_AUTHORIZATION'])) {
            $val = trim($server['REDIRECT_HTTP_AUTHORIZATION']);
            if ($val !== '') {
                return $val;
            }
        }

        if ($allowGetAllHeaders && function_exists('getallheaders')) {
            $headers = getallheaders();
            if (is_array($headers)) {
                foreach ($headers as $name => $value) {
                    if (is_string($name) && strcasecmp($name, 'Authorization') === 0 && is_string($value)) {
                        $trimmed = trim($value);
                        if ($trimmed !== '') {
                            return $trimmed;
                        }
                    }
                }
            }
        }

        return '';
    }

    private static function parseBearerHeader(string $header): string
    {
        if (preg_match('/^Bearer\s+(.+)$/i', $header, $matches) === 1) {
            return trim($matches[1]);
        }

        return '';
    }

    private static function isUsableToken(string $token): bool
    {
        if ($token === '' || strlen($token) < self::MIN_TOKEN_LENGTH) {
            return false;
        }

        if (str_starts_with($token, 'REPLACE_WITH_')) {
            return false;
        }

        if (preg_match(self::CONTROL_CHAR_REGEX, $token) === 1) {
            return false;
        }

        return true;
    }

    private static function normalizeMemberId(string $memberId): ?string
    {
        $clean = strtolower(trim($memberId));
        if (preg_match(self::MEMBER_ID_REGEX, $clean) !== 1) {
            return null;
        }

        return $clean;
    }
}
