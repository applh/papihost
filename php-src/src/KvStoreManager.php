<?php
declare(strict_types=1);

namespace PapiHost;

/**
 * Per-member durable SQLite Key-Value & atomic TTL counter store (MCP v1.4).
 * Stored in `<workspaces_dir>/<member_id>/kv.sqlite`.
 */
final class KvStoreManager
{
    private Security $security;
    /** @var array<string, mixed> */
    private array $config;

    private const MAX_KEYS_PER_MEMBER = 5000;
    private const MAX_VALUE_BYTES = 262144; // 256 KiB

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(Security $security, array $config)
    {
        $this->security = $security;
        $this->config = $config;
    }

    /**
     * @return array<string, mixed>
     */
    public function get(string $memberId, string $key): array
    {
        $member = $this->normalizeMemberId($memberId);
        $cleanKey = $this->normalizeKey($key);
        $pdo = $this->openDb($member);
        $now = time();

        $stmt = $pdo->prepare('SELECT key, value_json, counter_value, expires_at, updated_at FROM kv_entries WHERE key = ?');
        $stmt->execute([$cleanKey]);
        $row = $stmt->fetch(\PDO::FETCH_ASSOC);

        if (!is_array($row)) {
            return [
                'member_id' => $member,
                'key' => $cleanKey,
                'found' => false,
                'value' => null,
                'expires_at' => null,
                'ttl_remaining_seconds' => null,
            ];
        }

        $expiresAt = $row['expires_at'] !== null ? (int) $row['expires_at'] : null;
        if ($expiresAt !== null && $expiresAt <= $now) {
            $del = $pdo->prepare('DELETE FROM kv_entries WHERE key = ?');
            $del->execute([$cleanKey]);
            return [
                'member_id' => $member,
                'key' => $cleanKey,
                'found' => false,
                'expired' => true,
                'value' => null,
                'expires_at' => null,
                'ttl_remaining_seconds' => null,
            ];
        }

        $decoded = json_decode((string) $row['value_json'], true);
        return [
            'member_id' => $member,
            'key' => $cleanKey,
            'found' => true,
            'value' => $decoded,
            'counter_value' => $row['counter_value'] !== null ? (int) $row['counter_value'] : null,
            'expires_at' => $expiresAt !== null ? gmdate('c', $expiresAt) : null,
            'ttl_remaining_seconds' => $expiresAt !== null ? max(0, $expiresAt - $now) : null,
            'updated_at' => (string) $row['updated_at'],
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function set(
        string $memberId,
        string $key,
        mixed $value,
        ?int $ttlSeconds = null,
        bool $dryRun = false
    ): array {
        $member = $this->normalizeMemberId($memberId);
        $cleanKey = $this->normalizeKey($key);

        if ($ttlSeconds !== null && ($ttlSeconds < 1 || $ttlSeconds > 31536000)) {
            throw new McpException(McpException::VALIDATION_ERROR, 'ttl_seconds must be between 1 and 31536000.');
        }

        $encoded = json_encode($value, JSON_UNESCAPED_SLASHES);
        if ($encoded === false) {
            throw new McpException(McpException::VALIDATION_ERROR, 'KV value must be JSON-serializable.');
        }
        if (strlen($encoded) > self::MAX_VALUE_BYTES) {
            throw new McpException(
                McpException::QUOTA_EXCEEDED,
                'KV value exceeds maximum size of ' . self::MAX_VALUE_BYTES . ' bytes.'
            );
        }

        $now = time();
        $expiresAt = $ttlSeconds !== null ? $now + $ttlSeconds : null;
        $counterVal = is_int($value) ? $value : null;

        if ($dryRun) {
            return [
                'dry_run' => true,
                'member_id' => $member,
                'key' => $cleanKey,
                'size_bytes' => strlen($encoded),
                'expires_at' => $expiresAt !== null ? gmdate('c', $expiresAt) : null,
            ];
        }

        $pdo = $this->openDb($member);
        $this->pruneExpired($pdo, $now);

        $existsStmt = $pdo->prepare('SELECT 1 FROM kv_entries WHERE key = ?');
        $existsStmt->execute([$cleanKey]);
        $existed = $existsStmt->fetchColumn() !== false;

        if (!$existed) {
            $count = (int) $pdo->query('SELECT COUNT(*) FROM kv_entries')->fetchColumn();
            if ($count >= self::MAX_KEYS_PER_MEMBER) {
                throw new McpException(
                    McpException::QUOTA_EXCEEDED,
                    'KV store key limit reached (' . self::MAX_KEYS_PER_MEMBER . ' keys).'
                );
            }
        }

        $nowIso = gmdate('c', $now);
        $stmt = $pdo->prepare(
            'INSERT INTO kv_entries (key, value_json, counter_value, expires_at, updated_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET
               value_json = excluded.value_json,
               counter_value = excluded.counter_value,
               expires_at = excluded.expires_at,
               updated_at = excluded.updated_at'
        );
        $stmt->execute([$cleanKey, $encoded, $counterVal, $expiresAt, $nowIso]);

        return [
            'member_id' => $member,
            'key' => $cleanKey,
            'size_bytes' => strlen($encoded),
            'created' => !$existed,
            'expires_at' => $expiresAt !== null ? gmdate('c', $expiresAt) : null,
            'updated_at' => $nowIso,
        ];
    }

    /**
     * Atomic integer increment with fixed or sliding TTL window.
     *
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
        $member = $this->normalizeMemberId($memberId);
        $cleanKey = $this->normalizeKey($key);
        $mode = strtolower(trim($ttlMode)) === 'sliding' ? 'sliding' : 'fixed';

        if ($ttlSeconds !== null && ($ttlSeconds < 1 || $ttlSeconds > 31536000)) {
            throw new McpException(McpException::VALIDATION_ERROR, 'ttl_seconds must be between 1 and 31536000.');
        }

        $pdo = $this->openDb($member);
        $now = time();

        if ($dryRun) {
            $current = $this->get($member, $cleanKey);
            $prev = ($current['found'] && is_numeric($current['value'])) ? (int) $current['value'] : 0;
            return [
                'dry_run' => true,
                'member_id' => $member,
                'key' => $cleanKey,
                'previous_value' => $prev,
                'value' => $prev + $delta,
                'delta' => $delta,
                'ttl_mode' => $mode,
            ];
        }

        $pdo->exec('BEGIN IMMEDIATE');
        try {
            $stmt = $pdo->prepare('SELECT value_json, counter_value, expires_at FROM kv_entries WHERE key = ?');
            $stmt->execute([$cleanKey]);
            $row = $stmt->fetch(\PDO::FETCH_ASSOC);

            $isExpired = false;
            $prevValue = 0;
            $existingExpires = null;

            if (is_array($row)) {
                $existingExpires = $row['expires_at'] !== null ? (int) $row['expires_at'] : null;
                if ($existingExpires !== null && $existingExpires <= $now) {
                    $isExpired = true;
                    $existingExpires = null;
                } else {
                    if ($row['counter_value'] !== null) {
                        $prevValue = (int) $row['counter_value'];
                    } else {
                        $decoded = json_decode((string) $row['value_json'], true);
                        if (!is_int($decoded) && !is_float($decoded)) {
                            throw new McpException(
                                McpException::CONFLICT,
                                "KV key '{$cleanKey}' holds a non-numeric value and cannot be incremented."
                            );
                        }
                        $prevValue = (int) $decoded;
                    }
                }
            }

            $nextValue = $prevValue + $delta;
            if (!is_array($row) || $isExpired) {
                $nextExpires = $ttlSeconds !== null ? $now + $ttlSeconds : null;
            } elseif ($mode === 'sliding' && $ttlSeconds !== null) {
                $nextExpires = $now + $ttlSeconds;
            } elseif ($existingExpires === null && $ttlSeconds !== null) {
                $nextExpires = $now + $ttlSeconds;
            } else {
                $nextExpires = $existingExpires;
            }

            $nowIso = gmdate('c', $now);
            $upsert = $pdo->prepare(
                'INSERT INTO kv_entries (key, value_json, counter_value, expires_at, updated_at)
                 VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT(key) DO UPDATE SET
                   value_json = excluded.value_json,
                   counter_value = excluded.counter_value,
                   expires_at = excluded.expires_at,
                   updated_at = excluded.updated_at'
            );
            $upsert->execute([$cleanKey, (string) $nextValue, $nextValue, $nextExpires, $nowIso]);
            $pdo->exec('COMMIT');

            return [
                'member_id' => $member,
                'key' => $cleanKey,
                'previous_value' => $prevValue,
                'value' => $nextValue,
                'delta' => $delta,
                'ttl_mode' => $mode,
                'expires_at' => $nextExpires !== null ? gmdate('c', $nextExpires) : null,
                'ttl_remaining_seconds' => $nextExpires !== null ? max(0, $nextExpires - $now) : null,
                'updated_at' => $nowIso,
            ];
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->exec('ROLLBACK');
            }
            throw $e;
        }
    }

    /**
     * @return array<string, mixed>
     */
    public function delete(string $memberId, string $key, bool $dryRun = false): array
    {
        $member = $this->normalizeMemberId($memberId);
        $cleanKey = $this->normalizeKey($key);
        $pdo = $this->openDb($member);

        $existsStmt = $pdo->prepare('SELECT 1 FROM kv_entries WHERE key = ?');
        $existsStmt->execute([$cleanKey]);
        $existed = $existsStmt->fetchColumn() !== false;

        if ($dryRun) {
            return [
                'dry_run' => true,
                'member_id' => $member,
                'key' => $cleanKey,
                'would_delete' => $existed,
            ];
        }

        $del = $pdo->prepare('DELETE FROM kv_entries WHERE key = ?');
        $del->execute([$cleanKey]);

        return [
            'member_id' => $member,
            'key' => $cleanKey,
            'deleted' => $del->rowCount() > 0,
        ];
    }

    /**
     * @param string[]|null $allowedPrefixes
     * @return array<string, mixed>
     */
    public function list(
        string $memberId,
        string $prefix = '',
        int $limit = 100,
        ?array $allowedPrefixes = null
    ): array {
        $member = $this->normalizeMemberId($memberId);
        $limit = max(1, min(500, $limit));
        $pdo = $this->openDb($member);
        $now = time();
        $this->pruneExpired($pdo, $now);

        if ($prefix !== '') {
            $stmt = $pdo->prepare(
                'SELECT key, value_json, counter_value, expires_at, updated_at
                 FROM kv_entries
                 WHERE key LIKE ?
                 ORDER BY key ASC
                 LIMIT ?'
            );
            $escaped = str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $prefix) . '%';
            $stmt->bindValue(1, $escaped, \PDO::PARAM_STR);
            $stmt->bindValue(2, $limit, \PDO::PARAM_INT);
            $stmt->execute();
        } else {
            $stmt = $pdo->prepare(
                'SELECT key, value_json, counter_value, expires_at, updated_at
                 FROM kv_entries
                 ORDER BY key ASC
                 LIMIT ?'
            );
            $stmt->bindValue(1, $limit, \PDO::PARAM_INT);
            $stmt->execute();
        }

        $entries = [];
        while ($row = $stmt->fetch(\PDO::FETCH_ASSOC)) {
            $k = (string) $row['key'];
            if ($allowedPrefixes !== null && count($allowedPrefixes) > 0 && !McpProtocol::matchesPrefix($k, $allowedPrefixes)) {
                continue;
            }
            $expiresAt = $row['expires_at'] !== null ? (int) $row['expires_at'] : null;
            $rawJson = (string) $row['value_json'];
            $entries[] = [
                'key' => $k,
                'value' => json_decode($rawJson, true),
                'size_bytes' => strlen($rawJson),
                'counter_value' => $row['counter_value'] !== null ? (int) $row['counter_value'] : null,
                'expires_at' => $expiresAt !== null ? gmdate('c', $expiresAt) : null,
                'ttl_remaining_seconds' => $expiresAt !== null ? max(0, $expiresAt - $now) : null,
                'updated_at' => (string) $row['updated_at'],
            ];
        }

        return [
            'member_id' => $member,
            'prefix' => $prefix,
            'count' => count($entries),
            'entries' => $entries,
        ];
    }

    private function pruneExpired(\PDO $pdo, int $now): void
    {
        $stmt = $pdo->prepare('DELETE FROM kv_entries WHERE expires_at IS NOT NULL AND expires_at <= ?');
        $stmt->execute([$now]);
    }

    private function openDb(string $memberId): \PDO
    {
        if (!extension_loaded('pdo_sqlite')) {
            throw new McpException(McpException::INTERNAL_ERROR, 'PDO SQLite extension is required for KV store.');
        }

        $workspacesRoot = (string) ($this->config['workspaces_dir'] ?? (rtrim((string) $this->config['data_dir'], DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'workspaces'));
        $memberDir = rtrim($workspacesRoot, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . $memberId;
        $this->security->ensureDirectory($memberDir);

        $dbPath = $memberDir . DIRECTORY_SEPARATOR . 'kv.sqlite';
        $pdo = new \PDO('sqlite:' . $dbPath, null, null, [
            \PDO::ATTR_ERRMODE => \PDO::ERRMODE_EXCEPTION,
            \PDO::ATTR_TIMEOUT => 5,
        ]);
        $pdo->exec('PRAGMA journal_mode = WAL');
        $pdo->exec('PRAGMA busy_timeout = 5000');
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS kv_entries (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL,
                counter_value INTEGER NULL,
                expires_at INTEGER NULL,
                updated_at TEXT NOT NULL
            )'
        );
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_kv_expires_at ON kv_entries(expires_at)');
        return $pdo;
    }

    private function normalizeMemberId(string $memberId): string
    {
        $clean = strtolower(trim($memberId));
        if ($clean === '' || preg_match('/^[a-z0-9][a-z0-9._-]{0,63}$/', $clean) !== 1) {
            throw new McpException(McpException::VALIDATION_ERROR, 'Invalid member_id.');
        }
        return $clean;
    }

    private function normalizeKey(string $key): string
    {
        $clean = trim($key);
        if ($clean === '' || strlen($clean) > 256 || str_contains($clean, "\0") || str_contains($clean, '..')) {
            throw new McpException(McpException::VALIDATION_ERROR, 'Invalid KV key (must be 1..256 chars without null bytes or ..).');
        }
        return $clean;
    }
}
