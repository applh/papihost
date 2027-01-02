<?php
declare(strict_types=1);

namespace PapiHost;

use PDO;

/**
 * Redacted CI Build & Test Status Ingest and Query Manager (PapiHost v1.8.1).
 *
 * Security & retention guarantees:
 * - Dedicated non-MCP ci_ingest bearer scope (enforced in FrontController + Security)
 * - Unconditionally excludes Secret Scanning alerts and rejects raw log blobs / artifact URLs
 * - Strips trailing "Post job cleanup." noise, centers error excerpt on "##[error]", redacts secrets/DSNs, and caps to 2048 bytes
 * - Enforces finite numeric bounds on test counts & duration_ms
 * - Bounded retention: max 50 runs per project and 30-day TTL (pruned automatically on ingest)
 */
final class CiStatusManager
{
    public const MAX_INGEST_BODY_BYTES = 16384;
    public const MAX_ERROR_TAIL_BYTES = 2048;
    public const DEFAULT_MAX_RUNS_PER_PROJECT = 50;
    public const DEFAULT_RETENTION_DAYS = 30;
    public const MAX_METRIC_VALUE = 10000000;

    /** @var string[] */
    public const ALLOWED_STATUSES = [
        'queued',
        'in_progress',
        'success',
        'failure',
        'cancelled',
        'timed_out',
        'skipped',
        'neutral',
    ];

    /** @var string[] */
    private const FORBIDDEN_PAYLOAD_KEYS = [
        'raw_log',
        'raw_logs',
        'full_log',
        'logs',
        'artifact_url',
        'artifacts_url',
        'logs_url',
        'download_url',
        'secret_scanning_alerts',
    ];

    private AgentHubManager $hub;
    /** @var array<string, mixed> */
    private array $config;
    private bool $schemaReady = false;

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(AgentHubManager $hub, array $config)
    {
        $this->hub = $hub;
        $this->config = $config;
    }

    /**
     * Ingests a compact, redacted CI build/test status payload.
     *
     * @param array<string, mixed> $payload
     * @param array<string, mixed> $authMeta
     * @return array<string, mixed>
     */
    public function ingest(array $payload, array $authMeta = []): array
    {
        foreach (self::FORBIDDEN_PAYLOAD_KEYS as $forbiddenKey) {
            if (array_key_exists($forbiddenKey, $payload) && $payload[$forbiddenKey] !== null && $payload[$forbiddenKey] !== '' && $payload[$forbiddenKey] !== []) {
                throw new \InvalidArgumentException(sprintf(
                    'Field "%s" is not permitted in CI status ingest; submit only compact metadata and short_redacted_error_tail.',
                    $forbiddenKey
                ));
            }
        }

        // Unconditionally exclude Secret Scanning alerts
        $alertSignals = strtolower(implode(' ', [
            (string) ($payload['alert_type'] ?? ''),
            (string) ($payload['category'] ?? ''),
            (string) ($payload['event'] ?? ''),
            (string) ($payload['workflow'] ?? ''),
        ]));
        if (
            str_contains($alertSignals, 'secret_scanning')
            || str_contains($alertSignals, 'secret-scanning')
            || str_contains($alertSignals, 'code_scanning_secret')
        ) {
            throw new \InvalidArgumentException('Secret scanning alerts are unconditionally excluded from CI status ingest.');
        }

        $projectName = trim((string) ($payload['project_name'] ?? ''));
        if ($projectName === '' || preg_match(AgentHubCollabManager::PROJECT_NAME_REGEX, $projectName) !== 1) {
            throw new \InvalidArgumentException('Invalid project_name: must be 2-64 alphanumeric, dot, underscore, or hyphen characters.');
        }
        $projectKey = strtolower($projectName);

        $workflow = trim((string) ($payload['workflow'] ?? ''));
        if ($workflow === '' || strlen($workflow) > 120) {
            throw new \InvalidArgumentException('workflow is required (1-120 characters).');
        }

        $status = strtolower(trim((string) ($payload['status'] ?? '')));
        if (!in_array($status, self::ALLOWED_STATUSES, true)) {
            throw new \InvalidArgumentException('Invalid status. Allowed: ' . implode(', ', self::ALLOWED_STATUSES));
        }

        $branch = substr(trim((string) ($payload['branch'] ?? 'main')), 0, 120);
        if ($branch === '') {
            $branch = 'main';
        }

        $commitSha = strtolower(trim((string) ($payload['commit_sha'] ?? '')));
        if ($commitSha !== '' && preg_match('/^[a-f0-9]{7,40}$/', $commitSha) !== 1) {
            throw new \InvalidArgumentException('commit_sha must be 7-40 hex characters.');
        }

        $repo = substr(trim((string) ($payload['repo'] ?? '')), 0, 140);
        if ($repo !== '' && preg_match('/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/', $repo) !== 1) {
            throw new \InvalidArgumentException('repo must use "owner/repo" format.');
        }

        $externalRunId = substr(trim((string) ($payload['run_id'] ?? '')), 0, 80);
        $passedCount = self::sanitizeBoundedMetric($payload['passed_count'] ?? 0, 'passed_count');
        $failedCount = self::sanitizeBoundedMetric($payload['failed_count'] ?? 0, 'failed_count');
        $skippedCount = self::sanitizeBoundedMetric($payload['skipped_count'] ?? 0, 'skipped_count');
        $durationMs = self::sanitizeBoundedMetric($payload['duration_ms'] ?? 0, 'duration_ms');

        $rawTail = (string) ($payload['short_redacted_error_tail'] ?? '');
        $sanitizedTail = self::sanitizeErrorTail($rawTail, self::MAX_ERROR_TAIL_BYTES);

        $provider = substr(strtolower(trim((string) ($payload['provider'] ?? 'github_actions'))), 0, 40);
        if ($provider === '') {
            $provider = 'github_actions';
        }

        $finishedAt = gmdate('c');
        if (isset($payload['finished_at']) && is_string($payload['finished_at']) && trim($payload['finished_at']) !== '') {
            $ts = strtotime(trim($payload['finished_at']));
            if ($ts === false) {
                throw new \InvalidArgumentException('Invalid finished_at timestamp.');
            }
            $finishedAt = gmdate('c', $ts);
        }

        $now = gmdate('c');
        $id = 'ci_' . bin2hex(random_bytes(8));
        $ingestedBy = substr((string) ($authMeta['actor'] ?? 'ci_ingest'), 0, 120);

        $conn = $this->connect();
        $pdo = $conn['pdo'];
        $tRuns = $conn['prefix'] . 'ci_runs';

        $stmt = $pdo->prepare(
            "INSERT INTO {$tRuns} ("
            . "id, external_run_id, project_key, project_name, repo, branch, commit_sha, workflow, provider, "
            . "status, passed_count, failed_count, skipped_count, duration_ms, short_redacted_error_tail, "
            . "redactions_applied, ingested_by, finished_at, created_at"
            . ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        );
        $stmt->execute([
            $id,
            $externalRunId !== '' ? $externalRunId : null,
            $projectKey,
            $projectName,
            $repo,
            $branch,
            $commitSha,
            $workflow,
            $provider,
            $status,
            $passedCount,
            $failedCount,
            $skippedCount,
            $durationMs,
            $sanitizedTail['text'],
            $sanitizedTail['redactions'],
            $ingestedBy,
            $finishedAt,
            $now,
        ]);

        $pruned = $this->pruneRetention($pdo, $tRuns, $projectKey);

        return [
            'ok' => true,
            'run' => $this->getRun($id)['run'],
            'pruned_count' => $pruned,
            'redactions_applied' => $sanitizedTail['redactions'],
            'error_tail_truncated' => $sanitizedTail['truncated'],
            'centered_on_error' => $sanitizedTail['centered_on_error'],
        ];
    }

    /**
     * Lists recent redacted CI runs with optional project, branch, workflow, and status filters.
     *
     * @param array<string, mixed> $filters
     * @return array<string, mixed>
     */
    public function listRuns(array $filters = []): array
    {
        $conn = $this->connect();
        $pdo = $conn['pdo'];
        $tRuns = $conn['prefix'] . 'ci_runs';

        $clauses = [];
        $params = [];

        $projectName = trim((string) ($filters['project_name'] ?? ''));
        if ($projectName !== '') {
            $clauses[] = 'project_key = ?';
            $params[] = strtolower($projectName);
        }

        $branch = trim((string) ($filters['branch'] ?? ''));
        if ($branch !== '') {
            $clauses[] = 'branch = ?';
            $params[] = $branch;
        }

        $workflow = trim((string) ($filters['workflow'] ?? ''));
        if ($workflow !== '') {
            $clauses[] = 'LOWER(workflow) = ?';
            $params[] = strtolower($workflow);
        }

        $status = strtolower(trim((string) ($filters['status'] ?? '')));
        if ($status !== '' && $status !== 'all') {
            if (!in_array($status, self::ALLOWED_STATUSES, true)) {
                throw new \InvalidArgumentException('Invalid CI status filter.');
            }
            $clauses[] = 'status = ?';
            $params[] = $status;
        }

        $limit = max(1, min(50, (int) ($filters['limit'] ?? 20)));
        $whereSql = count($clauses) > 0 ? ('WHERE ' . implode(' AND ', $clauses)) : '';

        $stmt = $pdo->prepare(
            "SELECT * FROM {$tRuns} {$whereSql} ORDER BY created_at DESC, id DESC LIMIT {$limit}"
        );
        $stmt->execute($params);
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);

        $runs = array_map(fn(array $row): array => $this->formatRunRow($row, false), $rows);

        return [
            'driver' => $conn['driver'],
            'count' => count($runs),
            'runs' => $runs,
        ];
    }

    /**
     * Fetches a single redacted CI run by internal id (ci_...) or external_run_id.
     *
     * @return array<string, mixed>
     */
    public function getRun(string $runId): array
    {
        $clean = trim($runId);
        if ($clean === '') {
            throw new \InvalidArgumentException('run_id is required.');
        }

        $conn = $this->connect();
        $pdo = $conn['pdo'];
        $tRuns = $conn['prefix'] . 'ci_runs';

        $stmt = $pdo->prepare("SELECT * FROM {$tRuns} WHERE id = ? OR external_run_id = ? ORDER BY created_at DESC LIMIT 1");
        $stmt->execute([$clean, $clean]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!is_array($row)) {
            throw new \RuntimeException(sprintf('CI run "%s" not found.', $clean));
        }

        return [
            'driver' => $conn['driver'],
            'run' => $this->formatRunRow($row, true),
        ];
    }

    /**
     * Strips trailing "Post job cleanup." noise, centers on "##[error]" when present,
     * redacts secrets/DSNs/tokens, and caps to $maxBytes.
     *
     * @return array{text: string, redactions: int, truncated: bool, centered_on_error: bool}
     */
    public static function sanitizeErrorTail(string $raw, int $maxBytes = self::MAX_ERROR_TAIL_BYTES): array
    {
        $normalized = str_replace(["\r\n", "\r"], "\n", trim($raw));
        if ($normalized === '') {
            return [
                'text' => '',
                'redactions' => 0,
                'truncated' => false,
                'centered_on_error' => false,
            ];
        }

        // 1. Strip trailing "Post job cleanup." block
        $stripped = preg_replace('/\n?(?:##\[group\])?\s*Post job cleanup\..*$/is', '', $normalized);
        if (is_string($stripped)) {
            $normalized = trim($stripped);
        }

        // 2. Center window on ##[error] if present and text exceeds maxBytes
        $centeredOnError = false;
        $truncated = false;
        $markerPos = stripos($normalized, '##[error]');
        if ($markerPos !== false && strlen($normalized) > $maxBytes) {
            $centeredOnError = true;
            $beforeBudget = (int) floor($maxBytes * 0.35);
            $start = max(0, $markerPos - $beforeBudget);
            $normalized = substr($normalized, $start, $maxBytes);
            $truncated = true;
        }

        // 3. Redact sensitive patterns before final byte cap
        $redacted = self::redactSensitiveText($normalized);
        $text = $redacted['text'];
        if (strlen($text) > $maxBytes) {
            $text = substr($text, 0, $maxBytes);
            $truncated = true;
        }

        return [
            'text' => $text,
            'redactions' => $redacted['redactions'],
            'truncated' => $truncated,
            'centered_on_error' => $centeredOnError,
        ];
    }

    /**
     * Redacts API keys, bearer tokens, private key blocks, and database DSNs from text.
     *
     * @return array{text: string, redactions: int}
     */
    public static function redactSensitiveText(string $text): array
    {
        if ($text === '') {
            return ['text' => '', 'redactions' => 0];
        }

        $patterns = [
            '/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/' => '[REDACTED_PRIVATE_KEY]',
            '/\bph_mcp_[a-f0-9]{16,}\b/i' => '[REDACTED_PAPIHOST_TOKEN]',
            '/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}\b/' => '[REDACTED_GITHUB_TOKEN]',
            '/\bgithub_pat_[A-Za-z0-9_]{20,}\b/' => '[REDACTED_GITHUB_PAT]',
            '/\bAIza[0-9A-Za-z\-_]{20,}\b/' => '[REDACTED_GOOGLE_API_KEY]',
            '/\bAKIA[0-9A-Z]{16}\b/' => '[REDACTED_AWS_KEY]',
            '/\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/' => '[REDACTED_API_KEY]',
            '/((?:authorization\s*[:=]\s*|bearer\s+))[A-Za-z0-9._~+\/-]{16,}=*/i' => '$1[REDACTED_TOKEN]',
            '/\b(?:mysql|mariadb|postgres|postgresql|mongodb(?:\+srv)?|redis|rediss|amqp|amqps|https?):\/\/[^\/\s:@]+:[^\/\s@]+@[^\s"\']+/i' => '[REDACTED_DSN]',
            '/\b([A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|API_KEY|ACCESS_TOKEN|PRIVATE_KEY|HMAC_SECRET)[A-Z0-9_]*)\s*([:=])\s*["\']?[^\s"\'`;,]{6,}["\']?/i' => '$1$2[REDACTED]',
        ];

        $redactions = 0;
        $out = $text;
        foreach ($patterns as $regex => $replacement) {
            $count = 0;
            $next = preg_replace($regex, $replacement, $out, -1, $count);
            if (is_string($next)) {
                $out = $next;
                $redactions += $count;
            }
        }

        return [
            'text' => $out,
            'redactions' => $redactions,
        ];
    }

    private static function sanitizeBoundedMetric(mixed $raw, string $fieldName): int
    {
        if (is_bool($raw)) {
            throw new \InvalidArgumentException(sprintf('Field "%s" must be a finite integer between 0 and %d.', $fieldName, self::MAX_METRIC_VALUE));
        }
        if (is_int($raw)) {
            $val = $raw;
        } elseif (is_float($raw)) {
            if (!is_finite($raw) || floor($raw) !== $raw) {
                throw new \InvalidArgumentException(sprintf('Field "%s" must be a finite integer.', $fieldName));
            }
            $val = (int) $raw;
        } elseif (is_string($raw) && preg_match('/^\d{1,10}$/', trim($raw)) === 1) {
            $val = (int) trim($raw);
        } else {
            throw new \InvalidArgumentException(sprintf('Field "%s" must be a finite integer between 0 and %d.', $fieldName, self::MAX_METRIC_VALUE));
        }

        if ($val < 0 || $val > self::MAX_METRIC_VALUE) {
            throw new \InvalidArgumentException(sprintf('Field "%s" is out of bounds (0..%d).', $fieldName, self::MAX_METRIC_VALUE));
        }
        return $val;
    }

    private function pruneRetention(PDO $pdo, string $tRuns, string $projectKey): int
    {
        $maxRuns = max(5, min(200, (int) ($this->config['hub']['ci_max_runs_per_project'] ?? self::DEFAULT_MAX_RUNS_PER_PROJECT)));
        $retentionDays = max(1, min(90, (int) ($this->config['hub']['ci_retention_days'] ?? self::DEFAULT_RETENTION_DAYS)));
        $cutoffIso = gmdate('c', time() - ($retentionDays * 86400));

        $pruned = 0;

        $delOld = $pdo->prepare("DELETE FROM {$tRuns} WHERE created_at < ?");
        $delOld->execute([$cutoffIso]);
        $pruned += $delOld->rowCount();

        $keepStmt = $pdo->prepare(
            "SELECT id FROM {$tRuns} WHERE project_key = ? ORDER BY created_at DESC, id DESC LIMIT {$maxRuns}"
        );
        $keepStmt->execute([$projectKey]);
        $keepIds = $keepStmt->fetchAll(PDO::FETCH_COLUMN);

        if (is_array($keepIds) && count($keepIds) >= $maxRuns) {
            $placeholders = implode(', ', array_fill(0, count($keepIds), '?'));
            $delExcess = $pdo->prepare(
                "DELETE FROM {$tRuns} WHERE project_key = ? AND id NOT IN ({$placeholders})"
            );
            $delExcess->execute(array_merge([$projectKey], $keepIds));
            $pruned += $delExcess->rowCount();
        }

        return $pruned;
    }

    /**
     * @param array<string, mixed> $row
     * @return array<string, mixed>
     */
    private function formatRunRow(array $row, bool $includeTail): array
    {
        $out = [
            'id' => (string) ($row['id'] ?? ''),
            'external_run_id' => $row['external_run_id'] !== null ? (string) $row['external_run_id'] : null,
            'project_name' => (string) ($row['project_name'] ?? ''),
            'repo' => (string) ($row['repo'] ?? ''),
            'branch' => (string) ($row['branch'] ?? ''),
            'commit_sha' => (string) ($row['commit_sha'] ?? ''),
            'workflow' => (string) ($row['workflow'] ?? ''),
            'provider' => (string) ($row['provider'] ?? 'github_actions'),
            'status' => (string) ($row['status'] ?? ''),
            'passed_count' => (int) ($row['passed_count'] ?? 0),
            'failed_count' => (int) ($row['failed_count'] ?? 0),
            'skipped_count' => (int) ($row['skipped_count'] ?? 0),
            'duration_ms' => (int) ($row['duration_ms'] ?? 0),
            'has_error_tail' => trim((string) ($row['short_redacted_error_tail'] ?? '')) !== '',
            'redactions_applied' => (int) ($row['redactions_applied'] ?? 0),
            'finished_at' => (string) ($row['finished_at'] ?? ''),
            'created_at' => (string) ($row['created_at'] ?? ''),
        ];
        if ($includeTail) {
            $out['short_redacted_error_tail'] = (string) ($row['short_redacted_error_tail'] ?? '');
        }
        return $out;
    }

    /**
     * @return array{pdo: PDO, driver: string, prefix: string}
     */
    private function connect(): array
    {
        $conn = $this->hub->openHubConnection();
        if (!$this->schemaReady) {
            $this->ensureSchema($conn['pdo'], $conn['driver'], $conn['prefix']);
            $this->schemaReady = true;
        }
        return $conn;
    }

    private function ensureSchema(PDO $pdo, string $driver, string $prefix): void
    {
        $tRuns = $prefix . 'ci_runs';
        if ($driver === 'mariadb') {
            $pdo->exec(
                "CREATE TABLE IF NOT EXISTS `{$tRuns}` (
                    id VARCHAR(40) PRIMARY KEY,
                    external_run_id VARCHAR(96) NULL,
                    project_key VARCHAR(64) NOT NULL,
                    project_name VARCHAR(64) NOT NULL,
                    repo VARCHAR(160) NOT NULL DEFAULT '',
                    branch VARCHAR(128) NOT NULL DEFAULT 'main',
                    commit_sha VARCHAR(48) NOT NULL DEFAULT '',
                    workflow VARCHAR(128) NOT NULL,
                    provider VARCHAR(48) NOT NULL DEFAULT 'github_actions',
                    status VARCHAR(24) NOT NULL,
                    passed_count INT NOT NULL DEFAULT 0,
                    failed_count INT NOT NULL DEFAULT 0,
                    skipped_count INT NOT NULL DEFAULT 0,
                    duration_ms INT NOT NULL DEFAULT 0,
                    short_redacted_error_tail TEXT NOT NULL,
                    redactions_applied INT NOT NULL DEFAULT 0,
                    ingested_by VARCHAR(120) NOT NULL DEFAULT 'ci_ingest',
                    finished_at VARCHAR(40) NOT NULL,
                    created_at VARCHAR(40) NOT NULL,
                    INDEX idx_{$prefix}ci_proj (project_key, created_at),
                    INDEX idx_{$prefix}ci_ext (external_run_id)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
            );
            return;
        }

        $pdo->exec(
            "CREATE TABLE IF NOT EXISTS {$tRuns} (
                id TEXT PRIMARY KEY,
                external_run_id TEXT NULL,
                project_key TEXT NOT NULL,
                project_name TEXT NOT NULL,
                repo TEXT NOT NULL DEFAULT '',
                branch TEXT NOT NULL DEFAULT 'main',
                commit_sha TEXT NOT NULL DEFAULT '',
                workflow TEXT NOT NULL,
                provider TEXT NOT NULL DEFAULT 'github_actions',
                status TEXT NOT NULL,
                passed_count INTEGER NOT NULL DEFAULT 0,
                failed_count INTEGER NOT NULL DEFAULT 0,
                skipped_count INTEGER NOT NULL DEFAULT 0,
                duration_ms INTEGER NOT NULL DEFAULT 0,
                short_redacted_error_tail TEXT NOT NULL DEFAULT '',
                redactions_applied INTEGER NOT NULL DEFAULT 0,
                ingested_by TEXT NOT NULL DEFAULT 'ci_ingest',
                finished_at TEXT NOT NULL,
                created_at TEXT NOT NULL
            )"
        );
        $pdo->exec("CREATE INDEX IF NOT EXISTS idx_{$prefix}ci_proj ON {$tRuns} (project_key, created_at)");
        $pdo->exec("CREATE INDEX IF NOT EXISTS idx_{$prefix}ci_ext ON {$tRuns} (external_run_id)");
    }
}
