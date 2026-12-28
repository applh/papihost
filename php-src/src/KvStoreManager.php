<?php
declare(strict_types=1);

namespace PapiHost;

use PapiHost\Core\AgentConfig;

/**
 * Per-member SQLite-backed Key-Value store with optional TTL expiration
 * and atomic counter increments.
 */
final class KvStoreManager
{
    private const MAX_KEY_LENGTH = 160;
    private const MAX_VALUE_BYTES = 262144; // 256 KB
    private const MAX_KEYS_PER_MEMBER = 2000;

    private Security $security;

    /** @var array<string, mixed> */
    private array $config;

    private ?\PDO $pdo = null;

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(Security $security, array $config)
    {
        $this->security = $security;
        $this->config = $config;
    }

    private function connect(): \PDO
    {
        if ($this->pdo instanceof \PDO) {
            return $this->pdo;
        }
        if (!extension_loaded('pdo_sqlite')) {
            throw new McpException(McpException::INTERNAL_ERROR, 'PDO SQLite extension is required for KV store.');
        }

        $dataDir = AgentConfig::dataDir($this->config);
        if (!is_dir($dataDir)) {
            @mkdir($dataDir, 0750, true);
        }
        $dbPath = $dataDir . DIRECTORY_SEPARATOR . 'kv_store.sqlite';
        $pdo = new \PDO('sqlite:' . $dbPath, null, null, [
            \PDO::ATTR_ERRMODE => \PDO::ERRMODE_EXCEPTION,
            \PDO::ATTR_DEFAULT_FETCH_MODE => \PDO::FETCH_ASSOC,
        ]);
        $pdo->exec('PRAGMA journal_mode = WAL;');
        $pdo->exec('PRAGMA busy_timeout = 5000;');
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS workspace_kv (
                member_id TEXT NOT NULL,
                kv_key TEXT NOT NULL,
                value_json TEXT NOT NULL,
                size_bytes INTEGER NOT NULL DEFAULT 0,
                expires_at INTEGER NULL,
                updated_at TEXT NOT NULL,
                PRIMARY KEY (member_id, kv_key)
            );
            CREATE INDEX IF NOT EXISTS idx_workspace_kv_expires ON workspace_kv(expires_at);'
        );

        $this->pdo = $pdo;
        return $pdo;
    }

    private function validateKey(string $key): string
    {
        $trimmed = trim($key);
        if ($trimmed === '' || strlen($trimmed) > self::MAX_KEY_LENGTH || preg_match('/[\r\n\0]/', $trimmed) === 1) {
            throw new McpException(McpException::VALIDATION_ERROR, 'KV key must be 1-160 printable characters.');
        }
        return $trimmed;
    }

    private function purgeExpired(\PDO $pdo, string $memberId, int $now): void
    {
        $stmt = $pdo->prepare('DELETE FROM workspace_kv WHERE member_id = ? AND expires_at IS NOT NULL AND expires_at <= ?');
        $stmt->execute([$memberId, $now]);
    }

    /**
     * @return array<string, mixed>
     */
    public function get(string $memberId, string $key): array
    {
        $cleanKey = $this->validateKey($key);
        $pdo = $this->connect();
        $now = time();
        $this->purgeExpired($pdo, $memberId, $now);

        $stmt = $pdo->prepare('SELECT kv_key, value_json, size_bytes, expires_at, updated_at FROM workspace_kv WHERE member_id = ? AND kv_key = ? LIMIT 1');
        $stmt->execute([$memberId, $cleanKey]);
        $row = $stmt->fetch();
        if (!is_array($row)) {
            return [
                'found' => false,
                'key' => $cleanKey,
                'value' => null,
            ];
        }

        $expiresAt = isset($row['expires_at']) && $row['expires_at'] !== null ? (int) $row['expires_at'] : null;
        return [
            'found' => true,
            'key' => (string) $row['kv_key'],
            'value' => json_decode((string) $row['value_json'], true),
            'size_bytes' => (int) $row['size_bytes'],
            'expires_at' => $expiresAt !== null ? gmdate('c', $expiresAt) : null,
            'ttl_remaining_seconds' => $expiresAt !== null ? max(0, $expiresAt - $now) : null,
            'updated_at' => (string) $row['updated_at'],
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function set(string $memberId, string $key, mixed $value, ?int $ttlSeconds = null, bool $dryRun = false): array
    {
        if ($this->security->isReadOnly() && !$dryRun) {
            throw new McpException(McpException::FORBIDDEN, 'Host is configured in read-only mode.', [], 403);
        }
        $cleanKey = $this->validateKey($key);
        $encoded = json_encode($value, JSON_UNESCAPED_SLASHES);
        if ($encoded === false) {
            throw new McpException(McpException::VALIDATION_ERROR, 'KV value must be JSON-serializable.');
        }
        $sizeBytes = strlen($encoded);
        if ($sizeBytes > self::MAX_VALUE_BYTES) {
            throw new McpException(McpException::QUOTA_EXCEEDED, 'KV value exceeds 256 KB maximum.', [], 413);
        }

        $now = time();
        $expiresAt = ($ttlSeconds !== null && $ttlSeconds > 0) ? ($now + min($ttlSeconds, 31536000)) : null;
        if ($dryRun) {
            return [
                'dry_run' => true,
                'key' => $cleanKey,
                'size_bytes' => $sizeBytes,
                'expires_at' => $expiresAt !== null ? gmdate('c', $expiresAt) : null,
            ];
        }

        $pdo = $this->connect();
        $this->purgeExpired($pdo, $memberId, $now);

        $countStmt = $pdo->prepare('SELECT COUNT(*) FROM workspace_kv WHERE member_id = ? AND kv_key != ?');
        $countStmt->execute([$memberId, $cleanKey]);
        if ((int) $countStmt->fetchColumn() >= self::MAX_KEYS_PER_MEMBER) {
            throw new McpException(McpException::QUOTA_EXCEEDED, 'Maximum KV key count reached for this workspace.', [], 413);
        }

        $nowIso = gmdate('c', $now);
        $stmt = $pdo->prepare(
            'INSERT INTO workspace_kv (member_id, kv_key, value_json, size_bytes, expires_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(member_id, kv_key) DO UPDATE SET
               value_json = excluded.value_json,
               size_bytes = excluded.size_bytes,
               expires_at = excluded.expires_at,
               updated_at = excluded.updated_at'
        );
        $stmt->execute([$memberId, $cleanKey, $encoded, $sizeBytes, $expiresAt, $nowIso]);

        return [
            'ok' => true,
            'key' => $cleanKey,
            'size_bytes' => $sizeBytes,
            'expires_at' => $expiresAt !== null ? gmdate('c', $expiresAt) : null,
            'updated_at' => $nowIso,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function incr(
        string $memberId,
        string $key,
        int $delta = 1,
        ?int $ttlSeconds = null,
        string $ttlMode = 'fixed',
        bool $dryRun = false
    ): array {
        if ($this->security->isReadOnly() && !$dryRun) {
            throw new McpException(McpException::FORBIDDEN, 'Host is configured in read-only mode.', [], 403);
        }
        $cleanKey = $this->validateKey($key);
        $pdo = $this->connect();
        $now = time();
        $this->purgeExpired($pdo, $memberId, $now);

        $stmt = $pdo->prepare('SELECT value_json, expires_at FROM workspace_kv WHERE member_id = ? AND kv_key = ? LIMIT 1');
        $stmt->execute([$memberId, $cleanKey]);
        $row = $stmt->fetch();

        $current = 0;
        $existingExp = null;
        if (is_array($row)) {
            $decoded = json_decode((string) $row['value_json'], true);
            if (!is_int($decoded) && !is_float($decoded) && !is_numeric($decoded)) {
                throw new McpException(McpException::CONFLICT, 'Existing KV value is not numeric and cannot be incremented.', [], 409);
            }
            $current = (int) $decoded;
            $existingExp = isset($row['expires_at']) && $row['expires_at'] !== null ? (int) $row['expires_at'] : null;
        }

        $next = $current + $delta;
        $expiresAt = $existingExp;
        if ($ttlSeconds !== null && $ttlSeconds > 0) {
            if ($existingExp === null || strtolower(trim($ttlMode)) === 'sliding') {
                $expiresAt = $now + min($ttlSeconds, 31536000);
            }
        }

        if ($dryRun) {
            return [
                'dry_run' => true,
                'key' => $cleanKey,
                'value' => $next,
                'expires_at' => $expiresAt !== null ? gmdate('c', $expiresAt) : null,
            ];
        }

        $encoded = (string) json_encode($next);
        $nowIso = gmdate('c', $now);
        $up = $pdo->prepare(
            'INSERT INTO workspace_kv (member_id, kv_key, value_json, size_bytes, expires_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(member_id, kv_key) DO UPDATE SET
               value_json = excluded.value_json,
               size_bytes = excluded.size_bytes,
               expires_at = excluded.expires_at,
               updated_at = excluded.updated_at'
        );
        $up->execute([$memberId, $cleanKey, $encoded, strlen($encoded), $expiresAt, $nowIso]);

        return [
            'ok' => true,
            'key' => $cleanKey,
            'value' => $next,
            'expires_at' => $expiresAt !== null ? gmdate('c', $expiresAt) : null,
            'updated_at' => $nowIso,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function delete(string $memberId, string $key, bool $dryRun = false): array
    {
        if ($this->security->isReadOnly() && !$dryRun) {
            throw new McpException(McpException::FORBIDDEN, 'Host is configured in read-only mode.', [], 403);
        }
        $cleanKey = $this->validateKey($key);
        if ($dryRun) {
            return ['dry_run' => true, 'key' => $cleanKey];
        }
        $pdo = $this->connect();
        $stmt = $pdo->prepare('DELETE FROM workspace_kv WHERE member_id = ? AND kv_key = ?');
        $stmt->execute([$memberId, $cleanKey]);
        return [
            'ok' => true,
            'key' => $cleanKey,
            'deleted' => $stmt->rowCount() > 0,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function list(string $memberId, string $prefix = '', int $limit = 100): array
    {
        $pdo = $this->connect();
        $now = time();
        $this->purgeExpired($pdo, $memberId, $now);

        $safeLimit = max(1, min(200, $limit));
        $cleanPrefix = trim($prefix);
        if ($cleanPrefix !== '') {
            $stmt = $pdo->prepare(
                'SELECT kv_key, value_json, size_bytes, expires_at, updated_at
                 FROM workspace_kv
                 WHERE member_id = ? AND kv_key LIKE ?
                 ORDER BY kv_key ASC LIMIT ?'
            );
            $stmt->bindValue(1, $memberId, \PDO::PARAM_STR);
            $stmt->bindValue(2, str_replace(['%', '_'], ['\\%', '\\_'], $cleanPrefix) . '%', \PDO::PARAM_STR);
            $stmt->bindValue(3, $safeLimit, \PDO::PARAM_INT);
            $stmt->execute();
        } else {
            $stmt = $pdo->prepare(
                'SELECT kv_key, value_json, size_bytes, expires_at, updated_at
                 FROM workspace_kv
                 WHERE member_id = ?
                 ORDER BY kv_key ASC LIMIT ?'
            );
            $stmt->bindValue(1, $memberId, \PDO::PARAM_STR);
            $stmt->bindValue(2, $safeLimit, \PDO::PARAM_INT);
            $stmt->execute();
        }

        $entries = [];
        foreach ($stmt->fetchAll() as $row) {
            $rawJson = (string) $row['value_json'];
            $expiresAt = isset($row['expires_at']) && $row['expires_at'] !== null ? (int) $row['expires_at'] : null;
            $entries[] = [
                'key' => (string) $row['kv_key'],
                'value' => json_decode($rawJson, true),
                'value_preview' => strlen($rawJson) > 160 ? substr($rawJson, 0, 160) . '…' : $rawJson,
                'size_bytes' => (int) $row['size_bytes'],
                'expires_at' => $expiresAt !== null ? gmdate('c', $expiresAt) : null,
                'ttl_remaining_seconds' => $expiresAt !== null ? max(0, $expiresAt - $now) : null,
                'updated_at' => (string) $row['updated_at'],
            ];
        }

        return [
            'count' => count($entries),
            'entries' => $entries,
        ];
    }
}
