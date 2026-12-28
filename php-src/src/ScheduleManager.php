<?php
declare(strict_types=1);

namespace PapiHost;

/**
 * Shared-hosting safe Scheduled Webhooks & signed one-off webhook manager (MCP v1.4).
 * Supports 5-field cron expressions or interval_seconds, atomic lease claims,
 * strict HTTPS + outbound IP SSRF protection, HMAC-SHA256 payload signatures,
 * and 3 execution triggers: CLI bin/schedules_tick.php, HTTP cron/tick, and manual run_now.
 */
final class ScheduleManager
{
    private Security $security;
    /** @var array<string, mixed> */
    private array $config;

    private const MAX_SCHEDULES_PER_MEMBER = 50;
    private const MAX_RUNS_PER_SCHEDULE = 200;

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(Security $security, array $config)
    {
        $this->security = $security;
        $this->config = $config;
    }

    /**
     * @param array<string, mixed> $params
     * @return array<string, mixed>
     */
    public function createSchedule(string $memberId, array $params, bool $dryRun = false): array
    {
        $member = $this->normalizeMemberId($memberId);
        $name = trim((string) ($params['name'] ?? ''));
        if ($name === '' || preg_match('/^[a-zA-Z0-9._:-]{1,80}$/', $name) !== 1) {
            throw new McpException(McpException::VALIDATION_ERROR, 'Invalid schedule name (use 1..80 alphanumeric, ., _, :, - chars).');
        }

        $url = trim((string) ($params['url'] ?? ''));
        $validatedUrl = $this->validateOutboundHttpsUrl($url);

        $method = strtoupper(trim((string) ($params['method'] ?? 'POST')));
        if (!in_array($method, ['POST', 'PUT', 'PATCH', 'GET'], true)) {
            throw new McpException(McpException::VALIDATION_ERROR, 'Schedule HTTP method must be POST, PUT, PATCH, or GET.');
        }

        $cronExpr = isset($params['cron_expr']) && is_string($params['cron_expr']) ? trim($params['cron_expr']) : '';
        $intervalSeconds = isset($params['interval_seconds']) && is_numeric($params['interval_seconds'])
            ? (int) $params['interval_seconds']
            : null;

        if ($cronExpr === '' && $intervalSeconds === null) {
            throw new McpException(McpException::VALIDATION_ERROR, 'Provide either cron_expr (5-field cron) or interval_seconds (>= 60).');
        }
        if ($cronExpr !== '' && !$this->isValidCronExpression($cronExpr)) {
            throw new McpException(McpException::VALIDATION_ERROR, "Invalid 5-field cron_expr '{$cronExpr}'.");
        }
        if ($intervalSeconds !== null && ($intervalSeconds < 60 || $intervalSeconds > 2592000)) {
            throw new McpException(McpException::VALIDATION_ERROR, 'interval_seconds must be between 60 and 2592000.');
        }

        $payload = $params['payload'] ?? new \stdClass();
        $payloadJson = json_encode($payload, JSON_UNESCAPED_SLASHES);
        if ($payloadJson === false || strlen($payloadJson) > 65536) {
            throw new McpException(McpException::VALIDATION_ERROR, 'Schedule payload must be valid JSON <= 64 KiB.');
        }

        $headers = is_array($params['headers'] ?? null) ? $this->sanitizeHeaders($params['headers']) : [];
        $signingSecret = isset($params['signing_secret']) && is_string($params['signing_secret']) ? trim($params['signing_secret']) : '';
        $enabled = array_key_exists('enabled', $params) ? (bool) $params['enabled'] : true;
        $maxRetries = max(0, min(5, (int) ($params['max_retries'] ?? 2)));

        $now = time();
        $nextRunAt = $enabled ? $this->computeNextRunAt($cronExpr !== '' ? $cronExpr : null, $intervalSeconds, $now) : null;

        if ($dryRun) {
            return [
                'dry_run' => true,
                'member_id' => $member,
                'name' => $name,
                'url' => $validatedUrl['url'],
                'method' => $method,
                'cron_expr' => $cronExpr !== '' ? $cronExpr : null,
                'interval_seconds' => $intervalSeconds,
                'enabled' => $enabled,
                'max_retries' => $maxRetries,
                'has_signing_secret' => $signingSecret !== '',
                'next_run_at' => $nextRunAt !== null ? gmdate('c', $nextRunAt) : null,
            ];
        }

        $pdo = $this->openDb();
        $countStmt = $pdo->prepare('SELECT COUNT(*) FROM schedules WHERE member_id = ?');
        $countStmt->execute([$member]);
        if ((int) $countStmt->fetchColumn() >= self::MAX_SCHEDULES_PER_MEMBER) {
            throw new McpException(
                McpException::QUOTA_EXCEEDED,
                'Maximum schedules per member reached (' . self::MAX_SCHEDULES_PER_MEMBER . ').'
            );
        }

        $id = 'sch_' . bin2hex(random_bytes(8));
        $nowIso = gmdate('c', $now);
        $secretEnc = $signingSecret !== '' ? $this->encryptSecret($signingSecret) : '';

        $stmt = $pdo->prepare(
            'INSERT INTO schedules (
                id, member_id, name, url, method, cron_expr, interval_seconds,
                payload_json, headers_json, signing_secret_enc, enabled, max_retries,
                next_run_at, lease_until, last_run_at, last_status, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)'
        );
        $stmt->execute([
            $id,
            $member,
            $name,
            $validatedUrl['url'],
            $method,
            $cronExpr !== '' ? $cronExpr : null,
            $intervalSeconds,
            $payloadJson,
            json_encode($headers, JSON_UNESCAPED_SLASHES) ?: '{}',
            $secretEnc,
            $enabled ? 1 : 0,
            $maxRetries,
            $nextRunAt,
            $nowIso,
            $nowIso,
        ]);

        return [
            'schedule' => $this->formatScheduleRow([
                'id' => $id,
                'member_id' => $member,
                'name' => $name,
                'url' => $validatedUrl['url'],
                'method' => $method,
                'cron_expr' => $cronExpr !== '' ? $cronExpr : null,
                'interval_seconds' => $intervalSeconds,
                'enabled' => $enabled ? 1 : 0,
                'max_retries' => $maxRetries,
                'signing_secret_enc' => $secretEnc,
                'next_run_at' => $nextRunAt,
                'last_run_at' => null,
                'last_status' => null,
                'created_at' => $nowIso,
                'updated_at' => $nowIso,
            ]),
        ];
    }

    /**
     * @param string[]|null $allowedPrefixes
     * @return array<string, mixed>
     */
    public function listSchedules(string $memberId, ?array $allowedPrefixes = null): array
    {
        $member = $this->normalizeMemberId($memberId);
        $pdo = $this->openDb();
        $stmt = $pdo->prepare('SELECT * FROM schedules WHERE member_id = ? ORDER BY created_at DESC');
        $stmt->execute([$member]);

        $items = [];
        while ($row = $stmt->fetch(\PDO::FETCH_ASSOC)) {
            $name = (string) $row['name'];
            if ($allowedPrefixes !== null && count($allowedPrefixes) > 0 && !McpProtocol::matchesPrefix($name, $allowedPrefixes)) {
                continue;
            }
            $items[] = $this->formatScheduleRow($row);
        }

        return [
            'member_id' => $member,
            'count' => count($items),
            'schedules' => $items,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function deleteSchedule(string $memberId, string $scheduleId, bool $dryRun = false): array
    {
        $member = $this->normalizeMemberId($memberId);
        $pdo = $this->openDb();

        $stmt = $pdo->prepare('SELECT id, name FROM schedules WHERE id = ? AND member_id = ?');
        $stmt->execute([$scheduleId, $member]);
        $row = $stmt->fetch(\PDO::FETCH_ASSOC);
        if (!is_array($row)) {
            throw new McpException(McpException::FILE_NOT_FOUND, "Schedule '{$scheduleId}' not found.");
        }

        if ($dryRun) {
            return [
                'dry_run' => true,
                'member_id' => $member,
                'schedule_id' => $scheduleId,
                'name' => (string) $row['name'],
                'would_delete' => true,
            ];
        }

        $pdo->prepare('DELETE FROM schedule_runs WHERE schedule_id = ?')->execute([$scheduleId]);
        $pdo->prepare('DELETE FROM schedules WHERE id = ? AND member_id = ?')->execute([$scheduleId, $member]);

        return [
            'member_id' => $member,
            'schedule_id' => $scheduleId,
            'deleted' => true,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function listRuns(string $memberId, string $scheduleId, int $limit = 30): array
    {
        $member = $this->normalizeMemberId($memberId);
        $limit = max(1, min(100, $limit));
        $pdo = $this->openDb();

        $check = $pdo->prepare('SELECT id, name FROM schedules WHERE id = ? AND member_id = ?');
        $check->execute([$scheduleId, $member]);
        $schedule = $check->fetch(\PDO::FETCH_ASSOC);
        if (!is_array($schedule)) {
            throw new McpException(McpException::FILE_NOT_FOUND, "Schedule '{$scheduleId}' not found.");
        }

        $stmt = $pdo->prepare('SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY id DESC LIMIT ?');
        $stmt->bindValue(1, $scheduleId, \PDO::PARAM_STR);
        $stmt->bindValue(2, $limit, \PDO::PARAM_INT);
        $stmt->execute();

        $runs = [];
        while ($row = $stmt->fetch(\PDO::FETCH_ASSOC)) {
            $runs[] = [
                'id' => (int) $row['id'],
                'schedule_id' => (string) $row['schedule_id'],
                'triggered_by' => (string) $row['triggered_by'],
                'status' => (string) $row['status'],
                'http_status' => $row['http_status'] !== null ? (int) $row['http_status'] : null,
                'attempts' => (int) $row['attempts'],
                'duration_ms' => (int) $row['duration_ms'],
                'error_summary' => $row['error_summary'] !== null ? (string) $row['error_summary'] : null,
                'created_at' => (string) $row['created_at'],
            ];
        }

        return [
            'member_id' => $member,
            'schedule_id' => $scheduleId,
            'schedule_name' => (string) $schedule['name'],
            'count' => count($runs),
            'runs' => $runs,
        ];
    }

    /**
     * Triggers an immediate execution of a specific schedule (on-demand trigger).
     *
     * @return array<string, mixed>
     */
    public function runNow(string $memberId, string $scheduleId, bool $dryRun = false): array
    {
        $member = $this->normalizeMemberId($memberId);
        $pdo = $this->openDb();

        $stmt = $pdo->prepare('SELECT * FROM schedules WHERE id = ? AND member_id = ?');
        $stmt->execute([$scheduleId, $member]);
        $row = $stmt->fetch(\PDO::FETCH_ASSOC);
        if (!is_array($row)) {
            throw new McpException(McpException::FILE_NOT_FOUND, "Schedule '{$scheduleId}' not found.");
        }

        if ($dryRun) {
            return [
                'dry_run' => true,
                'schedule_id' => $scheduleId,
                'name' => (string) $row['name'],
                'url' => (string) $row['url'],
                'method' => (string) $row['method'],
                'triggered_by' => 'manual',
            ];
        }

        return $this->executeScheduleRow($pdo, $row, 'manual', false);
    }

    /**
     * Claims and executes all due schedules atomically (CLI cron or authenticated HTTP tick).
     *
     * @return array<string, mixed>
     */
    public function tickDueSchedules(string $triggeredBy = 'cron', int $limit = 20): array
    {
        $limit = max(1, min(100, $limit));
        $pdo = $this->openDb();
        $now = time();
        $leaseUntil = $now + 120;

        $claimed = [];
        $pdo->exec('BEGIN IMMEDIATE');
        try {
            $stmt = $pdo->prepare(
                'SELECT * FROM schedules
                 WHERE enabled = 1
                   AND next_run_at IS NOT NULL
                   AND next_run_at <= ?
                   AND (lease_until IS NULL OR lease_until <= ?)
                 ORDER BY next_run_at ASC
                 LIMIT ?'
            );
            $stmt->bindValue(1, $now, \PDO::PARAM_INT);
            $stmt->bindValue(2, $now, \PDO::PARAM_INT);
            $stmt->bindValue(3, $limit, \PDO::PARAM_INT);
            $stmt->execute();

            $rows = $stmt->fetchAll(\PDO::FETCH_ASSOC);
            $leaseStmt = $pdo->prepare('UPDATE schedules SET lease_until = ? WHERE id = ?');
            foreach ($rows as $row) {
                $leaseStmt->execute([$leaseUntil, (string) $row['id']]);
                $claimed[] = $row;
            }
            $pdo->exec('COMMIT');
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->exec('ROLLBACK');
            }
            throw $e;
        }

        $results = [];
        foreach ($claimed as $row) {
            $results[] = $this->executeScheduleRow($pdo, $row, $triggeredBy, true);
        }

        return [
            'triggered_by' => $triggeredBy,
            'processed' => count($results),
            'results' => $results,
            'timestamp_utc' => gmdate('c'),
        ];
    }

    /**
     * One-off signed HTTPS webhook sender with SSRF IP guard and dry_run support.
     *
     * @param array<string, mixed> $params
     * @return array<string, mixed>
     */
    public function sendWebhook(string $memberId, array $params, bool $dryRun = false): array
    {
        $member = $this->normalizeMemberId($memberId);
        $url = trim((string) ($params['url'] ?? ''));
        $validated = $this->validateOutboundHttpsUrl($url);

        $method = strtoupper(trim((string) ($params['method'] ?? 'POST')));
        if (!in_array($method, ['POST', 'PUT', 'PATCH', 'GET'], true)) {
            throw new McpException(McpException::VALIDATION_ERROR, 'Webhook method must be POST, PUT, PATCH, or GET.');
        }

        $payload = $params['payload'] ?? new \stdClass();
        $body = $method === 'GET' ? '' : (json_encode($payload, JSON_UNESCAPED_SLASHES) ?: '{}');
        $headers = is_array($params['headers'] ?? null) ? $this->sanitizeHeaders($params['headers']) : [];
        $signingSecret = isset($params['signing_secret']) && is_string($params['signing_secret']) ? trim($params['signing_secret']) : '';

        $timestamp = (string) time();
        $signature = $signingSecret !== ''
            ? 'sha256=' . hash_hmac('sha256', $timestamp . '.' . $body, $signingSecret)
            : null;

        if ($dryRun) {
            return [
                'dry_run' => true,
                'member_id' => $member,
                'url' => $validated['url'],
                'resolved_ip' => $validated['ip'],
                'method' => $method,
                'signed' => $signature !== null,
                'signature_header' => $signature !== null ? 'X-MCP-Signature' : null,
                'body_bytes' => strlen($body),
            ];
        }

        return $this->dispatchHttpWebhook($validated, $method, $body, $headers, $signingSecret, 1, $member);
    }

    /**
     * Validates an HTTPS outbound URL and resolves DNS to block loopback, private, link-local, and metadata IPs.
     *
     * @return array{url: string, host: string, port: int, ip: string}
     */
    public function validateOutboundHttpsUrl(string $url): array
    {
        if ($url === '' || strlen($url) > 2048) {
            throw new McpException(McpException::VALIDATION_ERROR, 'Webhook URL is required and must be <= 2048 chars.');
        }

        $parts = parse_url($url);
        if (!is_array($parts)) {
            throw new McpException(McpException::VALIDATION_ERROR, 'Invalid webhook URL.');
        }

        $scheme = strtolower((string) ($parts['scheme'] ?? ''));
        if ($scheme !== 'https') {
            throw new McpException(McpException::VALIDATION_ERROR, 'Webhook URLs must use https://.');
        }

        $host = strtolower(trim((string) ($parts['host'] ?? '')));
        if ($host === '' || $host === 'localhost' || str_ends_with($host, '.local') || str_ends_with($host, '.internal')) {
            throw new McpException(McpException::FORBIDDEN, 'Webhook host is blocked by outbound network policy.');
        }

        $port = isset($parts['port']) ? (int) $parts['port'] : 443;
        if ($port !== 443 && $port !== 8443) {
            throw new McpException(McpException::FORBIDDEN, 'Webhook port must be 443 or 8443.');
        }

        // Resolve IPs and verify every resolved IP is public
        $ips = [];
        if (filter_var($host, FILTER_VALIDATE_IP) !== false) {
            $ips[] = $host;
        } else {
            $resolved = @gethostbynamel($host);
            if (is_array($resolved)) {
                $ips = array_merge($ips, $resolved);
            }
            if (function_exists('dns_get_record')) {
                $aaaa = @dns_get_record($host, DNS_AAAA);
                if (is_array($aaaa)) {
                    foreach ($aaaa as $rec) {
                        if (isset($rec['ipv6']) && is_string($rec['ipv6'])) {
                            $ips[] = $rec['ipv6'];
                        }
                    }
                }
            }
        }

        if (count($ips) === 0) {
            throw new McpException(McpException::VALIDATION_ERROR, "Unable to resolve DNS for webhook host '{$host}'.");
        }

        foreach ($ips as $ip) {
            if ($this->isDisallowedIp($ip)) {
                throw new McpException(
                    McpException::FORBIDDEN,
                    "Webhook host '{$host}' resolved to a private, loopback, link-local, or reserved IP address.",
                    ['host' => $host],
                    403
                );
            }
        }

        return [
            'url' => $url,
            'host' => $host,
            'port' => $port,
            'ip' => $ips[0],
        ];
    }

    public function isDisallowedIp(string $ip): bool
    {
        if (filter_var($ip, FILTER_VALIDATE_IP) === false) {
            return true;
        }
        $isPublic = filter_var(
            $ip,
            FILTER_VALIDATE_IP,
            FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE
        );
        return $isPublic === false;
    }

    /**
     * Validates a standard 5-field cron expression (min hour dom month dow).
     */
    public function isValidCronExpression(string $expr): bool
    {
        $fields = preg_split('/\s+/', trim($expr)) ?: [];
        if (count($fields) !== 5) {
            return false;
        }
        $bounds = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];
        foreach ($fields as $i => $field) {
            if ($this->parseCronField($field, $bounds[$i][0], $bounds[$i][1]) === null) {
                return false;
            }
        }
        return true;
    }

    /**
     * Computes next UTC Unix timestamp matching cron_expr or interval_seconds.
     */
    public function computeNextRunAt(?string $cronExpr, ?int $intervalSeconds, int $fromTimestamp): int
    {
        if ($cronExpr !== null && trim($cronExpr) !== '') {
            $fields = preg_split('/\s+/', trim($cronExpr)) ?: [];
            if (count($fields) === 5) {
                $mins = $this->parseCronField($fields[0], 0, 59);
                $hours = $this->parseCronField($fields[1], 0, 23);
                $doms = $this->parseCronField($fields[2], 1, 31);
                $months = $this->parseCronField($fields[3], 1, 12);
                $dows = $this->parseCronField($fields[4], 0, 6);
                if ($mins && $hours && $doms && $months && $dows) {
                    $candidate = ($fromTimestamp - ($fromTimestamp % 60)) + 60;
                    // Search up to 31 days ahead in 1-minute increments (fast short-circuit by month/day/hour)
                    $limit = $candidate + 31 * 86400;
                    while ($candidate <= $limit) {
                        $m = (int) gmdate('n', $candidate);
                        if (!in_array($m, $months, true)) {
                            $candidate += 86400;
                            continue;
                        }
                        $d = (int) gmdate('j', $candidate);
                        $w = (int) gmdate('w', $candidate);
                        if (!in_array($d, $doms, true) || !in_array($w, $dows, true)) {
                            $candidate += 3600;
                            continue;
                        }
                        $h = (int) gmdate('G', $candidate);
                        if (!in_array($h, $hours, true)) {
                            $candidate += 60;
                            continue;
                        }
                        $min = (int) gmdate('i', $candidate);
                        if (in_array($min, $mins, true)) {
                            return $candidate;
                        }
                        $candidate += 60;
                    }
                }
            }
        }

        $interval = max(60, (int) ($intervalSeconds ?? 3600));
        return $fromTimestamp + $interval;
    }

    /**
     * @return int[]|null
     */
    private function parseCronField(string $field, int $min, int $max): ?array
    {
        $values = [];
        foreach (explode(',', $field) as $part) {
            $part = trim($part);
            if ($part === '') {
                return null;
            }
            $step = 1;
            if (str_contains($part, '/')) {
                $pieces = explode('/', $part, 2);
                $part = $pieces[0];
                if (!ctype_digit($pieces[1]) || (int) $pieces[1] < 1) {
                    return null;
                }
                $step = (int) $pieces[1];
            }

            if ($part === '*') {
                $start = $min;
                $end = $max;
            } elseif (str_contains($part, '-')) {
                $range = explode('-', $part, 2);
                if (!ctype_digit($range[0]) || !ctype_digit($range[1])) {
                    return null;
                }
                $start = (int) $range[0];
                $end = (int) $range[1];
                if ($start < $min || $end > $max || $start > $end) {
                    return null;
                }
            } elseif (ctype_digit($part)) {
                $start = (int) $part;
                $end = $start;
                if ($start < $min || $start > $max) {
                    return null;
                }
            } else {
                return null;
            }

            for ($v = $start; $v <= $end; $v += $step) {
                $values[$v] = true;
            }
        }

        if (count($values) === 0) {
            return null;
        }
        $keys = array_keys($values);
        sort($keys);
        return $keys;
    }

    /**
     * @param array<string, mixed> $row
     * @return array<string, mixed>
     */
    private function executeScheduleRow(\PDO $pdo, array $row, string $triggeredBy, bool $advanceNextRun): array
    {
        $scheduleId = (string) $row['id'];
        $memberId = (string) $row['member_id'];
        $url = (string) $row['url'];
        $method = (string) $row['method'];
        $body = $method === 'GET' ? '' : (string) ($row['payload_json'] ?? '{}');
        $headers = json_decode((string) ($row['headers_json'] ?? '{}'), true);
        if (!is_array($headers)) {
            $headers = [];
        }
        $secretEnc = (string) ($row['signing_secret_enc'] ?? '');
        $signingSecret = $secretEnc !== '' ? $this->decryptSecret($secretEnc) : '';
        $maxRetries = max(0, min(5, (int) ($row['max_retries'] ?? 2)));

        $start = microtime(true);
        $attempts = 0;
        $httpStatus = null;
        $status = 'failed';
        $errorSummary = null;

        try {
            $validated = $this->validateOutboundHttpsUrl($url);
            for ($attempt = 1; $attempt <= $maxRetries + 1; $attempt++) {
                $attempts = $attempt;
                $res = $this->dispatchHttpWebhook($validated, $method, $body, $headers, $signingSecret, $attempt, $memberId, $scheduleId);
                $httpStatus = $res['http_status'];
                if ($res['delivered']) {
                    $status = 'ok';
                    $errorSummary = null;
                    break;
                }
                $errorSummary = (string) ($res['error'] ?? ('HTTP ' . ($httpStatus ?? 0)));
                if ($attempt <= $maxRetries) {
                    usleep(min(1500000, $attempt * 250000));
                }
            }
        } catch (\Throwable $e) {
            $attempts = max(1, $attempts);
            $status = 'blocked';
            $errorSummary = substr($e->getMessage(), 0, 240);
        }

        $durationMs = (int) round((microtime(true) - $start) * 1000);
        $now = time();
        $nowIso = gmdate('c', $now);

        $ins = $pdo->prepare(
            'INSERT INTO schedule_runs (schedule_id, triggered_by, status, http_status, attempts, duration_ms, error_summary, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        );
        $ins->execute([$scheduleId, $triggeredBy, $status, $httpStatus, $attempts, $durationMs, $errorSummary, $nowIso]);

        // Keep run history bounded
        $pdo->prepare(
            'DELETE FROM schedule_runs WHERE schedule_id = ? AND id NOT IN (
                SELECT id FROM schedule_runs WHERE schedule_id = ? ORDER BY id DESC LIMIT ?
             )'
        )->execute([$scheduleId, $scheduleId, self::MAX_RUNS_PER_SCHEDULE]);

        $nextRunAt = $row['next_run_at'] !== null ? (int) $row['next_run_at'] : null;
        if ($advanceNextRun && (int) ($row['enabled'] ?? 1) === 1) {
            $nextRunAt = $this->computeNextRunAt(
                is_string($row['cron_expr'] ?? null) ? $row['cron_expr'] : null,
                $row['interval_seconds'] !== null ? (int) $row['interval_seconds'] : null,
                $now
            );
        }

        $upd = $pdo->prepare(
            'UPDATE schedules SET last_run_at = ?, last_status = ?, next_run_at = ?, lease_until = NULL, updated_at = ? WHERE id = ?'
        );
        $upd->execute([$nowIso, $status, $nextRunAt, $nowIso, $scheduleId]);

        return [
            'schedule_id' => $scheduleId,
            'name' => (string) $row['name'],
            'triggered_by' => $triggeredBy,
            'status' => $status,
            'http_status' => $httpStatus,
            'attempts' => $attempts,
            'duration_ms' => $durationMs,
            'error_summary' => $errorSummary,
            'next_run_at' => $nextRunAt !== null ? gmdate('c', $nextRunAt) : null,
        ];
    }

    /**
     * @param array{url: string, host: string, port: int, ip: string} $validated
     * @param array<string, string> $customHeaders
     * @return array<string, mixed>
     */
    private function dispatchHttpWebhook(
        array $validated,
        string $method,
        string $body,
        array $customHeaders,
        string $signingSecret,
        int $attempt,
        string $memberId,
        ?string $scheduleId = null
    ): array {
        $timestamp = (string) time();
        $headerLines = [
            'Content-Type: application/json',
            'User-Agent: PapiHost-MCP/1.4.0',
            'X-MCP-Timestamp: ' . $timestamp,
            'X-MCP-Attempt: ' . $attempt,
            'X-MCP-Member: ' . $memberId,
        ];
        if ($scheduleId !== null) {
            $headerLines[] = 'X-MCP-Schedule-Id: ' . $scheduleId;
        }
        if ($signingSecret !== '') {
            $sig = 'sha256=' . hash_hmac('sha256', $timestamp . '.' . $body, $signingSecret);
            $headerLines[] = 'X-MCP-Signature: ' . $sig;
        }
        foreach ($customHeaders as $k => $v) {
            $headerLines[] = $k . ': ' . $v;
        }

        $start = microtime(true);
        $httpStatus = null;
        $responseSnippet = '';
        $error = null;

        if (function_exists('curl_init')) {
            $ch = curl_init($validated['url']);
            curl_setopt_array($ch, [
                CURLOPT_CUSTOMREQUEST => $method,
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_FOLLOWLOCATION => false,
                CURLOPT_CONNECTTIMEOUT => 5,
                CURLOPT_TIMEOUT => 12,
                CURLOPT_HTTPHEADER => $headerLines,
                CURLOPT_SSL_VERIFYPEER => true,
                CURLOPT_SSL_VERIFYHOST => 2,
                CURLOPT_RESOLVE => [$validated['host'] . ':' . $validated['port'] . ':' . $validated['ip']],
            ]);
            if ($method !== 'GET') {
                curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
            }
            $resp = curl_exec($ch);
            if ($resp === false) {
                $error = curl_error($ch) ?: 'cURL request failed';
            } else {
                $responseSnippet = substr((string) $resp, 0, 512);
            }
            $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
            $httpStatus = $code > 0 ? $code : null;
            curl_close($ch);
        } else {
            $ctx = stream_context_create([
                'http' => [
                    'method' => $method,
                    'header' => implode("\r\n", $headerLines) . "\r\n",
                    'content' => $method !== 'GET' ? $body : '',
                    'timeout' => 12,
                    'ignore_errors' => true,
                    'follow_location' => 0,
                ],
                'ssl' => [
                    'verify_peer' => true,
                    'verify_peer_name' => true,
                ],
            ]);
            $resp = @file_get_contents($validated['url'], false, $ctx);
            if ($resp === false) {
                $error = 'HTTP stream request failed';
            } else {
                $responseSnippet = substr((string) $resp, 0, 512);
            }
            if (isset($http_response_header) && is_array($http_response_header) && isset($http_response_header[0])) {
                if (preg_match('/HTTP\/\S+\s+(\d{3})/', $http_response_header[0], $m) === 1) {
                    $httpStatus = (int) $m[1];
                }
            }
        }

        $delivered = $error === null && $httpStatus !== null && $httpStatus >= 200 && $httpStatus < 300;
        return [
            'delivered' => $delivered,
            'http_status' => $httpStatus,
            'duration_ms' => (int) round((microtime(true) - $start) * 1000),
            'response_snippet' => $responseSnippet,
            'error' => $error,
            'signed' => $signingSecret !== '',
        ];
    }

    /**
     * @param array<string, mixed> $row
     * @return array<string, mixed>
     */
    private function formatScheduleRow(array $row): array
    {
        return [
            'id' => (string) $row['id'],
            'member_id' => (string) $row['member_id'],
            'name' => (string) $row['name'],
            'url' => (string) $row['url'],
            'method' => (string) $row['method'],
            'cron_expr' => $row['cron_expr'] !== null ? (string) $row['cron_expr'] : null,
            'interval_seconds' => $row['interval_seconds'] !== null ? (int) $row['interval_seconds'] : null,
            'enabled' => ((int) ($row['enabled'] ?? 1)) === 1,
            'max_retries' => (int) ($row['max_retries'] ?? 2),
            'has_signing_secret' => ((string) ($row['signing_secret_enc'] ?? '')) !== '',
            'next_run_at' => $row['next_run_at'] !== null ? gmdate('c', (int) $row['next_run_at']) : null,
            'last_run_at' => $row['last_run_at'] !== null ? (string) $row['last_run_at'] : null,
            'last_status' => $row['last_status'] !== null ? (string) $row['last_status'] : null,
            'created_at' => (string) ($row['created_at'] ?? ''),
            'updated_at' => (string) ($row['updated_at'] ?? ''),
        ];
    }

    /**
     * @param array<string, mixed> $headers
     * @return array<string, string>
     */
    private function sanitizeHeaders(array $headers): array
    {
        $blocked = ['host', 'content-length', 'transfer-encoding', 'connection', 'x-mcp-signature', 'x-mcp-timestamp'];
        $clean = [];
        foreach ($headers as $k => $v) {
            if (!is_string($k) || !is_scalar($v)) {
                continue;
            }
            $name = trim($k);
            if ($name === '' || preg_match('/^[a-zA-Z0-9-]{1,64}$/', $name) !== 1) {
                continue;
            }
            if (in_array(strtolower($name), $blocked, true)) {
                continue;
            }
            $val = preg_replace('/[\r\n]+/', ' ', trim((string) $v)) ?? '';
            $clean[$name] = substr($val, 0, 512);
            if (count($clean) >= 16) {
                break;
            }
        }
        return $clean;
    }

    private function encryptSecret(string $plaintext): string
    {
        $key = hash('sha256', (string) ($this->config['hmac_secret'] ?? 'papihost-schedule-key'), true);
        if (function_exists('openssl_encrypt')) {
            $iv = random_bytes(12);
            $tag = '';
            $cipher = openssl_encrypt($plaintext, 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $iv, $tag);
            if ($cipher !== false) {
                return 'v1:' . base64_encode($iv . $tag . $cipher);
            }
        }
        return 'b64:' . base64_encode($plaintext);
    }

    private function decryptSecret(string $stored): string
    {
        if (str_starts_with($stored, 'v1:') && function_exists('openssl_decrypt')) {
            $raw = base64_decode(substr($stored, 3), true);
            if (is_string($raw) && strlen($raw) > 28) {
                $iv = substr($raw, 0, 12);
                $tag = substr($raw, 12, 16);
                $cipher = substr($raw, 28);
                $key = hash('sha256', (string) ($this->config['hmac_secret'] ?? 'papihost-schedule-key'), true);
                $plain = openssl_decrypt($cipher, 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $iv, $tag);
                if ($plain !== false) {
                    return $plain;
                }
            }
        }
        if (str_starts_with($stored, 'b64:')) {
            $decoded = base64_decode(substr($stored, 4), true);
            return is_string($decoded) ? $decoded : '';
        }
        return '';
    }

    private function openDb(): \PDO
    {
        if (!extension_loaded('pdo_sqlite')) {
            throw new McpException(McpException::INTERNAL_ERROR, 'PDO SQLite extension is required for schedules.');
        }

        $dataDir = rtrim((string) $this->config['data_dir'], DIRECTORY_SEPARATOR);
        $this->security->ensureDirectory($dataDir);
        $dbPath = $dataDir . DIRECTORY_SEPARATOR . 'schedules.sqlite';

        $pdo = new \PDO('sqlite:' . $dbPath, null, null, [
            \PDO::ATTR_ERRMODE => \PDO::ERRMODE_EXCEPTION,
            \PDO::ATTR_TIMEOUT => 5,
        ]);
        $pdo->exec('PRAGMA journal_mode = WAL');
        $pdo->exec('PRAGMA busy_timeout = 5000');
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS schedules (
                id TEXT PRIMARY KEY,
                member_id TEXT NOT NULL,
                name TEXT NOT NULL,
                url TEXT NOT NULL,
                method TEXT NOT NULL,
                cron_expr TEXT NULL,
                interval_seconds INTEGER NULL,
                payload_json TEXT NOT NULL,
                headers_json TEXT NOT NULL,
                signing_secret_enc TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                max_retries INTEGER NOT NULL DEFAULT 2,
                next_run_at INTEGER NULL,
                lease_until INTEGER NULL,
                last_run_at TEXT NULL,
                last_status TEXT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )'
        );
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_schedules_due ON schedules(enabled, next_run_at)');
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_schedules_member ON schedules(member_id)');
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS schedule_runs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                schedule_id TEXT NOT NULL,
                triggered_by TEXT NOT NULL,
                status TEXT NOT NULL,
                http_status INTEGER NULL,
                attempts INTEGER NOT NULL,
                duration_ms INTEGER NOT NULL,
                error_summary TEXT NULL,
                created_at TEXT NOT NULL
            )'
        );
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_schedule_runs_sched ON schedule_runs(schedule_id, id DESC)');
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
}
