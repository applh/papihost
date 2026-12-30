<?php
declare(strict_types=1);

namespace PapiHost;

use PapiHost\Core\AgentConfig;

/**
 * Per-member SQLite-backed scheduled webhooks & signed outbound webhook delivery
 * with SSRF validation and execution history.
 */
final class ScheduleManager
{
    private const MAX_SCHEDULES_PER_MEMBER = 25;
    private const MIN_INTERVAL_SECONDS = 60;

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
        $pdo = new \PDO('sqlite:' . $dbPath, null, null, [
            \PDO::ATTR_ERRMODE => \PDO::ERRMODE_EXCEPTION,
            \PDO::ATTR_DEFAULT_FETCH_MODE => \PDO::FETCH_ASSOC,
        ]);
        $journalMode = strtoupper(trim((string) ($this->config['cache']['sqlite_journal_mode'] ?? 'DELETE')));
        if ($journalMode !== 'WAL' && $journalMode !== 'DELETE') {
            $journalMode = 'DELETE';
        }
        $pdo->exec('PRAGMA journal_mode = ' . $journalMode . ';');
        $pdo->exec('PRAGMA busy_timeout = 5000;');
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
                enabled INTEGER NOT NULL DEFAULT 1,
                next_run_at INTEGER NOT NULL,
                last_run_at TEXT NULL,
                last_status INTEGER NULL,
                run_count INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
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

        $this->pdo = $pdo;
        return $pdo;
    }

    private function validateWebhookUrl(string $rawUrl): string
    {
        $url = trim($rawUrl);
        $parts = parse_url($url);
        if (!is_array($parts) || !isset($parts['scheme'], $parts['host'])) {
            throw new McpException(McpException::VALIDATION_ERROR, 'Webhook URL is malformed.');
        }
        $scheme = strtolower((string) $parts['scheme']);
        if ($scheme !== 'https' && $scheme !== 'http') {
            throw new McpException(McpException::VALIDATION_ERROR, 'Webhook URL must use http:// or https://.');
        }
        $host = strtolower((string) $parts['host']);
        if ($host === 'localhost' || str_ends_with($host, '.localhost') || str_ends_with($host, '.internal') || str_ends_with($host, '.local')) {
            throw new McpException(McpException::FORBIDDEN, 'Loopback and internal webhook hostnames are blocked.', [], 403);
        }
        $ips = @gethostbynamel($host);
        if (is_array($ips)) {
            foreach ($ips as $ip) {
                if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false) {
                    throw new McpException(McpException::FORBIDDEN, 'Webhook target resolves to a private or reserved IP address.', [], 403);
                }
            }
        }
        return $url;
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

        $now = time();
        $nextRun = $now + $interval;
        if ($dryRun) {
            return [
                'dry_run' => true,
                'name' => $name,
                'url' => $url,
                'method' => $method,
                'interval_seconds' => $interval,
                'next_run_at' => gmdate('c', $nextRun),
            ];
        }

        $pdo = $this->connect();
        $countStmt = $pdo->prepare('SELECT COUNT(*) FROM workspace_schedules WHERE member_id = ?');
        $countStmt->execute([$memberId]);
        if ((int) $countStmt->fetchColumn() >= self::MAX_SCHEDULES_PER_MEMBER) {
            throw new McpException(McpException::QUOTA_EXCEEDED, 'Maximum schedule count reached for this workspace.', [], 413);
        }

        $id = 'sch_' . bin2hex(random_bytes(6));
        $nowIso = gmdate('c', $now);
        $stmt = $pdo->prepare(
            'INSERT INTO workspace_schedules
             (id, member_id, name, url, method, interval_seconds, headers_json, payload_json, signing_secret, enabled, next_run_at, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)'
        );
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
            $nextRun,
            $nowIso,
        ]);

        return [
            'ok' => true,
            'id' => $id,
            'name' => $name,
            'url' => $url,
            'method' => $method,
            'interval_seconds' => $interval,
            'has_signing_secret' => $signingSecret !== null,
            'next_run_at' => gmdate('c', $nextRun),
            'created_at' => $nowIso,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function listSchedules(string $memberId): array
    {
        $pdo = $this->connect();
        $stmt = $pdo->prepare('SELECT * FROM workspace_schedules WHERE member_id = ? ORDER BY created_at DESC');
        $stmt->execute([$memberId]);
        $schedules = [];
        foreach ($stmt->fetchAll() as $row) {
            $schedules[] = [
                'id' => (string) $row['id'],
                'name' => (string) $row['name'],
                'url' => (string) $row['url'],
                'method' => (string) $row['method'],
                'interval_seconds' => (int) $row['interval_seconds'],
                'enabled' => ((int) $row['enabled']) === 1,
                'has_signing_secret' => is_string($row['signing_secret'] ?? null) && $row['signing_secret'] !== '',
                'next_run_at' => gmdate('c', (int) $row['next_run_at']),
                'last_run_at' => $row['last_run_at'] !== null ? (string) $row['last_run_at'] : null,
                'last_status' => $row['last_status'] !== null ? (int) $row['last_status'] : null,
                'run_count' => (int) $row['run_count'],
                'created_at' => (string) $row['created_at'],
            ];
        }
        return [
            'count' => count($schedules),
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
    public function runNow(string $memberId, string $scheduleId, bool $dryRun = false): array
    {
        $pdo = $this->connect();
        $stmt = $pdo->prepare('SELECT * FROM workspace_schedules WHERE id = ? AND member_id = ? LIMIT 1');
        $stmt->execute([trim($scheduleId), $memberId]);
        $row = $stmt->fetch();
        if (!is_array($row)) {
            throw new McpException(McpException::FILE_NOT_FOUND, 'Schedule not found.', [], 404);
        }
        if ($dryRun) {
            return ['dry_run' => true, 'schedule_id' => (string) $row['id'], 'url' => (string) $row['url']];
        }
        return $this->executeRow($pdo, $row);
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
                'SELECT * FROM workspace_schedules WHERE enabled = 1 AND next_run_at <= ? ORDER BY next_run_at ASC LIMIT ?'
            );
            $stmt->bindValue(1, $now, \PDO::PARAM_INT);
            $stmt->bindValue(2, $safeLimit, \PDO::PARAM_INT);
            $stmt->execute();
            $due = $stmt->fetchAll();

            $claimStmt = $pdo->prepare(
                'UPDATE workspace_schedules SET next_run_at = ? WHERE id = ? AND enabled = 1 AND next_run_at <= ?'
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

        $upd = $pdo->prepare(
            'UPDATE workspace_schedules SET last_run_at = ?, last_status = ?, run_count = run_count + 1, next_run_at = ? WHERE id = ?'
        );
        $upd->execute([$nowIso, $res['http_status'], $nextRun, (string) $row['id']]);

        $ins = $pdo->prepare(
            'INSERT INTO workspace_schedule_runs (schedule_id, member_id, status, http_status, duration_ms, error, response_preview, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        );
        $ins->execute([
            (string) $row['id'],
            (string) $row['member_id'],
            $res['ok'] ? 'ok' : 'error',
            $res['http_status'],
            $res['duration_ms'],
            $res['error'],
            $res['response_preview'],
            $nowIso,
        ]);

        return array_merge(['schedule_id' => (string) $row['id']], $res);
    }

    /**
     * @param array<string, mixed> $headers
     * @return array{ok: bool, http_status: ?int, duration_ms: int, error: ?string, response_preview: ?string}
     */
    private function dispatchHttp(string $url, string $method, array $headers, string $body, ?string $signingSecret): array
    {
        $started = microtime(true);
        $headerLines = ['Content-Type: application/json', 'User-Agent: PapiHost-Webhook/1.4'];
        foreach ($headers as $k => $v) {
            if (is_string($k) && is_scalar($v) && preg_match('/^[a-zA-Z0-9-]+$/', $k) === 1) {
                $headerLines[] = $k . ': ' . str_replace(["\r", "\n"], '', (string) $v);
            }
        }
        if ($signingSecret !== null) {
            $ts = (string) time();
            $sig = hash_hmac('sha256', $ts . '.' . $body, $signingSecret);
            $headerLines[] = 'X-PapiHost-Timestamp: ' . $ts;
            $headerLines[] = 'X-PapiHost-Signature: sha256=' . $sig;
        }

        $ctx = stream_context_create([
            'http' => [
                'method' => $method,
                'header' => implode("\r\n", $headerLines),
                'content' => $method === 'GET' ? '' : $body,
                'timeout' => 10,
                'ignore_errors' => true,
            ],
        ]);

        $raw = @file_get_contents($url, false, $ctx);
        $durationMs = (int) round((microtime(true) - $started) * 1000);
        $httpStatus = null;
        if (isset($http_response_header) && is_array($http_response_header) && isset($http_response_header[0])) {
            if (preg_match('/HTTP\/\S+\s+(\d{3})/', (string) $http_response_header[0], $m) === 1) {
                $httpStatus = (int) $m[1];
            }
        }

        if ($raw === false) {
            return [
                'ok' => false,
                'http_status' => $httpStatus,
                'duration_ms' => $durationMs,
                'error' => 'Webhook HTTP delivery failed.',
                'response_preview' => null,
            ];
        }

        $ok = $httpStatus !== null && $httpStatus >= 200 && $httpStatus < 300;
        return [
            'ok' => $ok,
            'http_status' => $httpStatus,
            'duration_ms' => $durationMs,
            'error' => $ok ? null : ('Webhook returned HTTP ' . ($httpStatus ?? 0)),
            'response_preview' => substr($raw, 0, 240),
        ];
    }
}
