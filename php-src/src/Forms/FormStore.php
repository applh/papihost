<?php
declare(strict_types=1);

namespace PapiHost\Forms;

use PapiHost\Cache\CacheSecurityException;
use PapiHost\Cache\SafePath;

/**
 * Per-domain private storage for Form JSON specs and SQLite submissions.
 *
 * Layout (strictly outside public/):
 *   storage/domains/<host>/forms/<form_id>.json       (override specs)
 *   storage/domains/<host>/forms/_synced/<id>.json    (synced proxy origin specs)
 *   storage/domains/<host>/forms.sqlite               (created lazily on first submission/rate-limit)
 */
final class FormStore
{
    private readonly string $domainsStorageDir;
    private readonly string $sqliteJournalMode;

    public function __construct(string $domainsStorageDir, string $sqliteJournalMode = 'DELETE')
    {
        $this->domainsStorageDir = rtrim($domainsStorageDir, '/\\');
        $mode = strtoupper(trim($sqliteJournalMode));
        $this->sqliteJournalMode = in_array($mode, ['DELETE', 'WAL', 'TRUNCATE', 'PERSIST'], true) ? $mode : 'DELETE';
    }

    /**
     * Saves a validated form JSON atomically into either overrides or synced proxy cache.
     *
     * @param array<string, mixed> $normalizedSpec
     * @return array{path: string, sha256: string, size_bytes: int}
     */
    public function writeFormSpec(string $host, string $formId, array $normalizedSpec, bool $syncedCache = false): array
    {
        $safeHost = $this->sanitizeHost($host);
        $safeId = $this->sanitizeFormId($formId);

        $dir = $this->ensureFormsDir($safeHost, $syncedCache);
        $target = $dir . DIRECTORY_SEPARATOR . $safeId . '.json';
        if (is_link($target)) {
            throw new \RuntimeException('Form spec path must not be a symbolic link.');
        }

        $json = json_encode($normalizedSpec, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        if (!is_string($json)) {
            throw new \RuntimeException('Failed to encode form JSON.');
        }

        $tmp = $dir . DIRECTORY_SEPARATOR . '.' . $safeId . '.' . bin2hex(random_bytes(8)) . '.tmp';
        $written = @file_put_contents($tmp, $json . "\n", LOCK_EX);
        if ($written === false) {
            @unlink($tmp);
            throw new \RuntimeException('Failed to write temporary form JSON file.');
        }
        @chmod($tmp, 0640);
        if (!@rename($tmp, $target)) {
            @unlink($tmp);
            throw new \RuntimeException('Failed to atomically store form JSON file.');
        }

        clearstatcache(true, $target);

        return [
            'path' => $target,
            'sha256' => hash('sha256', $json),
            'size_bytes' => strlen($json),
        ];
    }

    /**
     * Reads a stored form JSON (override or synced cache), returning decoded array or null.
     *
     * @return array<string, mixed>|null
     */
    public function readFormSpec(string $host, string $formId, bool $syncedCache = false): ?array
    {
        $safeHost = $this->sanitizeHost($host);
        $safeId = $this->sanitizeFormId($formId);

        $path = $this->resolveFormPath($safeHost, $safeId, $syncedCache);
        clearstatcache(true, $path);
        if (is_link($path) || !is_file($path) || !is_readable($path)) {
            return null;
        }

        $raw = @file_get_contents($path);
        if (!is_string($raw) || $raw === '' || strlen($raw) > FormSchemaValidator::MAX_JSON_BYTES) {
            return null;
        }

        $decoded = json_decode($raw, true);
        return is_array($decoded) ? $decoded : null;
    }

    /**
     * Lists form IDs stored in either override dir or synced dir.
     *
     * @return string[]
     */
    public function listFormIds(string $host, bool $syncedCache = false): array
    {
        $safeHost = $this->sanitizeHost($host);
        $dir = $this->resolveFormsDirPath($safeHost, $syncedCache);
        if (!is_dir($dir) || is_link($dir)) {
            return [];
        }

        $entries = @scandir($dir);
        if (!is_array($entries)) {
            return [];
        }

        $ids = [];
        foreach ($entries as $entry) {
            if (!str_ends_with($entry, '.json') || str_starts_with($entry, '.') || str_starts_with($entry, '_')) {
                continue;
            }
            $id = substr($entry, 0, -5);
            if (FormSchemaValidator::isValidSlug($id)) {
                $ids[] = $id;
            }
        }
        sort($ids);
        return $ids;
    }

    public function deleteFormSpec(string $host, string $formId, bool $syncedCache = false): bool
    {
        $safeHost = $this->sanitizeHost($host);
        $safeId = $this->sanitizeFormId($formId);
        $path = $this->resolveFormPath($safeHost, $safeId, $syncedCache);
        clearstatcache(true, $path);
        if (is_file($path) && !is_link($path)) {
            return @unlink($path);
        }
        return false;
    }

    public function clearSyncedSpecs(string $host): void
    {
        foreach ($this->listFormIds($host, true) as $id) {
            $this->deleteFormSpec($host, $id, true);
        }
    }

    /**
     * Removes all form files and forms.sqlite for a deleted domain.
     */
    public function deleteDomainForms(string $host): void
    {
        $safeHost = $this->sanitizeHost($host);
        foreach ($this->listFormIds($safeHost, false) as $id) {
            $this->deleteFormSpec($safeHost, $id, false);
        }
        $this->clearSyncedSpecs($safeHost);

        $syncedDir = $this->resolveFormsDirPath($safeHost, true);
        if (is_dir($syncedDir) && !is_link($syncedDir)) {
            @rmdir($syncedDir);
        }
        $formsDir = $this->resolveFormsDirPath($safeHost, false);
        if (is_dir($formsDir) && !is_link($formsDir)) {
            @rmdir($formsDir);
        }

        $sqlitePath = $this->resolveSqlitePath($safeHost);
        foreach ([$sqlitePath, $sqlitePath . '-wal', $sqlitePath . '-shm', $sqlitePath . '-journal'] as $dbFile) {
            if (is_file($dbFile) && !is_link($dbFile)) {
                @unlink($dbFile);
            }
        }
    }

    /**
     * Atomically checks and increments a sliding-window rate limit counter in per-domain SQLite.
     *
     * @return array{allowed: bool, count: int, max_requests: int, retry_after_sec: int}
     */
    public function consumeRateLimit(
        string $host,
        string $formId,
        string $ipHash,
        int $maxRequests,
        int $windowSec
    ): array {
        $pdo = $this->openSqlite($host);
        $now = time();
        $windowStart = $now - ($now % max(10, $windowSec));
        $keyHash = hash('sha256', $formId . '|' . $ipHash);

        $pdo->beginTransaction();
        try {
            // Opportunistically prune stale windows older than 24h
            $pruneStmt = $pdo->prepare('DELETE FROM form_rate_limits WHERE window_start < :cutoff');
            $pruneStmt->execute([':cutoff' => $now - 86400]);

            $sel = $pdo->prepare(
                'SELECT count FROM form_rate_limits WHERE key_hash = :key AND window_start = :ws LIMIT 1'
            );
            $sel->execute([':key' => $keyHash, ':ws' => $windowStart]);
            $current = $sel->fetchColumn();
            $count = $current === false ? 0 : (int) $current;

            if ($count >= $maxRequests) {
                $pdo->commit();
                return [
                    'allowed' => false,
                    'count' => $count,
                    'max_requests' => $maxRequests,
                    'retry_after_sec' => max(1, ($windowStart + $windowSec) - $now),
                ];
            }

            if ($current === false) {
                $ins = $pdo->prepare(
                    'INSERT INTO form_rate_limits (key_hash, window_start, count) VALUES (:key, :ws, 1)'
                );
                $ins->execute([':key' => $keyHash, ':ws' => $windowStart]);
            } else {
                $upd = $pdo->prepare(
                    'UPDATE form_rate_limits SET count = count + 1 WHERE key_hash = :key AND window_start = :ws'
                );
                $upd->execute([':key' => $keyHash, ':ws' => $windowStart]);
            }

            $pdo->commit();
            return [
                'allowed' => true,
                'count' => $count + 1,
                'max_requests' => $maxRequests,
                'retry_after_sec' => 0,
            ];
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }
    }

    /**
     * Inserts a validated submission into storage/domains/<host>/forms.sqlite.
     *
     * @param array<string, mixed> $values
     * @param array<string, mixed> $meta
     * @param array<int, array<string, mixed>> $actionResults
     * @return array{id: string, created_at: string}
     */
    public function insertSubmission(
        string $host,
        string $formId,
        string $collection,
        array $values,
        array $meta,
        array $actionResults,
        string $ipHash
    ): array {
        $pdo = $this->openSqlite($host);
        $submissionId = 'sub_' . bin2hex(random_bytes(8));
        $createdAt = gmdate('c');

        $stmt = $pdo->prepare(
            'INSERT INTO form_submissions (id, form_id, collection, payload_json, meta_json, actions_json, ip_hash, created_at)
             VALUES (:id, :form_id, :collection, :payload_json, :meta_json, :actions_json, :ip_hash, :created_at)'
        );
        $stmt->execute([
            ':id' => $submissionId,
            ':form_id' => $this->sanitizeFormId($formId),
            ':collection' => FormSchemaValidator::isValidSlug($collection) ? $collection : $this->sanitizeFormId($formId),
            ':payload_json' => (string) json_encode($values, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE),
            ':meta_json' => (string) json_encode($meta, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE),
            ':actions_json' => (string) json_encode($actionResults, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE),
            ':ip_hash' => substr($ipHash, 0, 64),
            ':created_at' => $createdAt,
        ]);

        return [
            'id' => $submissionId,
            'created_at' => $createdAt,
        ];
    }

    /**
     * Updates stored action delivery outcomes after post-insert actions (email/webhook) run.
     *
     * @param array<int, array<string, mixed>> $actionResults
     */
    public function updateSubmissionActions(string $host, string $submissionId, array $actionResults): void
    {
        $pdo = $this->openSqlite($host);
        $stmt = $pdo->prepare('UPDATE form_submissions SET actions_json = :actions WHERE id = :id');
        $stmt->execute([
            ':actions' => (string) json_encode($actionResults, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE),
            ':id' => $submissionId,
        ]);
    }

    /**
     * Lists submissions for a domain (newest first) without creating an empty SQLite file if none exists.
     *
     * @return array{total: int, submissions: array<int, array<string, mixed>>}
     */
    public function listSubmissions(string $host, string $formId = '', int $limit = 50, int $offset = 0): array
    {
        $safeHost = $this->sanitizeHost($host);
        $sqlitePath = $this->resolveSqlitePath($safeHost);
        clearstatcache(true, $sqlitePath);
        if (!is_file($sqlitePath) || is_link($sqlitePath)) {
            return ['total' => 0, 'submissions' => []];
        }

        $pdo = $this->openSqlite($safeHost);
        $limit = max(1, min(200, $limit));
        $offset = max(0, $offset);
        $filterId = trim($formId);

        if ($filterId !== '') {
            $safeId = $this->sanitizeFormId($filterId);
            $countStmt = $pdo->prepare('SELECT COUNT(*) FROM form_submissions WHERE form_id = :fid');
            $countStmt->execute([':fid' => $safeId]);
            $total = (int) $countStmt->fetchColumn();

            $stmt = $pdo->prepare(
                'SELECT id, form_id, collection, payload_json, meta_json, actions_json, ip_hash, created_at
                 FROM form_submissions
                 WHERE form_id = :fid
                 ORDER BY created_at DESC
                 LIMIT :lim OFFSET :off'
            );
            $stmt->bindValue(':fid', $safeId, \PDO::PARAM_STR);
        } else {
            $total = (int) $pdo->query('SELECT COUNT(*) FROM form_submissions')->fetchColumn();
            $stmt = $pdo->prepare(
                'SELECT id, form_id, collection, payload_json, meta_json, actions_json, ip_hash, created_at
                 FROM form_submissions
                 ORDER BY created_at DESC
                 LIMIT :lim OFFSET :off'
            );
        }

        $stmt->bindValue(':lim', $limit, \PDO::PARAM_INT);
        $stmt->bindValue(':off', $offset, \PDO::PARAM_INT);
        $stmt->execute();

        $rows = [];
        while (($row = $stmt->fetch(\PDO::FETCH_ASSOC)) !== false) {
            $rows[] = [
                'id' => (string) $row['id'],
                'form_id' => (string) $row['form_id'],
                'collection' => (string) $row['collection'],
                'values' => json_decode((string) $row['payload_json'], true) ?: [],
                'meta' => json_decode((string) $row['meta_json'], true) ?: [],
                'actions' => json_decode((string) $row['actions_json'], true) ?: [],
                'ip_hash' => (string) $row['ip_hash'],
                'created_at' => (string) $row['created_at'],
            ];
        }

        return [
            'total' => $total,
            'submissions' => $rows,
        ];
    }

    /**
     * Returns submission counts grouped by form_id without creating forms.sqlite if absent.
     *
     * @return array<string, int>
     */
    public function countSubmissionsByForm(string $host): array
    {
        $safeHost = $this->sanitizeHost($host);
        $sqlitePath = $this->resolveSqlitePath($safeHost);
        clearstatcache(true, $sqlitePath);
        if (!is_file($sqlitePath) || is_link($sqlitePath)) {
            return [];
        }

        $pdo = $this->openSqlite($safeHost);
        $stmt = $pdo->query('SELECT form_id, COUNT(*) AS cnt FROM form_submissions GROUP BY form_id');
        if ($stmt === false) {
            return [];
        }

        $counts = [];
        while (($row = $stmt->fetch(\PDO::FETCH_ASSOC)) !== false) {
            $counts[(string) $row['form_id']] = (int) $row['cnt'];
        }
        return $counts;
    }

    private function openSqlite(string $host): \PDO
    {
        if (!extension_loaded('pdo_sqlite')) {
            throw new \RuntimeException('PHP extension pdo_sqlite is required for domain form submissions.');
        }

        $safeHost = $this->sanitizeHost($host);
        $hostDir = $this->ensureHostDir($safeHost);
        $sqlitePath = $hostDir . DIRECTORY_SEPARATOR . 'forms.sqlite';

        $pdo = new \PDO('sqlite:' . $sqlitePath);
        $pdo->setAttribute(\PDO::ATTR_ERRMODE, \PDO::ERRMODE_EXCEPTION);
        $pdo->exec('PRAGMA busy_timeout = 5000');
        $pdo->exec('PRAGMA journal_mode = ' . $this->sqliteJournalMode);
        $pdo->exec('PRAGMA synchronous = NORMAL');

        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS form_submissions (
                id TEXT PRIMARY KEY,
                form_id TEXT NOT NULL,
                collection TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                meta_json TEXT NOT NULL,
                actions_json TEXT NOT NULL,
                ip_hash TEXT NOT NULL,
                created_at TEXT NOT NULL
            )'
        );
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_form_submissions_form_created ON form_submissions (form_id, created_at DESC)');
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS form_rate_limits (
                key_hash TEXT NOT NULL,
                window_start INTEGER NOT NULL,
                count INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (key_hash, window_start)
            )'
        );

        @chmod($sqlitePath, 0640);
        return $pdo;
    }

    private function ensureHostDir(string $safeHost): string
    {
        if (!is_dir($this->domainsStorageDir)) {
            if (!@mkdir($this->domainsStorageDir, 0750, true) && !is_dir($this->domainsStorageDir)) {
                throw new \RuntimeException('Failed to create private domains storage directory.');
            }
        }
        $realBase = realpath($this->domainsStorageDir);
        if ($realBase === false || is_link($this->domainsStorageDir)) {
            throw new \RuntimeException('Invalid private domains storage directory.');
        }

        $hostDir = $realBase . DIRECTORY_SEPARATOR . $safeHost;
        if (!is_dir($hostDir)) {
            if (is_link($hostDir)) {
                throw new \RuntimeException('Domain storage path must not be a symlink.');
            }
            if (!@mkdir($hostDir, 0750, true) && !is_dir($hostDir)) {
                throw new \RuntimeException('Failed to create domain storage directory.');
            }
        }

        $realHostDir = realpath($hostDir);
        if ($realHostDir === false || !str_starts_with($realHostDir, $realBase . DIRECTORY_SEPARATOR)) {
            throw new \RuntimeException('Domain storage directory failed confinement verification.');
        }

        return $realHostDir;
    }

    private function ensureFormsDir(string $safeHost, bool $syncedCache): string
    {
        $hostDir = $this->ensureHostDir($safeHost);
        $formsDir = $hostDir . DIRECTORY_SEPARATOR . 'forms';
        if (!is_dir($formsDir)) {
            if (is_link($formsDir)) {
                throw new \RuntimeException('Domain forms directory must not be a symlink.');
            }
            if (!@mkdir($formsDir, 0750, true) && !is_dir($formsDir)) {
                throw new \RuntimeException('Failed to create domain forms directory.');
            }
        }

        if ($syncedCache) {
            $syncedDir = $formsDir . DIRECTORY_SEPARATOR . '_synced';
            if (!is_dir($syncedDir)) {
                if (is_link($syncedDir)) {
                    throw new \RuntimeException('Domain synced forms directory must not be a symlink.');
                }
                if (!@mkdir($syncedDir, 0750, true) && !is_dir($syncedDir)) {
                    throw new \RuntimeException('Failed to create domain synced forms directory.');
                }
            }
            return $syncedDir;
        }

        return $formsDir;
    }

    private function resolveFormsDirPath(string $safeHost, bool $syncedCache): string
    {
        $base = $this->domainsStorageDir . DIRECTORY_SEPARATOR . $safeHost . DIRECTORY_SEPARATOR . 'forms';
        return $syncedCache ? ($base . DIRECTORY_SEPARATOR . '_synced') : $base;
    }

    private function resolveFormPath(string $safeHost, string $safeId, bool $syncedCache): string
    {
        return $this->resolveFormsDirPath($safeHost, $syncedCache) . DIRECTORY_SEPARATOR . $safeId . '.json';
    }

    private function resolveSqlitePath(string $safeHost): string
    {
        return $this->domainsStorageDir . DIRECTORY_SEPARATOR . $safeHost . DIRECTORY_SEPARATOR . 'forms.sqlite';
    }

    private function sanitizeHost(string $rawHost): string
    {
        try {
            return SafePath::sanitizeHost($rawHost);
        } catch (CacheSecurityException $e) {
            throw new \InvalidArgumentException('Invalid domain host: ' . $e->getMessage(), 0, $e);
        }
    }

    private function sanitizeFormId(string $rawId): string
    {
        $id = strtolower(trim($rawId));
        if (!FormSchemaValidator::isValidSlug($id)) {
            throw new \InvalidArgumentException('Invalid form_id. Must match ^[a-z0-9][a-z0-9_-]{0,63}$.');
        }
        return $id;
    }
}
