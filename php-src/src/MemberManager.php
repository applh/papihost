<?php
declare(strict_types=1);

namespace PapiHost;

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

        if (!extension_loaded('pdo_sqlite')) {
            throw new \RuntimeException('PHP extension pdo_sqlite is required for member management.');
        }

        $dataDir = rtrim((string) $this->config['data_dir'], DIRECTORY_SEPARATOR);
        $this->security->ensureDirectory($dataDir);
        $dbPath = $dataDir . DIRECTORY_SEPARATOR . 'members.sqlite';

        $pdo = new PDO('sqlite:' . $dbPath, null, null, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
        ]);

        $pdo->exec('PRAGMA busy_timeout = 5000');
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS members (
                id TEXT PRIMARY KEY,
                email TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT \'member\',
                status TEXT NOT NULL DEFAULT \'active\',
                quota_bytes INTEGER NOT NULL DEFAULT 26214400,
                metadata_json TEXT NOT NULL DEFAULT \'{}\',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )'
        );
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_members_status ON members (status)');
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_members_email ON members (email)');

        $this->pdo = $pdo;
        return $this->pdo;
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

        $sql = 'SELECT id, email, name, role, status, quota_bytes, metadata_json, created_at, updated_at FROM members';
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

        $rawId = trim((string) ($input['id'] ?? ''));
        $memberId = $rawId !== '' ? $this->validateMemberId($rawId) : 'mbr_' . bin2hex(random_bytes(5));

        $role = strtolower(trim((string) ($input['role'] ?? 'member')));
        if (!in_array($role, ['member', 'admin'], true)) {
            throw new \InvalidArgumentException('Role must be "member" or "admin".');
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
                'INSERT INTO members (id, email, name, role, status, quota_bytes, metadata_json, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
            );
            $stmt->execute([$memberId, $email, $name, $role, $status, $quotaBytes, $metadata, $now, $now]);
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
            $updates[] = 'role = ?';
            $params[] = $role;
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

        return $this->getMember($id, $workspaces);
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

    /**
     * @return array<string, mixed>|null
     */
    private function findMemberRow(string $memberId): ?array
    {
        $id = $this->validateMemberId($memberId);
        $pdo = $this->connect();
        $stmt = $pdo->prepare(
            'SELECT id, email, name, role, status, quota_bytes, metadata_json, created_at, updated_at FROM members WHERE id = ?'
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
        return [
            'id' => (string) $row['id'],
            'email' => (string) $row['email'],
            'name' => (string) $row['name'],
            'role' => (string) $row['role'],
            'status' => (string) $row['status'],
            'quota_bytes' => (int) $row['quota_bytes'],
            'metadata' => is_array($meta) ? $meta : (object) [],
            'created_at' => (string) $row['created_at'],
            'updated_at' => (string) $row['updated_at'],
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
