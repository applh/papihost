<?php
declare(strict_types=1);

namespace PapiHost;

use PapiHost\Core\AgentConfig;
use PapiHost\Core\HardenedHttpClient;
use PapiHost\Core\SqliteConnectionFactory;
use PapiHost\Domains\ProxySecurityGuard;

/**
 * Per-member SQLite-backed scheduled webhooks & signed outbound webhook delivery
 * with SSRF validation, idempotency_key deduplication, dead-letter tracking,
 * status filtering, replay/reset, and execution history.
 */
final class ScheduleManager
{
    private const MAX_SCHEDULES_PER_MEMBER = 25;
    private const MIN_INTERVAL_SECONDS = 60;
    private const DEFAULT_MAX_RETRIES = 3;
    private const MAX_RETRIES_LIMIT = 10;
    private const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

    /** @var string[] */
    private const VALID_STATUSES = ['active', 'paused', 'dead_letter'];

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
            throw new McpException(McpException::INTERNAL_ERROR, 'PDO SQLite extension is required for schedules.');
        }

        $dataDir = AgentConfig::dataDir($this->config);
        if (!is_dir($dataDir)) {
            @mkdir($dataDir, 0750, true);
        }
        $dbPath = $dataDir . DIRECTORY_SEPARATOR . 'schedules.sqlite';
        $journalMode = (string) ($this->config['cache']['sqlite_journal_mode'] ?? 'DELETE');
        $pdo = SqliteConnectionFactory::open($dbPath, $journalMode, 5000, 'NORMAL', 0640);
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS workspace_schedules (
                id TEXT PRIMARY KEY,
                member_id TEXT NOT NULL,
                name TEXT NOT NULL,
                url TEXT NOT NULL,
                method TEXT NOT NULL DEFAULT "POST",
                interval_seconds INTEGER NOT NULL DEFAULT 300,
                headers_json TEXT NOT NULL DEFAULT "{}",
                payload_json TEXT NULL,
                signing_secret TEXT NULL,
                idempotency_key TEXT NULL,
                status TEXT NOT NULL DEFAULT "active",
                attempts INTEGER NOT NULL DEFAULT 0,
                max_retries INTEGER NOT NULL DEFAULT 3,
                enabled INTEGER NOT NULL DEFAULT 1,
                next_run_at INTEGER NOT NULL,
                last_run_at TEXT NULL,
                last_status INTEGER NULL,
                last_error TEXT NULL,
                dead_lettered_at TEXT NULL,
                run_count INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NULL
            );
            CREATE TABLE IF NOT EXISTS workspace_schedule_runs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                schedule_id TEXT NOT NULL,
                member_id TEXT NOT NULL,
                status TEXT NOT NULL,
                http_status INTEGER NULL,
                duration_ms INTEGER NOT NULL DEFAULT 0,
                error TEXT NULL,
                response_preview TEXT NULL,
                created_at TEXT NOT NULL
            );'
        );

        $this->ensureSchemaMigrations($pdo);

        $this->pdo = $pdo;
        return $pdo;
    }

    private function ensureSchemaMigrations(\PDO $pdo): void
    {
        $colsStmt = $pdo->query('PRAGMA table_info(workspace_schedules)');
        $existingColumns = [];
        if ($colsStmt !== false) {
            foreach ($colsStmt->fetchAll() as $col) {
                if (is_array($col) && isset($col['name'])) {
                    $existingColumns[(string) $col['name']] = true;
                }
            }
        }

        $migrations = [
            'idempotency_key' => 'ALTER TABLE workspace_schedules ADD COLUMN idempotency_key TEXT NULL',
            'status' => 'ALTER TABLE workspace_schedules ADD COLUMN status TEXT NOT NULL DEFAULT "active"',
            'attempts' => 'ALTER TABLE workspace_schedules ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0',
            'max_retries' => 'ALTER TABLE workspace_schedules ADD COLUMN max_retries INTEGER NOT NULL DEFAULT 3',
            'last_error' => 'ALTER TABLE workspace_schedules ADD COLUMN last_error TEXT NULL',
            'dead_lettered_at' => 'ALTER TABLE workspace_schedules ADD COLUMN dead_lettered_at TEXT NULL',
            'updated_at' => 'ALTER TABLE workspace_schedules ADD COLUMN updated_at TEXT NULL',
        ];

        $addedStatus = false;
        foreach ($migrations as $colName => $ddl) {
            if (!isset($existingColumns[$colName])) {
                $pdo->exec($ddl);
                if ($colName === 'status') {
                    $addedStatus = true;
                }
            }
        }

        if ($addedStatus) {
            $pdo->exec('UPDATE workspace_schedules SET status = "paused" WHERE enabled = 0 AND status = "active"');
        }

        $pdo->exec(
            'CREATE UNIQUE INDEX IF NOT EXISTS idx_workspace_schedules_member_idempotency
                ON workspace_schedules (member_id, idempotency_key)
                WHERE idempotency_key IS NOT NULL AND idempotency_key != "";
             CREATE INDEX IF NOT EXISTS idx_workspace_schedules_member_status
                ON workspace_schedules (member_id, status);
             CREATE INDEX IF NOT EXISTS idx_workspace_schedules_due
                ON workspace_schedules (enabled, status, next_run_at);'
        );
    }

    private function validateWebhookUrl(string $rawUrl): string
    {
        try {
            $resolved = ProxySecurityGuard::resolveAndValidateTarget($rawUrl);
        } catch (\InvalidArgumentException $e) {
            throw new McpException(McpException::VALIDATION_ERROR, $e->getMessage(), [], 400);
        } catch (\RuntimeException $e) {
            throw new McpException(McpException::FORBIDDEN, $e->getMessage(), [], 403);
        }
        return $resolved['normalized_url'];
    }

    private function normalizeIdempotencyKey(mixed $raw): ?string
    {
        if ($raw === null) {
            return null;
        }
        if (!is_string($raw)) {
            throw new McpException(McpException::VALIDATION_ERROR, 'idempotency_key must be a string between 1 and 128 characters.', [], 400);
        }
        $trimmed = trim($raw);
        if ($trimmed === '') {
            return null;
        }
        if (strlen($trimmed) > self::MAX_IDEMPOTENCY_KEY_LENGTH) {
            throw new McpException(
                McpException::VALIDATION_ERROR,
                sprintf('idempotency_key must be at most %d characters.', self::MAX_IDEMPOTENCY_KEY_LENGTH),
                [],
                400
            );
        }
        if (preg_match('/[\x00-\x1F\x7F]/', $trimmed) === 1) {
            throw new McpException(McpException::VALIDATION_ERROR, 'idempotency_key must not contain control characters.', [], 400);
        }
        return $trimmed;
    }

    private function normalizeMaxRetries(mixed $raw): int
    {
        if ($raw === null || $raw === '') {
            return self::DEFAULT_MAX_RETRIES;
        }
        if (!is_int($raw) && !is_numeric($raw)) {
            throw new McpException(McpException::VALIDATION_ERROR, 'max_retries must be an integer between 0 and 10.', [], 400);
        }
        $val = (int) $raw;
        if ($val < 0 || $val > self::MAX_RETRIES_LIMIT) {
            throw new McpException(
                McpException::VALIDATION_ERROR,
                sprintf('max_retries must be between 0 and %d.', self::MAX_RETRIES_LIMIT),
                [],
                400
            );
        }
        return $val;
    }

    /**
     * @param array<string, mixed> $row
     * @return array<string, mixed>
     */
    private function formatScheduleRow(array $row): array
    {
        $enabled = ((int) ($row['enabled'] ?? 1)) === 1;
        $rawStatus = isset($row['status']) && is_string($row['status']) && trim($row['status']) !== ''
            ? trim($row['status'])
            : ($enabled ? 'active' : 'paused');

        return [
            'id' => (string) $row['id'],
            'name' => (string) $row['name'],
            'url' => (string) $row['url'],
            'method' => (string) $row['method'],
            'interval_seconds' => (int) $row['interval_seconds'],
            'enabled' => $enabled,
            'status' => $rawStatus,
            'attempts' => (int) ($row['attempts'] ?? 0),
            'max_retries' => (int) ($row['max_retries'] ?? self::DEFAULT_MAX_RETRIES),
            'idempotency_key' => isset($row['idempotency_key']) && is_string($row['idempotency_key']) && $row['idempotency_key'] !== ''
                ? $row['idempotency_key']
                : null,
            'has_signing_secret' => is_string($row['signing_secret'] ?? null) && $row['signing_secret'] !== '',
            'next_run_at' => gmdate('c', (int) $row['next_run_at']),
            'last_run_at' => $row['last_run_at'] !== null ? (string) $row['last_run_at'] : null,
            'last_status' => $row['last_status'] !== null ? (int) $row['last_status'] : null,
            'last_error' => isset($row['last_error']) && $row['last_error'] !== null ? (string) $row['last_error'] : null,
            'dead_lettered_at' => isset($row['dead_lettered_at']) && $row['dead_lettered_at'] !== null ? (string) $row['dead_lettered_at'] : null,
            'run_count' => (int) $row['run_count'],
            'created_at' => (string) $row['created_at'],
            'updated_at' => isset($row['updated_at']) && $row['updated_at'] !== null ? (string) $row['updated_at'] : null,
        ];
    }

    /**
     * @return array<string, mixed>|null
     */
    private function findByIdempotencyKey(\PDO $pdo, string $memberId, string $idempotencyKey): ?array
    {
        $stmt = $pdo->prepare(
            'SELECT * FROM workspace_schedules WHERE member_id = ? AND idempotency_key = ? LIMIT 1'
        );
        $stmt->execute([$memberId, $idempotencyKey]);
        $row = $stmt->fetch();
        return is_array($row) ? $row : null;
    }

    /**
     * @param array<string, mixed> $input
     * @return array<string, mixed>
     */
    public function createSchedule(string $memberId, array $input, bool $dryRun = false): array
    {
        if ($this->security->isReadOnly() && !$dryRun) {
            throw new McpException(McpException::FORBIDDEN, 'Host is configured in read-only mode.', [], 403);
        }

        $url = $this->validateWebhookUrl((string) ($input['url'] ?? ''));
        $name = mb_substr(trim((string) ($input['name'] ?? 'Scheduled Webhook')), 0, 80, 'UTF-8');
        if ($name === '') {
            $name = 'Scheduled Webhook';
        }
        $method = strtoupper(trim((string) ($input['method'] ?? 'POST')));
        if (!in_array($method, ['GET', 'POST', 'PUT', 'PATCH'], true)) {
            throw new McpException(McpException::VALIDATION_ERROR, 'Unsupported webhook HTTP method.');
        }

        $interval = max(self::MIN_INTERVAL_SECONDS, (int) ($input['interval_seconds'] ?? 300));
        $headers = is_array($input['headers'] ?? null) ? $input['headers'] : [];
        $payloadJson = array_key_exists('payload', $input) ? (json_encode($input['payload'], JSON_UNESCAPED_SLASHES) ?: null) : null;
        $signingSecret = is_string($input['signing_secret'] ?? null) && trim($input['signing_secret']) !== ''
            ? trim($input['signing_secret'])
            : null;
        $idempotencyKey = $this->normalizeIdempotencyKey($input['idempotency_key'] ?? null);
        $maxRetries = $this->normalizeMaxRetries($input['max_retries'] ?? null);
        $enabled = array_key_exists('enabled', $input) ? (bool) $input['enabled'] : true;
        $status = $enabled ? 'active' : 'paused';

        $pdo = $this->connect();
        if ($idempotencyKey !== null) {
            $existing = $this->findByIdempotencyKey($pdo, $memberId, $idempotencyKey);
            if ($existing !== null) {
                $formatted = $this->formatScheduleRow($existing);
                $response = array_merge(
                    [
                        'ok' => true,
                        'deduplicated' => true,
                    ],
                    $formatted,
                    ['schedule' => $formatted]
                );
                if ($dryRun) {
                    $response['dry_run'] = true;
                    $response['would_create'] = false;
                }
                return $response;
            }
        }

        $now = time();
        $nextRun = $now + $interval;
        if ($dryRun) {
            return [
                'ok' => true,
                'dry_run' => true,
                'deduplicated' => false,
                'would_create' => true,
                'name' => $name,
                'url' => $url,
                'method' => $method,
                'interval_seconds' => $interval,
                'enabled' => $enabled,
                'status' => $status,
                'attempts' => 0,
                'max_retries' => $maxRetries,
                'idempotency_key' => $idempotencyKey,
                'has_signing_secret' => $signingSecret !== null,
                'next_run_at' => gmdate('c', $nextRun),
            ];
        }

        $countStmt = $pdo->prepare('SELECT COUNT(*) FROM workspace_schedules WHERE member_id = ?');
        $countStmt->execute([$memberId]);
        if ((int) $countStmt->fetchColumn() >= self::MAX_SCHEDULES_PER_MEMBER) {
            throw new McpException(McpException::QUOTA_EXCEEDED, 'Maximum schedule count reached for this workspace.', [], 413);
        }

        $id = 'sch_' . bin2hex(random_bytes(6));
        $nowIso = gmdate('c', $now);
        $stmt = $pdo->prepare(
            'INSERT INTO workspace_schedules
             (id, member_id, name, url, method, interval_seconds, headers_json, payload_json, signing_secret, idempotency_key, status, attempts, max_retries, enabled, next_run_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)'
        );

        try {
            $stmt->execute([
                $id,
                $memberId,
                $name,
                $url,
                $method,
                $interval,
                json_encode($headers, JSON_UNESCAPED_SLASHES) ?: '{}',
                $payloadJson,
                $signingSecret,
                $idempotencyKey,
                $status,
                $maxRetries,
                $enabled ? 1 : 0,
                $nextRun,
                $nowIso,
                $nowIso,
            ]);
        } catch (\PDOException $e) {
            // Handle concurrent idempotency_key race atomically by returning the winning row.
            if ($idempotencyKey !== null && ($e->getCode() === '23000' || str_contains(strtoupper($e->getMessage()), 'UNIQUE'))) {
                $existing = $this->findByIdempotencyKey($pdo, $memberId, $idempotencyKey);
                if ($existing !== null) {
                    $formatted = $this->formatScheduleRow($existing);
                    return array_merge(
                        [
                            'ok' => true,
                            'deduplicated' => true,
                        ],
                        $formatted,
                        ['schedule' => $formatted]
                    );
                }
            }
            throw $e;
        }

        $createdRow = [
            'id' => $id,
            'member_id' => $memberId,
            'name' => $name,
            'url' => $url,
            'method' => $method,
            'interval_seconds' => $interval,
            'signing_secret' => $signingSecret,
            'idempotency_key' => $idempotencyKey,
            'status' => $status,
            'attempts' => 0,
            'max_retries' => $maxRetries,
            'enabled' => $enabled ? 1 : 0,
            'next_run_at' => $nextRun,
            'last_run_at' => null,
            'last_status' => null,
            'last_error' => null,
            'dead_lettered_at' => null,
            'run_count' => 0,
            'created_at' => $nowIso,
            'updated_at' => $nowIso,
        ];
        $formatted = $this->formatScheduleRow($createdRow);

        return array_merge(
            [
                'ok' => true,
                'deduplicated' => false,
            ],
            $formatted,
            ['schedule' => $formatted]
        );
    }

    /**
     * @return array<string, mixed>
     */
    public function listSchedules(string $memberId, string $statusFilter = ''): array
    {
        $normalizedFilter = strtolower(trim($statusFilter));
        if ($normalizedFilter === '') {
            $normalizedFilter = 'all';
        }
        if ($normalizedFilter !== 'all' && !in_array($normalizedFilter, self::VALID_STATUSES, true)) {
            throw new McpException(
                McpException::VALIDATION_ERROR,
                'Invalid status filter. Allowed values: all, active, paused, dead_letter.',
                [],
                400
            );
        }

        $pdo = $this->connect();
        $stmt = $pdo->prepare('SELECT * FROM workspace_schedules WHERE member_id = ? ORDER BY created_at DESC');
        $stmt->execute([$memberId]);

        $countsByStatus = [
            'active' => 0,
            'paused' => 0,
            'dead_letter' => 0,
        ];
        $schedules = [];
        foreach ($stmt->fetchAll() as $row) {
            if (!is_array($row)) {
                continue;
            }
            $formatted = $this->formatScheduleRow($row);
            $rowStatus = (string) $formatted['status'];
            if (array_key_exists($rowStatus, $countsByStatus)) {
                $countsByStatus[$rowStatus]++;
            } else {
                $countsByStatus[$rowStatus] = 1;
            }
            if ($normalizedFilter === 'all' || $rowStatus === $normalizedFilter) {
                $schedules[] = $formatted;
            }
        }

        return [
            'count' => count($schedules),
            'status_filter' => $normalizedFilter,
            'counts_by_status' => $countsByStatus,
            'schedules' => $schedules,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function deleteSchedule(string $memberId, string $scheduleId, bool $dryRun = false): array
    {
        if ($this->security->isReadOnly() && !$dryRun) {
            throw new McpException(McpException::FORBIDDEN, 'Host is configured in read-only mode.', [], 403);
        }
        $cleanId = trim($scheduleId);
        if ($cleanId === '') {
            throw new McpException(McpException::VALIDATION_ERROR, 'schedule_id is required.');
        }
        if ($dryRun) {
            return ['dry_run' => true, 'schedule_id' => $cleanId];
        }
        $pdo = $this->connect();
        $stmt = $pdo->prepare('DELETE FROM workspace_schedules WHERE id = ? AND member_id = ?');
        $stmt->execute([$cleanId, $memberId]);
        if ($stmt->rowCount() === 0) {
            throw new McpException(McpException::FILE_NOT_FOUND, "Schedule '{$cleanId}' not found.", [], 404);
        }
        $runsStmt = $pdo->prepare('DELETE FROM workspace_schedule_runs WHERE schedule_id = ? AND member_id = ?');
        $runsStmt->execute([$cleanId, $memberId]);
        return ['ok' => true, 'schedule_id' => $cleanId, 'deleted' => true];
    }

    /**
     * @return array<string, mixed>
     */
    public function listRuns(string $memberId, string $scheduleId = '', int $limit = 30): array
    {
        $pdo = $this->connect();
        $safeLimit = max(1, min(100, $limit));
        $cleanId = trim($scheduleId);
        if ($cleanId !== '') {
            $stmt = $pdo->prepare(
                'SELECT * FROM workspace_schedule_runs WHERE member_id = ? AND schedule_id = ? ORDER BY id DESC LIMIT ?'
            );
            $stmt->bindValue(1, $memberId, \PDO::PARAM_STR);
            $stmt->bindValue(2, $cleanId, \PDO::PARAM_STR);
            $stmt->bindValue(3, $safeLimit, \PDO::PARAM_INT);
            $stmt->execute();
        } else {
            $stmt = $pdo->prepare(
                'SELECT * FROM workspace_schedule_runs WHERE member_id = ? ORDER BY id DESC LIMIT ?'
            );
            $stmt->bindValue(1, $memberId, \PDO::PARAM_STR);
            $stmt->bindValue(2, $safeLimit, \PDO::PARAM_INT);
            $stmt->execute();
        }
        $runs = $stmt->fetchAll();
        return ['count' => count($runs), 'runs' => $runs];
    }

    /**
     * @return array<string, mixed>
     */
    public function runNow(string $memberId, string $scheduleId, bool $dryRun = false, bool $resetDeadLetter = false): array
    {
        if ($this->security->isReadOnly() && !$dryRun) {
            throw new McpException(McpException::FORBIDDEN, 'Host is configured in read-only mode.', [], 403);
        }

        $cleanId = trim($scheduleId);
        if ($cleanId === '') {
            throw new McpException(McpException::VALIDATION_ERROR, 'schedule_id is required.');
        }

        $pdo = $this->connect();
        $stmt = $pdo->prepare('SELECT * FROM workspace_schedules WHERE id = ? AND member_id = ? LIMIT 1');
        $stmt->execute([$cleanId, $memberId]);
        $row = $stmt->fetch();
        if (!is_array($row)) {
            throw new McpException(McpException::FILE_NOT_FOUND, 'Schedule not found.', [], 404);
        }

        $formatted = $this->formatScheduleRow($row);
        $currentStatus = (string) $formatted['status'];

        if ($dryRun) {
            return [
                'dry_run' => true,
                'schedule_id' => (string) $row['id'],
                'url' => (string) $row['url'],
                'status' => $currentStatus,
                'attempts' => (int) $formatted['attempts'],
                'max_retries' => (int) $formatted['max_retries'],
                'last_error' => $formatted['last_error'],
                'reset_dead_letter' => $resetDeadLetter,
                'would_reset_dead_letter' => $resetDeadLetter && $currentStatus === 'dead_letter',
                'requires_reset_dead_letter' => !$resetDeadLetter && $currentStatus === 'dead_letter',
            ];
        }

        if ($currentStatus === 'dead_letter' && !$resetDeadLetter) {
            throw new McpException(
                McpException::CONFLICT,
                sprintf(
                    "Schedule '%s' is in dead_letter status (%d/%d attempts). Pass reset_dead_letter: true or call papihost_workspace_schedule_replay to reset and replay.",
                    (string) $row['id'],
                    (int) $formatted['attempts'],
                    (int) $formatted['max_retries']
                ),
                [
                    'schedule_id' => (string) $row['id'],
                    'status' => 'dead_letter',
                    'attempts' => (int) $formatted['attempts'],
                    'max_retries' => (int) $formatted['max_retries'],
                    'last_error' => $formatted['last_error'],
                ],
                409
            );
        }

        $replayedFromDeadLetter = false;
        if ($resetDeadLetter) {
            $replayedFromDeadLetter = $currentStatus === 'dead_letter';
            $nowIso = gmdate('c');
            $resetStmt = $pdo->prepare(
                'UPDATE workspace_schedules
                 SET status = "active", enabled = 1, attempts = 0, last_error = NULL, dead_lettered_at = NULL, updated_at = ?
                 WHERE id = ? AND member_id = ?'
            );
            $resetStmt->execute([$nowIso, $cleanId, $memberId]);
            $row['status'] = 'active';
            $row['enabled'] = 1;
            $row['attempts'] = 0;
            $row['last_error'] = null;
            $row['dead_lettered_at'] = null;
            $row['updated_at'] = $nowIso;
        }

        $result = $this->executeRow($pdo, $row);
        if ($resetDeadLetter) {
            $result['replayed_from_dead_letter'] = $replayedFromDeadLetter;
        }
        return $result;
    }

    /**
     * Reset a dead-letter (or paused/errored) schedule back to active with attempts = 0,
     * preserving schedule ID and full execution history, with optional dry_run and immediate execution.
     *
     * @return array<string, mixed>
     */
    public function replaySchedule(
        string $memberId,
        string $scheduleId,
        bool $runImmediately = false,
        bool $dryRun = false
    ): array {
        if ($this->security->isReadOnly() && !$dryRun) {
            throw new McpException(McpException::FORBIDDEN, 'Host is configured in read-only mode.', [], 403);
        }

        $cleanId = trim($scheduleId);
        if ($cleanId === '') {
            throw new McpException(McpException::VALIDATION_ERROR, 'schedule_id is required.');
        }

        $pdo = $this->connect();
        $stmt = $pdo->prepare('SELECT * FROM workspace_schedules WHERE id = ? AND member_id = ? LIMIT 1');
        $stmt->execute([$cleanId, $memberId]);
        $row = $stmt->fetch();
        if (!is_array($row)) {
            throw new McpException(McpException::FILE_NOT_FOUND, "Schedule '{$cleanId}' not found.", [], 404);
        }

        $before = $this->formatScheduleRow($row);
        $previousStatus = (string) $before['status'];
        $previousAttempts = (int) $before['attempts'];
        $previousError = $before['last_error'];
        $wasDeadLetter = $previousStatus === 'dead_letter';

        if ($dryRun) {
            return [
                'ok' => true,
                'dry_run' => true,
                'schedule_id' => $cleanId,
                'was_dead_letter' => $wasDeadLetter,
                'current_status' => $previousStatus,
                'current_attempts' => $previousAttempts,
                'max_retries' => (int) $before['max_retries'],
                'previous_error' => $previousError,
                'would_reset_attempts_to' => 0,
                'would_set_status' => 'active',
                'would_run_immediately' => $runImmediately,
                'run_history_preserved' => true,
                'schedule' => $before,
            ];
        }

        $now = time();
        $nowIso = gmdate('c', $now);
        $upd = $pdo->prepare(
            'UPDATE workspace_schedules
             SET status = "active", enabled = 1, attempts = 0, last_error = NULL, dead_lettered_at = NULL, next_run_at = ?, updated_at = ?
             WHERE id = ? AND member_id = ?'
        );
        $upd->execute([$now, $nowIso, $cleanId, $memberId]);

        $stmt->execute([$cleanId, $memberId]);
        $afterRow = $stmt->fetch();
        if (!is_array($afterRow)) {
            throw new McpException(McpException::FILE_NOT_FOUND, "Schedule '{$cleanId}' not found.", [], 404);
        }

        $execution = null;
        if ($runImmediately) {
            $execution = $this->executeRow($pdo, $afterRow);
            $stmt->execute([$cleanId, $memberId]);
            $reloaded = $stmt->fetch();
            if (is_array($reloaded)) {
                $afterRow = $reloaded;
            }
        }

        return [
            'ok' => true,
            'schedule_id' => $cleanId,
            'replayed' => true,
            'was_dead_letter' => $wasDeadLetter,
            'previous_status' => $previousStatus,
            'previous_attempts' => $previousAttempts,
            'previous_error' => $previousError,
            'run_history_preserved' => true,
            'schedule' => $this->formatScheduleRow($afterRow),
            'execution' => $execution,
        ];
    }

    /**
     * @param array<string, mixed> $input
     * @return array<string, mixed>
     */
    public function sendWebhook(string $memberId, array $input, bool $dryRun = false): array
    {
        if ($this->security->isReadOnly() && !$dryRun) {
            throw new McpException(McpException::FORBIDDEN, 'Host is configured in read-only mode.', [], 403);
        }
        $url = $this->validateWebhookUrl((string) ($input['url'] ?? ''));
        $method = strtoupper(trim((string) ($input['method'] ?? 'POST')));
        if (!in_array($method, ['GET', 'POST', 'PUT', 'PATCH'], true)) {
            throw new McpException(McpException::VALIDATION_ERROR, 'Unsupported webhook HTTP method.');
        }
        $headers = is_array($input['headers'] ?? null) ? $input['headers'] : [];
        $body = array_key_exists('payload', $input) ? (json_encode($input['payload'], JSON_UNESCAPED_SLASHES) ?: '') : '';
        $secret = is_string($input['signing_secret'] ?? null) && trim($input['signing_secret']) !== ''
            ? trim($input['signing_secret'])
            : null;
        if ($dryRun) {
            return ['dry_run' => true, 'url' => $url, 'method' => $method, 'signed' => $secret !== null];
        }
        return $this->dispatchHttp($url, $method, $headers, $body, $secret);
    }

    /**
     * @return array<string, mixed>
     */
    public function tickDueSchedules(int $limit = 20): array
    {
        if ($this->security->isReadOnly()) {
            return [
                'ok' => true,
                'skipped' => true,
                'reason' => 'host_read_only',
                'processed' => 0,
                'results' => [],
            ];
        }

        $dataDir = AgentConfig::dataDir($this->config);
        $this->security->ensureDirectory($dataDir);
        $lockPath = rtrim($dataDir, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'schedules_tick.lock';
        $lockHandle = @fopen($lockPath, 'c+');
        if ($lockHandle === false) {
            return [
                'ok' => false,
                'skipped' => true,
                'reason' => 'lock_open_failed',
                'processed' => 0,
                'results' => [],
            ];
        }
        @chmod($lockPath, 0640);

        if (!@flock($lockHandle, LOCK_EX | LOCK_NB)) {
            @fclose($lockHandle);
            return [
                'ok' => true,
                'skipped' => true,
                'reason' => 'tick_locked',
                'processed' => 0,
                'results' => [],
            ];
        }

        try {
            $pdo = $this->connect();
            $safeLimit = max(1, min(100, $limit));
            $now = time();
            $stmt = $pdo->prepare(
                'SELECT * FROM workspace_schedules
                 WHERE enabled = 1 AND status = "active" AND next_run_at <= ?
                 ORDER BY next_run_at ASC LIMIT ?'
            );
            $stmt->bindValue(1, $now, \PDO::PARAM_INT);
            $stmt->bindValue(2, $safeLimit, \PDO::PARAM_INT);
            $stmt->execute();
            $due = $stmt->fetchAll();

            $claimStmt = $pdo->prepare(
                'UPDATE workspace_schedules
                 SET next_run_at = ?
                 WHERE id = ? AND enabled = 1 AND status = "active" AND next_run_at <= ?'
            );

            $results = [];
            foreach ($due as $row) {
                $interval = max(self::MIN_INTERVAL_SECONDS, (int) $row['interval_seconds']);
                $claimedNextRun = time() + $interval;
                $claimStmt->execute([$claimedNextRun, (string) $row['id'], $now]);
                if ($claimStmt->rowCount() !== 1) {
                    continue;
                }
                $results[] = $this->executeRow($pdo, $row, $claimedNextRun);
            }

            return [
                'ok' => true,
                'skipped' => false,
                'processed' => count($results),
                'results' => $results,
            ];
        } finally {
            @flock($lockHandle, LOCK_UN);
            @fclose($lockHandle);
        }
    }

    /**
     * @param array<string, mixed> $row
     * @return array<string, mixed>
     */
    private function executeRow(\PDO $pdo, array $row, ?int $claimedNextRun = null): array
    {
        $headers = json_decode((string) ($row['headers_json'] ?? '{}'), true);
        $res = $this->dispatchHttp(
            (string) $row['url'],
            (string) $row['method'],
            is_array($headers) ? $headers : [],
            is_string($row['payload_json'] ?? null) ? (string) $row['payload_json'] : '',
            is_string($row['signing_secret'] ?? null) && $row['signing_secret'] !== '' ? (string) $row['signing_secret'] : null
        );

        $now = time();
        $nowIso = gmdate('c', $now);
        $nextRun = $claimedNextRun ?? ($now + max(self::MIN_INTERVAL_SECONDS, (int) $row['interval_seconds']));

        $currentAttempts = (int) ($row['attempts'] ?? 0);
        $maxRetries = max(0, min(self::MAX_RETRIES_LIMIT, (int) ($row['max_retries'] ?? self::DEFAULT_MAX_RETRIES)));
        $currentStatus = isset($row['status']) && is_string($row['status']) && trim($row['status']) !== ''
            ? trim($row['status'])
            : (((int) ($row['enabled'] ?? 1)) === 1 ? 'active' : 'paused');
        $currentEnabled = (int) ($row['enabled'] ?? 1);

        $deadLettered = false;
        if ($res['ok']) {
            $newAttempts = 0;
            $newLastError = null;
            $newStatus = $currentStatus === 'dead_letter' ? 'active' : $currentStatus;
            $newEnabled = $currentStatus === 'dead_letter' ? 1 : $currentEnabled;
            $newDeadLetteredAt = null;
        } else {
            $newAttempts = $currentAttempts + 1;
            $newLastError = $res['error'] ?? 'Webhook delivery failed.';
            if ($newAttempts >= $maxRetries) {
                $deadLettered = true;
                $newStatus = 'dead_letter';
                $newEnabled = 0;
                $newDeadLetteredAt = $nowIso;
            } else {
                $newStatus = $currentStatus;
                $newEnabled = $currentEnabled;
                $newDeadLetteredAt = isset($row['dead_lettered_at']) && $row['dead_lettered_at'] !== null
                    ? (string) $row['dead_lettered_at']
                    : null;
            }
        }

        $upd = $pdo->prepare(
            'UPDATE workspace_schedules
             SET last_run_at = ?, last_status = ?, last_error = ?, attempts = ?, status = ?, enabled = ?, dead_lettered_at = ?, run_count = run_count + 1, next_run_at = ?, updated_at = ?
             WHERE id = ?'
        );
        $upd->execute([
            $nowIso,
            $res['http_status'],
            $newLastError,
            $newAttempts,
            $newStatus,
            $newEnabled,
            $newDeadLetteredAt,
            $nextRun,
            $nowIso,
            (string) $row['id'],
        ]);

        $ins = $pdo->prepare(
            'INSERT INTO workspace_schedule_runs (schedule_id, member_id, status, http_status, duration_ms, error, response_preview, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        );
        $ins->execute([
            (string) $row['id'],
            (string) $row['member_id'],
            $res['ok'] ? 'ok' : ($deadLettered ? 'dead_letter' : 'error'),
            $res['http_status'],
            $res['duration_ms'],
            $res['error'],
            $res['response_preview'],
            $nowIso,
        ]);

        return array_merge(
            [
                'schedule_id' => (string) $row['id'],
                'status' => $newStatus,
                'attempts' => $newAttempts,
                'max_retries' => $maxRetries,
                'dead_lettered' => $deadLettered,
                'last_error' => $newLastError,
            ],
            $res
        );
    }

    /**
     * @param array<string, mixed> $headers
     * @return array{ok: bool, http_status: ?int, duration_ms: int, error: ?string, response_preview: ?string}
     */
    private function dispatchHttp(string $url, string $method, array $headers, string $body, ?string $signingSecret): array
    {
        $started = microtime(true);

        try {
            $resolved = ProxySecurityGuard::resolveAndValidateTarget($url);
        } catch (\Throwable $e) {
            return [
                'ok' => false,
                'http_status' => null,
                'duration_ms' => (int) round((microtime(true) - $started) * 1000),
                'error' => 'Webhook SSRF check blocked request: ' . $e->getMessage(),
                'response_preview' => null,
            ];
        }

        $blockedHeaderNames = ['host', 'content-length', 'transfer-encoding', 'connection'];
        $headerLines = ['Content-Type: application/json', 'User-Agent: PapiHost-Webhook/1.5'];
        foreach ($headers as $k => $v) {
            if (
                is_string($k)
                && is_scalar($v)
                && preg_match('/^[a-zA-Z0-9-]+$/', $k) === 1
                && !in_array(strtolower($k), $blockedHeaderNames, true)
            ) {
                $headerLines[] = $k . ': ' . str_replace(["\r", "\n", "\0"], '', (string) $v);
            }
        }
        if ($signingSecret !== null) {
            $ts = (string) time();
            $sig = hash_hmac('sha256', $ts . '.' . $body, $signingSecret);
            $headerLines[] = 'X-PapiHost-Timestamp: ' . $ts;
            $headerLines[] = 'X-PapiHost-Signature: sha256=' . $sig;
        }

        try {
            $resp = HardenedHttpClient::send([
                'method' => $method,
                'url' => $resolved['normalized_url'],
                'host' => $resolved['host'],
                'port' => $resolved['port'],
                'pinned_ip' => $resolved['pinned_ip'],
                'headers' => $headerLines,
                'body' => $method === 'GET' ? null : $body,
                'connect_timeout_sec' => 5,
                'timeout_sec' => 10,
                'max_bytes' => 65536,
            ]);
            $durationMs = (int) round((microtime(true) - $started) * 1000);
            $httpStatus = $resp['status'];
            $ok = $httpStatus >= 200 && $httpStatus < 300;
            return [
                'ok' => $ok,
                'http_status' => $httpStatus,
                'duration_ms' => $durationMs,
                'error' => $ok ? null : ('Webhook returned HTTP ' . $httpStatus),
                'response_preview' => substr($resp['body'], 0, 240),
            ];
        } catch (\Throwable $e) {
            return [
                'ok' => false,
                'http_status' => null,
                'duration_ms' => (int) round((microtime(true) - $started) * 1000),
                'error' => $e->getMessage(),
                'response_preview' => null,
            ];
        }
    }
}
