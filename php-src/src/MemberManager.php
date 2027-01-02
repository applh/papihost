<?php
declare(strict_types=1);

namespace PapiHost;

use PapiHost\Core\AgentConfig;
use PapiHost\Core\SqliteConnectionFactory;
use PDO;

/**
 * SQLite-backed member registry stored strictly outside public/ in storage/data/members.sqlite.
 * Coordinates member lifecycle, workspace storage quotas, and isolated workspace provisioning.
 */
final class MemberManager
{
    public const DEFAULT_QUOTA_BYTES = 26214400; // 25 MB
    public const MIN_QUOTA_BYTES = 1048576; // 1 MB
    public const MAX_QUOTA_BYTES = 262144000; // 250 MB

    /** @var array<string, mixed> */
    private array $config;
    private Security $security;
    private ?PDO $pdo = null;

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(Security $security, array $config)
    {
        $this->security = $security;
        $this->config = $config;
    }

    private function connect(): PDO
    {
        if ($this->pdo instanceof PDO) {
            return $this->pdo;
        }

        $dataDir = AgentConfig::dataDir($this->config);
        $this->security->ensureDirectory($dataDir);
        $dbPath = $dataDir . DIRECTORY_SEPARATOR . 'members.sqlite';

        $pdo = SqliteConnectionFactory::open(
            $dbPath,
            'DELETE',
            5000,
            'NORMAL',
            0640,
            'PHP extension pdo_sqlite is required for member management.'
        );
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS members (
                id TEXT PRIMARY KEY,
                email TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT \'member\',
                role_expires_at TEXT NULL,
                status TEXT NOT NULL DEFAULT \'active\',
                quota_bytes INTEGER NOT NULL DEFAULT 26214400,
                metadata_json TEXT NOT NULL DEFAULT \'{}\',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )'
        );
        $this->ensureMemberSchemaMigrations($pdo);
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_members_status ON members (status)');
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_members_email ON members (email)');

        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS mcp_tokens (
                id TEXT PRIMARY KEY,
                member_id TEXT NULL,
                label TEXT NOT NULL,
                token_prefix TEXT NOT NULL,
                token_hash TEXT NOT NULL UNIQUE,
                scope TEXT NOT NULL DEFAULT \'member\',
                allow_email INTEGER NOT NULL DEFAULT 0,
                expires_at TEXT NULL,
                revoked_at TEXT NULL,
                last_used_at TEXT NULL,
                created_by TEXT NOT NULL DEFAULT \'root_admin\',
                created_at TEXT NOT NULL
            )'
        );
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_mcp_tokens_member ON mcp_tokens (member_id)');
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_mcp_tokens_hash ON mcp_tokens (token_hash)');
        SqliteConnectionFactory::ensureColumns($pdo, 'mcp_tokens', [
            'policy_json' => 'TEXT NULL',
        ]);

        $this->pdo = $pdo;
        return $this->pdo;
    }

    private function ensureMemberSchemaMigrations(PDO $pdo): void
    {
        SqliteConnectionFactory::ensureColumns($pdo, 'members', [
            'role_expires_at' => 'TEXT NULL',
        ]);
    }

    /**
     * @return array<string, mixed>
     */
    public function listMembers(string $search = '', string $status = '', ?WorkspaceManager $workspaces = null): array
    {
        $pdo = $this->connect();
        $clauses = [];
        $params = [];

        $trimmedSearch = trim($search);
        if ($trimmedSearch !== '') {
            $clauses[] = '(id LIKE ? OR name LIKE ? OR email LIKE ?)';
            $like = '%' . $trimmedSearch . '%';
            $params[] = $like;
            $params[] = $like;
            $params[] = $like;
        }

        $trimmedStatus = strtolower(trim($status));
        if ($trimmedStatus === 'active' || $trimmedStatus === 'suspended') {
            $clauses[] = 'status = ?';
            $params[] = $trimmedStatus;
        }

        $sql = 'SELECT id, email, name, role, role_expires_at, status, quota_bytes, metadata_json, created_at, updated_at FROM members';
        if (count($clauses) > 0) {
            $sql .= ' WHERE ' . implode(' AND ', $clauses);
        }
        $sql .= ' ORDER BY created_at DESC LIMIT 250';

        $stmt = $pdo->prepare($sql);
        $stmt->execute($params);
        $rows = $stmt->fetchAll();

        $members = [];
        foreach ($rows as $row) {
            $item = $this->formatMemberRow($row);
            if ($workspaces !== null) {
                $item['workspace'] = $workspaces->getUsageMetrics((string) $item['id'], (int) $item['quota_bytes']);
            }
            $members[] = $item;
        }

        return [
            'count' => count($members),
            'members' => $members,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function getMember(string $memberId, ?WorkspaceManager $workspaces = null): array
    {
        $row = $this->findMemberRow($memberId);
        if ($row === null) {
            throw new \InvalidArgumentException('Member not found: ' . $memberId);
        }

        $member = $this->formatMemberRow($row);
        if ($workspaces !== null) {
            $member['workspace'] = $workspaces->getWorkspaceStatus((string) $member['id'], (int) $member['quota_bytes']);
        }
        return $member;
    }

    /**
     * @return array<string, mixed>
     */
    public function assertActiveMember(string $memberId): array
    {
        $row = $this->findMemberRow($memberId);
        if ($row === null) {
            throw new \InvalidArgumentException('Member not found: ' . $memberId);
        }
        $member = $this->formatMemberRow($row);
        if ($member['status'] !== 'active') {
            throw new \RuntimeException('Member "' . $member['id'] . '" is currently suspended.');
        }
        return $member;
    }

    /**
     * @param array<string, mixed> $input
     * @return array<string, mixed>
     */
    public function createMember(array $input, WorkspaceManager $workspaces): array
    {
        $this->assertWritable();

        $email = $this->validateEmail((string) ($input['email'] ?? ''));
        $name = $this->sanitizeName((string) ($input['name'] ?? ''));
        if (mb_strlen($name, 'UTF-8') < 2) {
            throw new \InvalidArgumentException('Member name must be at least 2 characters.');
        }

        $rawId = trim((string) ($input['id'] ?? $input['slug'] ?? ''));
        $memberId = $rawId !== '' ? $this->validateMemberId($rawId) : 'mbr_' . bin2hex(random_bytes(5));

        $role = strtolower(trim((string) ($input['role'] ?? 'member')));
        if (!in_array($role, ['member', 'admin'], true)) {
            throw new \InvalidArgumentException('Role must be "member" or "admin".');
        }

        $roleExpiresAt = null;
        if ($role === 'admin') {
            $roleExpiresAt = $this->parseOptionalExpiration(
                $input['role_expires_at'] ?? null,
                $input['admin_expires_in_hours'] ?? $input['expires_in_hours'] ?? null,
                $input['admin_expires_in_days'] ?? $input['expires_in_days'] ?? null
            );
        }

        $status = strtolower(trim((string) ($input['status'] ?? 'active')));
        if (!in_array($status, ['active', 'suspended'], true)) {
            throw new \InvalidArgumentException('Status must be "active" or "suspended".');
        }

        $quotaBytes = $this->resolveQuotaBytes($input['quota_bytes'] ?? $input['quota_mb'] ?? null, isset($input['quota_mb']) && !isset($input['quota_bytes']));
        $metadata = $this->encodeMetadata($input['metadata'] ?? []);
        $now = gmdate('c');

        $pdo = $this->connect();
        try {
            $stmt = $pdo->prepare(
                'INSERT INTO members (id, email, name, role, role_expires_at, status, quota_bytes, metadata_json, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            );
            $stmt->execute([$memberId, $email, $name, $role, $roleExpiresAt, $status, $quotaBytes, $metadata, $now, $now]);
        } catch (\PDOException $e) {
            if (str_contains($e->getMessage(), 'UNIQUE')) {
                throw new \InvalidArgumentException('A member with that ID or email already exists.');
            }
            throw $e;
        }

        // Provision isolated virtual workspace (default main.sqlite + empty workspace.zip)
        $workspaces->provisionWorkspace($memberId);

        return $this->getMember($memberId, $workspaces);
    }

    /**
     * @param array<string, mixed> $input
     * @return array<string, mixed>
     */
    public function updateMember(string $memberId, array $input, ?WorkspaceManager $workspaces = null): array
    {
        $this->assertWritable();
        $id = $this->validateMemberId($memberId);
        $existing = $this->findMemberRow($id);
        if ($existing === null) {
            throw new \InvalidArgumentException('Member not found: ' . $id);
        }

        $updates = [];
        $params = [];
        $revokeAdminTokens = false;
        $nextRole = (string) $existing['role'];

        if (array_key_exists('name', $input)) {
            $name = $this->sanitizeName((string) $input['name']);
            if (mb_strlen($name, 'UTF-8') < 2) {
                throw new \InvalidArgumentException('Member name must be at least 2 characters.');
            }
            $updates[] = 'name = ?';
            $params[] = $name;
        }

        if (array_key_exists('email', $input)) {
            $email = $this->validateEmail((string) $input['email']);
            $updates[] = 'email = ?';
            $params[] = $email;
        }

        if (array_key_exists('role', $input)) {
            $role = strtolower(trim((string) $input['role']));
            if (!in_array($role, ['member', 'admin'], true)) {
                throw new \InvalidArgumentException('Role must be "member" or "admin".');
            }
            $nextRole = $role;
            $updates[] = 'role = ?';
            $params[] = $role;
            if ($role === 'member') {
                $updates[] = 'role_expires_at = ?';
                $params[] = null;
                $revokeAdminTokens = true;
            }
        }

        $hasExpiryInput =
            array_key_exists('role_expires_at', $input) ||
            array_key_exists('admin_expires_in_hours', $input) ||
            array_key_exists('admin_expires_in_days', $input) ||
            array_key_exists('expires_in_hours', $input) ||
            array_key_exists('expires_in_days', $input);

        if ($hasExpiryInput && $nextRole === 'admin') {
            $roleExpiresAt = $this->parseOptionalExpiration(
                $input['role_expires_at'] ?? null,
                $input['admin_expires_in_hours'] ?? $input['expires_in_hours'] ?? null,
                $input['admin_expires_in_days'] ?? $input['expires_in_days'] ?? null
            );
            $updates[] = 'role_expires_at = ?';
            $params[] = $roleExpiresAt;
        }

        if (array_key_exists('status', $input)) {
            $status = strtolower(trim((string) $input['status']));
            if (!in_array($status, ['active', 'suspended'], true)) {
                throw new \InvalidArgumentException('Status must be "active" or "suspended".');
            }
            $updates[] = 'status = ?';
            $params[] = $status;
        }

        if (array_key_exists('quota_bytes', $input) || array_key_exists('quota_mb', $input)) {
            $quotaBytes = $this->resolveQuotaBytes(
                $input['quota_bytes'] ?? $input['quota_mb'],
                array_key_exists('quota_mb', $input) && !array_key_exists('quota_bytes', $input)
            );
            $updates[] = 'quota_bytes = ?';
            $params[] = $quotaBytes;
        }

        if (array_key_exists('metadata', $input)) {
            $updates[] = 'metadata_json = ?';
            $params[] = $this->encodeMetadata($input['metadata']);
        }

        if (count($updates) === 0) {
            throw new \InvalidArgumentException('No updatable fields provided.');
        }

        $updates[] = 'updated_at = ?';
        $params[] = gmdate('c');
        $params[] = $id;

        $pdo = $this->connect();
        try {
            $stmt = $pdo->prepare('UPDATE members SET ' . implode(', ', $updates) . ' WHERE id = ?');
            $stmt->execute($params);
        } catch (\PDOException $e) {
            if (str_contains($e->getMessage(), 'UNIQUE')) {
                throw new \InvalidArgumentException('Another member already uses that email address.');
            }
            throw $e;
        }

        if ($revokeAdminTokens) {
            $this->revokeMemberAdminTokens($id);
        }

        return $this->getMember($id, $workspaces);
    }

    /**
     * Grants a member the admin role with an optional expiration date/duration.
     *
     * @param array<string, mixed> $input
     * @return array<string, mixed>
     */
    public function grantAdminRole(string $memberId, array $input, ?WorkspaceManager $workspaces = null): array
    {
        $this->assertWritable();
        $member = $this->assertActiveMember($memberId);
        $id = (string) $member['id'];

        $roleExpiresAt = $this->parseOptionalExpiration(
            $input['role_expires_at'] ?? $input['expires_at'] ?? null,
            $input['expires_in_hours'] ?? $input['admin_expires_in_hours'] ?? null,
            $input['expires_in_days'] ?? $input['admin_expires_in_days'] ?? null
        );

        $pdo = $this->connect();
        $stmt = $pdo->prepare('UPDATE members SET role = ?, role_expires_at = ?, updated_at = ? WHERE id = ?');
        $stmt->execute(['admin', $roleExpiresAt, gmdate('c'), $id]);

        $this->security->writeAuditLog('members.grant_admin', 'ok', [
            'member_id' => $id,
            'role_expires_at' => $roleExpiresAt,
            'reason' => is_string($input['reason'] ?? null) ? mb_substr(trim($input['reason']), 0, 200, 'UTF-8') : '',
        ]);

        return $this->getMember($id, $workspaces);
    }

    /**
     * Revokes a member's admin role immediately and invalidates their active admin-scoped MCP tokens.
     *
     * @return array<string, mixed>
     */
    public function revokeAdminRole(string $memberId, ?WorkspaceManager $workspaces = null): array
    {
        $this->assertWritable();
        $id = $this->validateMemberId($memberId);
        $existing = $this->findMemberRow($id);
        if ($existing === null) {
            throw new \InvalidArgumentException('Member not found: ' . $id);
        }

        $pdo = $this->connect();
        $stmt = $pdo->prepare('UPDATE members SET role = ?, role_expires_at = NULL, updated_at = ? WHERE id = ?');
        $stmt->execute(['member', gmdate('c'), $id]);

        $revokedTokens = $this->revokeMemberAdminTokens($id);

        $this->security->writeAuditLog('members.revoke_admin', 'ok', [
            'member_id' => $id,
            'revoked_admin_tokens' => $revokedTokens,
        ]);

        $member = $this->getMember($id, $workspaces);
        $member['revoked_admin_tokens'] = $revokedTokens;
        return $member;
    }

    /**
     * @return array<string, mixed>
     */
    public function deleteMember(string $memberId, bool $purgeWorkspace, WorkspaceManager $workspaces): array
    {
        $this->assertWritable();
        $id = $this->validateMemberId($memberId);
        $existing = $this->findMemberRow($id);
        if ($existing === null) {
            throw new \InvalidArgumentException('Member not found: ' . $id);
        }

        $pdo = $this->connect();
        $delTokens = $pdo->prepare('DELETE FROM mcp_tokens WHERE member_id = ?');
        $delTokens->execute([$id]);

        $stmt = $pdo->prepare('DELETE FROM members WHERE id = ?');
        $stmt->execute([$id]);

        $purged = false;
        if ($purgeWorkspace) {
            $purged = $workspaces->purgeWorkspace($id);
        }

        return [
            'deleted' => true,
            'id' => $id,
            'workspace_purged' => $purged,
        ];
    }

    // --- Direct PHP MCP Token Registry (stored hashed in members.sqlite) ---

    /**
     * Lists SQLite-backed PHP MCP tokens (never returns raw token secrets).
     *
     * @return array<string, mixed>
     */
    public function listTokens(string $memberId = '', bool $includeRevoked = false): array
    {
        $pdo = $this->connect();
        $clauses = [];
        $params = [];

        if (trim($memberId) !== '') {
            $clauses[] = 'member_id = ?';
            $params[] = $this->validateMemberId($memberId);
        }
        if (!$includeRevoked) {
            $clauses[] = 'revoked_at IS NULL';
        }

        $sql = 'SELECT id, member_id, label, token_prefix, scope, allow_email, policy_json, expires_at, revoked_at, last_used_at, created_by, created_at FROM mcp_tokens';
        if (count($clauses) > 0) {
            $sql .= ' WHERE ' . implode(' AND ', $clauses);
        }
        $sql .= ' ORDER BY created_at DESC LIMIT 200';

        $stmt = $pdo->prepare($sql);
        $stmt->execute($params);
        $rows = $stmt->fetchAll();

        $now = time();
        $tokens = [];
        foreach ($rows as $row) {
            $tokens[] = $this->formatTokenRow($row, $now);
        }

        return [
            'count' => count($tokens),
            'tokens' => $tokens,
        ];
    }

    /**
     * Creates a hashed MCP Bearer token stored directly on the PHP server.
     * Returns the raw token ONCE; only its SHA-256 hash is persisted.
     *
     * @param array<string, mixed> $input
     * @return array<string, mixed>
     */
    public function createToken(array $input, string $createdBy = 'root_admin'): array
    {
        $this->assertWritable();

        $scope = strtolower(trim((string) ($input['scope'] ?? 'member')));
        if (!in_array($scope, ['member', 'admin', 'ci_ingest'], true)) {
            throw new \InvalidArgumentException('Token scope must be "member", "admin", or "ci_ingest".');
        }

        $rawMemberId = trim((string) ($input['member_id'] ?? ''));
        $member = null;
        if ($scope === 'member') {
            if ($rawMemberId === '') {
                throw new \InvalidArgumentException('member_id is required for member-scoped MCP tokens.');
            }
            $member = $this->assertActiveMember($rawMemberId);
        } elseif ($scope === 'admin' && $rawMemberId !== '') {
            $member = $this->assertActiveMember($rawMemberId);
            if (($member['effective_role'] ?? 'member') !== 'admin') {
                throw new \InvalidArgumentException(
                    'Member "' . $member['id'] . '" does not currently have an active admin role. Grant admin role first.'
                );
            }
        } elseif ($scope === 'ci_ingest' && $rawMemberId !== '') {
            $member = $this->assertActiveMember($rawMemberId);
        }

        $label = $this->sanitizeName((string) ($input['label'] ?? ''));
        if ($label === '') {
            if ($scope === 'ci_ingest') {
                $label = $member !== null ? ($member['name'] . ' CI Ingest') : 'CI Status Ingest';
            } else {
                $label = $member !== null ? ($scope === 'admin' ? $member['name'] . ' (Admin MCP)' : $member['name'] . ' MCP') : 'Host Admin MCP';
            }
        }
        $label = mb_substr($label, 0, 80, 'UTF-8');

        $allowEmail = $scope === 'admin' ? true : ($scope === 'ci_ingest' ? false : (bool) ($input['allow_email'] ?? false));

        $expiresAt = $this->parseOptionalExpiration(
            $input['expires_at'] ?? null,
            $input['expires_in_hours'] ?? null,
            $input['expires_in_days'] ?? null
        );

        // Cap member-linked admin tokens so they never outlive the member's admin role expiration
        if ($scope === 'admin' && $member !== null && is_string($member['role_expires_at'] ?? null) && $member['role_expires_at'] !== '') {
            $roleExpTs = strtotime((string) $member['role_expires_at']);
            if ($roleExpTs !== false) {
                $tokExpTs = $expiresAt !== null ? strtotime($expiresAt) : false;
                if ($tokExpTs === false || $tokExpTs > $roleExpTs) {
                    $expiresAt = gmdate('c', $roleExpTs);
                }
            }
        }

        $rawToken = 'ph_mcp_' . bin2hex(random_bytes(24));
        $tokenHash = hash('sha256', $rawToken);
        $tokenId = 'ptok_' . bin2hex(random_bytes(6));
        $prefix = substr($rawToken, 0, 13) . '••••';
        $now = gmdate('c');

        $policy = McpProtocol::sanitizePolicy($input['policy'] ?? null);
        if (!empty($policy['allow_agent_upgrade']) && $scope !== 'admin') {
            throw new \InvalidArgumentException('policy.allow_agent_upgrade is only permitted on admin-scoped MCP tokens.');
        }
        $policyJson = $policy !== null ? (json_encode($policy, JSON_UNESCAPED_SLASHES) ?: null) : null;

        $pdo = $this->connect();
        $stmt = $pdo->prepare(
            'INSERT INTO mcp_tokens (id, member_id, label, token_prefix, token_hash, scope, allow_email, policy_json, expires_at, revoked_at, last_used_at, created_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)'
        );
        $stmt->execute([
            $tokenId,
            $member !== null ? (string) $member['id'] : null,
            $label,
            $prefix,
            $tokenHash,
            $scope,
            $allowEmail ? 1 : 0,
            $policyJson,
            $expiresAt,
            mb_substr(trim($createdBy) !== '' ? trim($createdBy) : 'root_admin', 0, 80, 'UTF-8'),
            $now,
        ]);

        $this->security->writeAuditLog('tokens.create', 'ok', [
            'token_id' => $tokenId,
            'member_id' => $member !== null ? (string) $member['id'] : null,
            'scope' => $scope,
            'expires_at' => $expiresAt,
            'has_policy' => $policy !== null,
            'allow_agent_upgrade' => !empty($policy['allow_agent_upgrade']),
            'created_by' => $createdBy,
        ]);

        return [
            'id' => $tokenId,
            'member_id' => $member !== null ? (string) $member['id'] : null,
            'label' => $label,
            'prefix' => $prefix,
            'token' => $rawToken,
            'scope' => $scope,
            'allow_email' => $allowEmail,
            'policy' => $policy,
            'expires_at' => $expiresAt,
            'created_by' => $createdBy,
            'created_at' => $now,
        ];
    }

    /**
     * Revokes a SQLite MCP token by ID.
     *
     * @return array<string, mixed>
     */
    public function revokeToken(string $tokenId, ?string $requiredScope = null): array
    {
        $this->assertWritable();
        $id = trim($tokenId);
        if (!preg_match('/^[a-zA-Z0-9_-]{6,64}$/', $id)) {
            throw new \InvalidArgumentException('Invalid token_id format.');
        }

        $pdo = $this->connect();
        $stmt = $pdo->prepare('SELECT id, member_id, scope, revoked_at FROM mcp_tokens WHERE id = ?');
        $stmt->execute([$id]);
        $row = $stmt->fetch();
        if (!is_array($row)) {
            throw new \InvalidArgumentException('MCP token not found: ' . $id);
        }

        if ($requiredScope !== null && (string) $row['scope'] !== $requiredScope) {
            throw new \RuntimeException('Access denied: you may only revoke "' . $requiredScope . '"-scoped tokens.');
        }

        $now = gmdate('c');
        $upd = $pdo->prepare('UPDATE mcp_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL');
        $upd->execute([$now, $id]);

        $this->security->writeAuditLog('tokens.revoke', 'ok', [
            'token_id' => $id,
            'member_id' => $row['member_id'] ?? null,
            'scope' => $row['scope'] ?? null,
        ]);

        return [
            'revoked' => true,
            'id' => $id,
            'revoked_at' => $row['revoked_at'] ?? $now,
        ];
    }

    /**
     * Checks whether any non-revoked SQLite MCP tokens exist on this host.
     */
    public function hasActiveTokens(): bool
    {
        $dbPath = AgentConfig::dataDir($this->config) . DIRECTORY_SEPARATOR . 'members.sqlite';
        if (!file_exists($dbPath) || !extension_loaded('pdo_sqlite')) {
            return false;
        }
        try {
            $pdo = $this->connect();
            $stmt = $pdo->query("SELECT 1 FROM mcp_tokens WHERE revoked_at IS NULL AND scope != 'ci_ingest' LIMIT 1");
            return $stmt !== false && $stmt->fetchColumn() !== false;
        } catch (\Throwable) {
            return false;
        }
    }

    /**
     * Checks whether any non-revoked SQLite CI ingest tokens exist on this host.
     */
    public function hasActiveCiIngestTokens(): bool
    {
        $dbPath = AgentConfig::dataDir($this->config) . DIRECTORY_SEPARATOR . 'members.sqlite';
        if (!file_exists($dbPath) || !extension_loaded('pdo_sqlite')) {
            return false;
        }
        try {
            $pdo = $this->connect();
            $stmt = $pdo->query("SELECT 1 FROM mcp_tokens WHERE revoked_at IS NULL AND scope = 'ci_ingest' LIMIT 1");
            return $stmt !== false && $stmt->fetchColumn() !== false;
        } catch (\Throwable) {
            return false;
        }
    }

    /**
     * Verifies a dedicated non-MCP ci_ingest Bearer token using SHA-256 hash + hash_equals.
     *
     * @return array{found: bool, ok: bool, status: int, error?: string, actor?: string, token_id?: string}
     */
    public function authenticateCiIngestToken(string $rawToken): array
    {
        $dbPath = AgentConfig::dataDir($this->config) . DIRECTORY_SEPARATOR . 'members.sqlite';
        if (!file_exists($dbPath) || !extension_loaded('pdo_sqlite')) {
            return ['found' => false, 'ok' => false, 'status' => 401];
        }

        $pdo = $this->connect();
        $incomingHash = hash('sha256', $rawToken);
        $stmt = $pdo->prepare(
            "SELECT id, member_id, label, token_hash, scope, expires_at, revoked_at
             FROM mcp_tokens WHERE token_hash = ? AND scope = 'ci_ingest' LIMIT 1"
        );
        $stmt->execute([$incomingHash]);
        $row = $stmt->fetch();

        if (!is_array($row) || !hash_equals((string) $row['token_hash'], $incomingHash)) {
            return ['found' => false, 'ok' => false, 'status' => 401];
        }

        if (is_string($row['revoked_at'] ?? null) && $row['revoked_at'] !== '') {
            return ['found' => true, 'ok' => false, 'status' => 401, 'error' => 'CI ingest token has been revoked.'];
        }

        $now = time();
        $tokenExpiresAt = is_string($row['expires_at'] ?? null) && $row['expires_at'] !== '' ? $row['expires_at'] : null;
        if ($tokenExpiresAt !== null) {
            $expTs = strtotime($tokenExpiresAt);
            if ($expTs !== false && $now >= $expTs) {
                return ['found' => true, 'ok' => false, 'status' => 401, 'error' => 'CI ingest token has expired.'];
            }
        }

        try {
            $upd = $pdo->prepare('UPDATE mcp_tokens SET last_used_at = ? WHERE id = ?');
            $upd->execute([gmdate('c', $now), (string) $row['id']]);
        } catch (\Throwable) {
            // Non-fatal
        }

        return [
            'found' => true,
            'ok' => true,
            'status' => 200,
            'token_id' => (string) $row['id'],
            'actor' => 'ci_ingest:' . ((string) ($row['label'] ?? $row['id'])),
        ];
    }

    /**
     * Verifies a raw Bearer token against storage/data/members.sqlite (mcp_tokens).
     * Enforces revocation, token expiration, member active status, and admin role expiration.
     *
     * @return array{
     *   found: bool,
     *   ok: bool,
     *   status: int,
     *   error?: string,
     *   tier?: string,
     *   actor?: string,
     *   scope?: array{kind: string, member_id?: string, allow_email?: bool},
     *   token_id?: string,
     *   token_label?: string,
     *   token_expires_at?: ?string,
     *   role_expires_at?: ?string
     * }
     */
    public function authenticateMcpToken(string $rawToken): array
    {
        $dbPath = AgentConfig::dataDir($this->config) . DIRECTORY_SEPARATOR . 'members.sqlite';
        if (!file_exists($dbPath) || !extension_loaded('pdo_sqlite')) {
            return ['found' => false, 'ok' => false, 'status' => 401];
        }

        $pdo = $this->connect();
        $incomingHash = hash('sha256', $rawToken);
        $stmt = $pdo->prepare(
            'SELECT id, member_id, label, token_hash, scope, allow_email, policy_json, expires_at, revoked_at
             FROM mcp_tokens WHERE token_hash = ? LIMIT 1'
        );
        $stmt->execute([$incomingHash]);
        $row = $stmt->fetch();

        if (!is_array($row) || !hash_equals((string) $row['token_hash'], $incomingHash)) {
            return ['found' => false, 'ok' => false, 'status' => 401];
        }

        if (is_string($row['revoked_at'] ?? null) && $row['revoked_at'] !== '') {
            return [
                'found' => true,
                'ok' => false,
                'status' => 401,
                'error' => 'MCP token has been revoked.',
            ];
        }

        $now = time();
        $tokenExpiresAt = is_string($row['expires_at'] ?? null) && $row['expires_at'] !== '' ? $row['expires_at'] : null;
        if ($tokenExpiresAt !== null) {
            $expTs = strtotime($tokenExpiresAt);
            if ($expTs !== false && $now >= $expTs) {
                return [
                    'found' => true,
                    'ok' => false,
                    'status' => 401,
                    'error' => 'MCP token has expired.',
                ];
            }
        }

        $scopeKind = (string) ($row['scope'] ?? 'member');
        if ($scopeKind === 'ci_ingest') {
            return [
                'found' => true,
                'ok' => false,
                'status' => 403,
                'error' => 'CI ingest tokens are restricted strictly to /ci/ingest and cannot access /mcp.',
            ];
        }
        $memberId = is_string($row['member_id'] ?? null) && $row['member_id'] !== '' ? (string) $row['member_id'] : null;
        $allowEmail = ((int) ($row['allow_email'] ?? 0)) === 1;
        $roleExpiresAt = null;

        if ($memberId !== null) {
            $memberRow = $this->findMemberRow($memberId);
            if ($memberRow === null) {
                return [
                    'found' => true,
                    'ok' => false,
                    'status' => 401,
                    'error' => 'Member account associated with this MCP token no longer exists.',
                ];
            }
            $member = $this->formatMemberRow($memberRow);
            if ($member['status'] !== 'active') {
                return [
                    'found' => true,
                    'ok' => false,
                    'status' => 403,
                    'error' => 'Member account "' . $memberId . '" is currently suspended.',
                ];
            }

            $roleExpiresAt = is_string($member['role_expires_at'] ?? null) ? $member['role_expires_at'] : null;

            // Fail closed if an admin-scoped member token's admin role has expired or been revoked
            if ($scopeKind === 'admin' && ($member['effective_role'] ?? 'member') !== 'admin') {
                return [
                    'found' => true,
                    'ok' => false,
                    'status' => 403,
                    'error' => 'Admin role for member "' . $memberId . '" has expired or been revoked.',
                ];
            }
        } elseif ($scopeKind === 'member') {
            return [
                'found' => true,
                'ok' => false,
                'status' => 401,
                'error' => 'Malformed member-scoped MCP token.',
            ];
        }

        // Best-effort last_used_at update
        try {
            $upd = $pdo->prepare('UPDATE mcp_tokens SET last_used_at = ? WHERE id = ?');
            $upd->execute([gmdate('c', $now), (string) $row['id']]);
        } catch (\Throwable) {
            // Do not fail request on telemetry write error
        }

        $tier = $scopeKind === 'admin' ? 'admin' : 'member';
        $actor = $memberId !== null
            ? ('php-mcp-' . $tier . ':' . $memberId)
            : ('php-mcp-admin:' . (string) $row['label']);

        $scope = $tier === 'member'
            ? [
                'kind' => 'member',
                'member_id' => (string) $memberId,
                'allow_email' => $allowEmail,
            ]
            : [
                'kind' => 'admin',
                'member_id' => $memberId ?? '',
                'allow_email' => true,
            ];

        $policy = null;
        if (is_string($row['policy_json'] ?? null) && trim($row['policy_json']) !== '') {
            $decodedPolicy = json_decode((string) $row['policy_json'], true);
            $policy = McpProtocol::sanitizePolicy($decodedPolicy);
        }

        return [
            'found' => true,
            'ok' => true,
            'status' => 200,
            'tier' => $tier,
            'actor' => $actor,
            'scope' => $scope,
            'policy' => $policy,
            'token_id' => (string) $row['id'],
            'token_label' => (string) $row['label'],
            'token_expires_at' => $tokenExpiresAt,
            'role_expires_at' => $roleExpiresAt,
        ];
    }

    public function validateMemberId(string $raw): string
    {
        $id = strtolower(trim($raw));
        if (!preg_match('/^[a-z0-9][a-z0-9_-]{1,47}$/', $id)) {
            throw new \InvalidArgumentException(
                'Member ID must be 2-48 lowercase letters, digits, underscores, or hyphens (starting with a letter or digit).'
            );
        }
        return $id;
    }

    private function revokeMemberAdminTokens(string $memberId): int
    {
        $pdo = $this->connect();
        $stmt = $pdo->prepare(
            'UPDATE mcp_tokens SET revoked_at = ? WHERE member_id = ? AND scope = \'admin\' AND revoked_at IS NULL'
        );
        $stmt->execute([gmdate('c'), $memberId]);
        return $stmt->rowCount();
    }

    private function parseOptionalExpiration(mixed $expiresAt, mixed $expiresInHours, mixed $expiresInDays): ?string
    {
        $now = time();

        if ($expiresAt !== null && trim((string) $expiresAt) !== '') {
            $raw = trim((string) $expiresAt);
            $ts = strtotime($raw);
            if ($ts === false) {
                throw new \InvalidArgumentException('Invalid expiration timestamp. Provide an ISO-8601 UTC date (e.g. 2026-12-31T23:59:59Z).');
            }
            if ($ts <= $now) {
                throw new \InvalidArgumentException('Expiration timestamp must be in the future.');
            }
            return gmdate('c', $ts);
        }

        if ($expiresInHours !== null && $expiresInHours !== '') {
            $hours = is_numeric($expiresInHours) ? (float) $expiresInHours : 0.0;
            if ($hours <= 0 || $hours > 87600) {
                throw new \InvalidArgumentException('expires_in_hours must be between 1 and 87600.');
            }
            return gmdate('c', $now + (int) round($hours * 3600));
        }

        if ($expiresInDays !== null && $expiresInDays !== '') {
            $days = is_numeric($expiresInDays) ? (float) $expiresInDays : 0.0;
            if ($days <= 0 || $days > 3650) {
                throw new \InvalidArgumentException('expires_in_days must be between 1 and 3650.');
            }
            return gmdate('c', $now + (int) round($days * 86400));
        }

        return null;
    }

    /**
     * @return array<string, mixed>|null
     */
    private function findMemberRow(string $memberId): ?array
    {
        $id = $this->validateMemberId($memberId);
        $pdo = $this->connect();
        $stmt = $pdo->prepare(
            'SELECT id, email, name, role, role_expires_at, status, quota_bytes, metadata_json, created_at, updated_at FROM members WHERE id = ?'
        );
        $stmt->execute([$id]);
        $row = $stmt->fetch();
        return is_array($row) ? $row : null;
    }

    /**
     * @param array<string, mixed> $row
     * @return array<string, mixed>
     */
    private function formatMemberRow(array $row): array
    {
        $meta = json_decode((string) ($row['metadata_json'] ?? '{}'), true);
        $storedRole = (string) $row['role'];
        $roleExpiresAt = is_string($row['role_expires_at'] ?? null) && $row['role_expires_at'] !== ''
            ? (string) $row['role_expires_at']
            : null;
        $roleExpired = false;
        $effectiveRole = $storedRole;

        if ($storedRole === 'admin' && $roleExpiresAt !== null) {
            $expTs = strtotime($roleExpiresAt);
            if ($expTs !== false && time() >= $expTs) {
                $effectiveRole = 'member';
                $roleExpired = true;
            }
        }

        return [
            'id' => (string) $row['id'],
            'email' => (string) $row['email'],
            'name' => (string) $row['name'],
            'role' => $storedRole,
            'effective_role' => $effectiveRole,
            'role_expires_at' => $roleExpiresAt,
            'role_expired' => $roleExpired,
            'status' => (string) $row['status'],
            'quota_bytes' => (int) $row['quota_bytes'],
            'metadata' => is_array($meta) ? $meta : (object) [],
            'created_at' => (string) $row['created_at'],
            'updated_at' => (string) $row['updated_at'],
        ];
    }

    /**
     * @param array<string, mixed> $row
     * @return array<string, mixed>
     */
    private function formatTokenRow(array $row, int $now): array
    {
        $expiresAt = is_string($row['expires_at'] ?? null) && $row['expires_at'] !== '' ? (string) $row['expires_at'] : null;
        $revokedAt = is_string($row['revoked_at'] ?? null) && $row['revoked_at'] !== '' ? (string) $row['revoked_at'] : null;
        $expired = false;
        if ($expiresAt !== null) {
            $ts = strtotime($expiresAt);
            if ($ts !== false && $now >= $ts) {
                $expired = true;
            }
        }

        $policy = null;
        if (is_string($row['policy_json'] ?? null) && trim($row['policy_json']) !== '') {
            $decoded = json_decode((string) $row['policy_json'], true);
            $policy = McpProtocol::sanitizePolicy($decoded);
        }

        return [
            'id' => (string) $row['id'],
            'member_id' => is_string($row['member_id'] ?? null) && $row['member_id'] !== '' ? (string) $row['member_id'] : null,
            'label' => (string) $row['label'],
            'prefix' => (string) $row['token_prefix'],
            'scope' => (string) $row['scope'],
            'allow_email' => ((int) ($row['allow_email'] ?? 0)) === 1,
            'policy' => $policy,
            'expires_at' => $expiresAt,
            'expired' => $expired,
            'revoked_at' => $revokedAt,
            'active' => $revokedAt === null && !$expired,
            'last_used_at' => is_string($row['last_used_at'] ?? null) && $row['last_used_at'] !== '' ? (string) $row['last_used_at'] : null,
            'created_by' => (string) ($row['created_by'] ?? 'root_admin'),
            'created_at' => (string) $row['created_at'],
        ];
    }

    private function validateEmail(string $raw): string
    {
        $trimmed = trim($raw);
        if ($trimmed === '' || strlen($trimmed) > 254 || preg_match('/[\r\n\0\x00-\x1f\x7f]/', $trimmed) === 1) {
            throw new \InvalidArgumentException('Please provide a valid member email address.');
        }
        $validated = filter_var($trimmed, FILTER_VALIDATE_EMAIL);
        if (!is_string($validated)) {
            throw new \InvalidArgumentException('Please provide a valid member email address.');
        }
        return strtolower($validated);
    }

    private function sanitizeName(string $raw): string
    {
        $cleaned = preg_replace('/[\r\n\0\x00-\x1f\x7f]+/', ' ', $raw);
        $collapsed = preg_replace('/\s+/', ' ', is_string($cleaned) ? $cleaned : '');
        return mb_substr(trim(is_string($collapsed) ? $collapsed : ''), 0, 120, 'UTF-8');
    }

    private function resolveQuotaBytes(mixed $raw, bool $isMegabytes): int
    {
        $wsCfg = is_array($this->config['workspaces'] ?? null) ? $this->config['workspaces'] : [];
        $defaultQuota = max(self::MIN_QUOTA_BYTES, (int) ($wsCfg['default_quota_bytes'] ?? self::DEFAULT_QUOTA_BYTES));
        $maxQuota = max($defaultQuota, (int) ($wsCfg['max_quota_bytes'] ?? self::MAX_QUOTA_BYTES));

        if ($raw === null || $raw === '') {
            return $defaultQuota;
        }

        $numeric = is_numeric($raw) ? (float) $raw : 0.0;
        $bytes = $isMegabytes ? (int) round($numeric * 1024 * 1024) : (int) round($numeric);

        if ($bytes < self::MIN_QUOTA_BYTES || $bytes > $maxQuota) {
            throw new \InvalidArgumentException(
                sprintf('Quota must be between %d MB and %d MB.', intdiv(self::MIN_QUOTA_BYTES, 1048576), intdiv($maxQuota, 1048576))
            );
        }

        return $bytes;
    }

    private function encodeMetadata(mixed $raw): string
    {
        if ($raw === null) {
            return '{}';
        }
        if (!is_array($raw)) {
            throw new \InvalidArgumentException('Member metadata must be a JSON object.');
        }
        $encoded = json_encode($raw, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        if (!is_string($encoded) || strlen($encoded) > 16384) {
            throw new \InvalidArgumentException('Member metadata exceeds 16 KB limit.');
        }
        return $encoded;
    }

    private function assertWritable(): void
    {
        if ($this->security->isReadOnly()) {
            throw new \RuntimeException('Host is in read_only mode. Member mutations are disabled.');
        }
    }
}
