<?php
declare(strict_types=1);

namespace PapiHost;

use PapiHost\Core\SqliteConnectionFactory;

/**
 * Outbound email service for PapiHost MCP & Console operations.
 *
 * Supports PHP's built-in mail() transport out of the box plus an optional
 * zero-dependency authenticated SMTP relay (TLS / STARTTLS) configured in
 * config/config.php. Enforces header-injection stripping, hourly rate limits,
 * optional recipient domain allowlists, and JSONL delivery logging.
 */
final class MailService
{
    private const DEFAULT_FROM = 'contact@applh.com';
    private const DEFAULT_FROM_NAME = 'PapiHost';
    private const DEFAULT_RATE_LIMIT_PER_HOUR = 30;
    private const MAX_BODY_BYTES = 262144; // 256 KB
    private const MAX_RECIPIENTS_TOTAL = 30;

    /** @var array<string, mixed> */
    private array $config;

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(array $config)
    {
        $this->config = $config;
    }

    /**
     * Returns safe mail transport & guardrail status (never exposes SMTP password).
     *
     * @return array<string, mixed>
     */
    public function getPolicy(): array
    {
        $mailCfg = $this->getMailConfig();
        $smtp = is_array($mailCfg['smtp'] ?? null) ? $mailCfg['smtp'] : [];
        $smtpHost = trim((string) ($smtp['host'] ?? ''));
        $limit = max(1, (int) ($mailCfg['rate_limit_per_hour'] ?? self::DEFAULT_RATE_LIMIT_PER_HOUR));
        $sentLastHour = $this->countRecentSends();

        return [
            'enabled' => (bool) ($mailCfg['enabled'] ?? true),
            'transport' => $smtpHost !== '' ? 'smtp' : 'mail',
            'from' => $this->resolveFromAddress(),
            'from_name' => $this->resolveFromName(),
            'smtp_configured' => $smtpHost !== '',
            'smtp_host' => $smtpHost !== '' ? $smtpHost : null,
            'smtp_port' => $smtpHost !== '' ? (int) ($smtp['port'] ?? 587) : null,
            'smtp_encryption' => $smtpHost !== '' ? strtolower((string) ($smtp['encryption'] ?? 'starttls')) : null,
            'rate_limit_per_hour' => $limit,
            'sent_last_hour' => $sentLastHour,
            'remaining_this_hour' => max(0, $limit - $sentLastHour),
            'allowed_domains' => $this->resolveAllowedDomains(),
        ];
    }

    /**
     * Lists recent outbound email logs (newest first) along with active policy.
     *
     * @return array<string, mixed>
     */
    public function listLogs(int $limit = 50): array
    {
        $limit = max(1, min(200, $limit));
        $logFile = $this->getLogFilePath();
        $entries = [];

        if (is_file($logFile) && is_readable($logFile)) {
            $lines = @file($logFile, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES);
            if (is_array($lines)) {
                $slice = array_slice($lines, -$limit);
                foreach (array_reverse($slice) as $line) {
                    $decoded = json_decode($line, true);
                    if (is_array($decoded)) {
                        $entries[] = $decoded;
                    }
                }
            }
        }

        return [
            'policy' => $this->getPolicy(),
            'count' => count($entries),
            'logs' => $entries,
        ];
    }

    /**
     * Validates and sends an email via SMTP (if configured) or PHP mail().
     * Supports MCP v1.4 idempotency_key, sandbox, dry_run, compliance headers,
     * VFS attachments, and optional per-token daily caps.
     *
     * @param array<string, mixed> $payload
     * @param array<string, mixed>|null $tokenPolicy
     * @return array<string, mixed>
     */
    public function sendEmail(
        array $payload,
        string $actor = 'mcp',
        ?WorkspaceManager $workspaces = null,
        ?string $memberId = null,
        ?array $tokenPolicy = null
    ): array {
        $mailCfg = $this->getMailConfig();
        if (($mailCfg['enabled'] ?? true) === false) {
            throw new McpException(McpException::FORBIDDEN, 'Outbound email sending is disabled in config/config.php (mail.enabled = false).', [], 403);
        }

        $dryRun = (bool) ($payload['dry_run'] ?? false);
        $sandbox = (bool) ($payload['sandbox'] ?? false) || !empty($tokenPolicy['email_sandbox']);
        $idempotencyKey = isset($payload['idempotency_key']) && is_string($payload['idempotency_key'])
            ? trim($payload['idempotency_key'])
            : '';
        if ($idempotencyKey !== '' && strlen($idempotencyKey) > 128) {
            throw new McpException(McpException::VALIDATION_ERROR, 'idempotency_key must be <= 128 characters.');
        }

        $scopeKey = $memberId !== null && $memberId !== '' ? ('member:' . $memberId) : ('actor:' . $actor);
        if ($idempotencyKey !== '' && !$dryRun) {
            $existing = $this->findIdempotentRecord($scopeKey, $idempotencyKey);
            if ($existing !== null) {
                $existing['deduplicated'] = true;
                return $existing;
            }
        }

        $to = $this->parseRecipientList($payload['to'] ?? null, true);
        $cc = $this->parseRecipientList($payload['cc'] ?? null, false);
        $bcc = $this->parseRecipientList($payload['bcc'] ?? null, false);

        $allRecipients = array_values(array_unique(array_merge($to, $cc, $bcc)));
        if (count($allRecipients) > self::MAX_RECIPIENTS_TOTAL) {
            throw new \InvalidArgumentException(
                sprintf('Too many recipients (%d). Maximum allowed per email is %d.', count($allRecipients), self::MAX_RECIPIENTS_TOTAL)
            );
        }

        // Enforce optional recipient domain allowlist
        $allowedDomains = $this->resolveAllowedDomains();
        if (count($allowedDomains) > 0) {
            foreach ($allRecipients as $recipient) {
                $domain = strtolower((string) substr(strrchr($recipient, '@') ?: '', 1));
                if ($domain === '' || !in_array($domain, $allowedDomains, true)) {
                    throw new \InvalidArgumentException(
                        sprintf('Recipient domain "%s" is not in mail.allowed_domains (%s).', $domain, implode(', ', $allowedDomains))
                    );
                }
            }
        }

        $subject = $this->sanitizeSingleLine((string) ($payload['subject'] ?? ''), 200);
        if ($subject === '') {
            throw new \InvalidArgumentException('Email subject is required.');
        }

        $textBody = isset($payload['text']) ? trim(str_replace(["\r\n", "\r"], "\n", (string) $payload['text'])) : '';
        $htmlBody = isset($payload['html']) ? trim(str_replace(["\r\n", "\r"], "\n", (string) $payload['html'])) : '';

        if ($textBody === '' && $htmlBody === '') {
            throw new \InvalidArgumentException('Provide at least one of "text" or "html" email body.');
        }

        if (strlen($textBody) + strlen($htmlBody) > self::MAX_BODY_BYTES) {
            throw new \InvalidArgumentException('Email body exceeds the 256 KB maximum size limit.');
        }

        $fromEmail = $this->resolveFromAddress();
        $fromName = $this->sanitizeSingleLine((string) ($payload['from_name'] ?? $this->resolveFromName()), 80);
        if ($fromName === '') {
            $fromName = self::DEFAULT_FROM_NAME;
        }

        $replyTo = null;
        if (isset($payload['reply_to']) && trim((string) $payload['reply_to']) !== '') {
            $replyTo = $this->sanitizeEmail((string) $payload['reply_to']);
            if ($replyTo === null) {
                throw new \InvalidArgumentException('Invalid reply_to email address.');
            }
        }

        $customHeaders = $this->sanitizeComplianceHeaders(is_array($payload['headers'] ?? null) ? $payload['headers'] : []);
        $attachments = $this->resolveVfsAttachments(
            is_array($payload['vfs_attachments'] ?? null) ? $payload['vfs_attachments'] : [],
            $workspaces,
            $memberId
        );

        // Enforce optional per-token daily email cap
        $dailyCap = isset($tokenPolicy['email_daily_cap']) && is_numeric($tokenPolicy['email_daily_cap'])
            ? (int) $tokenPolicy['email_daily_cap']
            : null;
        if ($dailyCap !== null && !$dryRun && !$sandbox) {
            $sentToday = $this->countDailySendsForScope($scopeKey);
            if ($sentToday >= $dailyCap) {
                throw new McpException(
                    McpException::QUOTA_EXCEEDED,
                    sprintf('Token daily email cap reached (%d/%d).', $sentToday, $dailyCap),
                    ['sent_today' => $sentToday, 'email_daily_cap' => $dailyCap],
                    429
                );
            }
        }

        $limit = max(1, (int) ($mailCfg['rate_limit_per_hour'] ?? self::DEFAULT_RATE_LIMIT_PER_HOUR));
        $smtp = is_array($mailCfg['smtp'] ?? null) ? $mailCfg['smtp'] : [];
        $smtpHost = trim((string) ($smtp['host'] ?? ''));
        $transport = $smtpHost !== '' ? 'smtp' : 'mail';

        if ($dryRun) {
            return [
                'dry_run' => true,
                'sandbox' => $sandbox,
                'transport' => $transport,
                'from' => $fromEmail,
                'recipient_count' => count($allRecipients),
                'masked_to' => array_map([$this, 'maskEmailAddress'], $to),
                'subject' => $subject,
                'attachment_count' => count($attachments),
                'custom_headers' => array_keys($customHeaders),
                'idempotency_key' => $idempotencyKey !== '' ? $idempotencyKey : null,
            ];
        }

        $rateState = ['allowed' => true, 'count' => $this->countRecentSends()];
        if (!$sandbox) {
            $rateState = $this->consumeHourlyQuota($limit);
            if (!$rateState['allowed']) {
                throw new McpException(
                    McpException::RATE_LIMITED,
                    sprintf('Hourly email rate limit reached (%d/%d sent in the past hour).', $rateState['count'], $limit),
                    ['sent_last_hour' => $rateState['count'], 'limit' => $limit],
                    429
                );
            }
        }

        $messageId = sprintf(
            '<%s.%s@%s>',
            gmdate('YmdHis'),
            bin2hex(random_bytes(8)),
            $this->extractDomain($fromEmail)
        );

        $mime = $this->buildMimeMessage(
            $fromEmail,
            $fromName,
            $to,
            $cc,
            $replyTo,
            $subject,
            $textBody,
            $htmlBody,
            $messageId,
            $customHeaders,
            $attachments
        );

        $sentAt = gmdate('c');
        $logId = 'mail_' . bin2hex(random_bytes(6));
        $start = microtime(true);

        if ($sandbox) {
            $latencyMs = (int) round((microtime(true) - $start) * 1000);
            $maskedRecipients = array_map([$this, 'maskEmailAddress'], $allRecipients);
            $this->appendLog([
                'id' => $logId,
                'ts' => $sentAt,
                'transport' => 'sandbox',
                'from' => $fromEmail,
                'to' => $maskedRecipients,
                'cc' => [],
                'bcc_count' => count($bcc),
                'subject' => $subject,
                'message_id' => $messageId,
                'status' => 'sandbox',
                'actor' => $this->sanitizeSingleLine($actor, 80),
            ]);
            $res = [
                'id' => $logId,
                'message_id' => $messageId,
                'status' => 'sandbox',
                'sandbox' => true,
                'transport' => 'sandbox',
                'from' => $fromEmail,
                'to' => $to,
                'cc' => $cc,
                'bcc_count' => count($bcc),
                'subject' => $subject,
                'attachment_count' => count($attachments),
                'sent_at' => $sentAt,
                'latency_ms' => $latencyMs,
                'remaining_this_hour' => max(0, $limit - $rateState['count']),
            ];
            $this->recordLedgerEntry($logId, $scopeKey, $idempotencyKey, $messageId, 'sandbox', $latencyMs, $maskedRecipients, $subject, $attachments, $res);
            return $res;
        }

        try {
            if ($transport === 'smtp') {
                $this->deliverViaSmtp($smtp, $fromEmail, $allRecipients, $mime['full_message']);
            } else {
                $headers = $mime['mail_headers'];
                if (count($bcc) > 0) {
                    $headers[] = 'Bcc: ' . implode(', ', $bcc);
                }
                $ok = @mail(
                    implode(', ', $to),
                    $mime['encoded_subject'],
                    $mime['body'],
                    implode("\r\n", $headers)
                );
                if (!$ok) {
                    throw new \RuntimeException('PHP mail() returned false. Check server MTA or configure SMTP in config/config.php.');
                }
            }
        } catch (\Throwable $e) {
            $latencyMs = (int) round((microtime(true) - $start) * 1000);
            $maskedRecipients = array_map([$this, 'maskEmailAddress'], $allRecipients);
            $this->appendLog([
                'id' => $logId,
                'ts' => $sentAt,
                'transport' => $transport,
                'from' => $fromEmail,
                'to' => $to,
                'cc' => $cc,
                'bcc_count' => count($bcc),
                'subject' => $subject,
                'status' => 'failed',
                'error' => $e->getMessage(),
                'actor' => $this->sanitizeSingleLine($actor, 80),
            ]);
            $this->recordLedgerEntry($logId, $scopeKey, $idempotencyKey, $messageId, 'failed', $latencyMs, $maskedRecipients, $subject, $attachments, ['error' => $e->getMessage()]);
            throw new McpException(McpException::INTERNAL_ERROR, 'Email delivery failed: ' . $e->getMessage());
        }

        $latencyMs = (int) round((microtime(true) - $start) * 1000);
        $maskedRecipients = array_map([$this, 'maskEmailAddress'], $allRecipients);

        $this->appendLog([
            'id' => $logId,
            'ts' => $sentAt,
            'transport' => $transport,
            'from' => $fromEmail,
            'to' => $to,
            'cc' => $cc,
            'bcc_count' => count($bcc),
            'subject' => $subject,
            'message_id' => $messageId,
            'status' => 'sent',
            'actor' => $this->sanitizeSingleLine($actor, 80),
        ]);

        $res = [
            'id' => $logId,
            'message_id' => $messageId,
            'status' => 'sent',
            'sandbox' => false,
            'transport' => $transport,
            'from' => $fromEmail,
            'to' => $to,
            'cc' => $cc,
            'bcc_count' => count($bcc),
            'subject' => $subject,
            'attachment_count' => count($attachments),
            'sent_at' => $sentAt,
            'latency_ms' => $latencyMs,
            'remaining_this_hour' => max(0, $limit - $rateState['count']),
        ];
        $this->recordLedgerEntry($logId, $scopeKey, $idempotencyKey, $messageId, 'sent', $latencyMs, $maskedRecipients, $subject, $attachments, $res);
        return $res;
    }

    /**
     * Zero-PII masked email logs for member or admin callers (MCP v1.4).
     *
     * @return array<string, mixed>
     */
    public function listMaskedLogs(?string $scopeKey = null, int $limit = 30): array
    {
        $limit = max(1, min(100, $limit));
        $pdo = $this->openLedgerDb();
        if ($pdo === null) {
            return ['count' => 0, 'logs' => []];
        }

        if ($scopeKey !== null && $scopeKey !== '') {
            $stmt = $pdo->prepare(
                'SELECT id, message_id, status, latency_ms, recipient_count, masked_recipients_json, subject, attachment_count, created_at
                 FROM email_ledger WHERE scope_key = ? ORDER BY created_at DESC LIMIT ?'
            );
            $stmt->bindValue(1, $scopeKey, \PDO::PARAM_STR);
            $stmt->bindValue(2, $limit, \PDO::PARAM_INT);
            $stmt->execute();
        } else {
            $stmt = $pdo->prepare(
                'SELECT id, message_id, status, latency_ms, recipient_count, masked_recipients_json, subject, attachment_count, created_at
                 FROM email_ledger ORDER BY created_at DESC LIMIT ?'
            );
            $stmt->bindValue(1, $limit, \PDO::PARAM_INT);
            $stmt->execute();
        }

        $logs = [];
        while ($row = $stmt->fetch(\PDO::FETCH_ASSOC)) {
            $logs[] = [
                'id' => (string) $row['id'],
                'message_id' => (string) $row['message_id'],
                'status' => (string) $row['status'],
                'latency_ms' => (int) $row['latency_ms'],
                'recipient_count' => (int) $row['recipient_count'],
                'masked_recipients' => json_decode((string) $row['masked_recipients_json'], true) ?: [],
                'subject' => (string) $row['subject'],
                'attachment_count' => (int) $row['attachment_count'],
                'created_at' => (string) $row['created_at'],
            ];
        }

        return [
            'count' => count($logs),
            'logs' => $logs,
        ];
    }

    /**
     * Looks up delivery status by log id or message_id (MCP v1.4).
     *
     * @return array<string, mixed>
     */
    public function getDeliveryStatus(string $lookupId, ?string $scopeKey = null): array
    {
        $clean = trim($lookupId);
        if ($clean === '') {
            throw new McpException(McpException::VALIDATION_ERROR, 'id or message_id is required.');
        }

        $pdo = $this->openLedgerDb();
        if ($pdo === null) {
            throw new McpException(McpException::FILE_NOT_FOUND, "Email delivery record '{$clean}' not found.");
        }

        if ($scopeKey !== null && $scopeKey !== '') {
            $stmt = $pdo->prepare(
                'SELECT * FROM email_ledger WHERE (id = ? OR message_id = ?) AND scope_key = ? LIMIT 1'
            );
            $stmt->execute([$clean, $clean, $scopeKey]);
        } else {
            $stmt = $pdo->prepare('SELECT * FROM email_ledger WHERE id = ? OR message_id = ? LIMIT 1');
            $stmt->execute([$clean, $clean]);
        }
        $row = $stmt->fetch(\PDO::FETCH_ASSOC);
        if (!is_array($row)) {
            throw new McpException(McpException::FILE_NOT_FOUND, "Email delivery record '{$clean}' not found.");
        }

        return [
            'id' => (string) $row['id'],
            'message_id' => (string) $row['message_id'],
            'status' => (string) $row['status'],
            'latency_ms' => (int) $row['latency_ms'],
            'recipient_count' => (int) $row['recipient_count'],
            'masked_recipients' => json_decode((string) $row['masked_recipients_json'], true) ?: [],
            'subject' => (string) $row['subject'],
            'attachment_count' => (int) $row['attachment_count'],
            'created_at' => (string) $row['created_at'],
        ];
    }

    public function maskEmailAddress(string $email): string
    {
        $parts = explode('@', trim($email), 2);
        if (count($parts) !== 2) {
            return '***';
        }
        $local = $parts[0];
        $maskedLocal = strlen($local) <= 1 ? '*' : substr($local, 0, 1) . '***';
        return $maskedLocal . '@' . strtolower($parts[1]);
    }

    /**
     * @param array<string, mixed> $headers
     * @return array<string, string>
     */
    private function sanitizeComplianceHeaders(array $headers): array
    {
        $allow = [
            'list-unsubscribe' => 'List-Unsubscribe',
            'list-unsubscribe-post' => 'List-Unsubscribe-Post',
            'x-entity-ref-id' => 'X-Entity-Ref-ID',
            'auto-submitted' => 'Auto-Submitted',
        ];
        $clean = [];
        foreach ($headers as $k => $v) {
            if (!is_string($k) || !is_scalar($v)) {
                continue;
            }
            $lower = strtolower(trim($k));
            if (!isset($allow[$lower])) {
                continue;
            }
            $val = $this->sanitizeSingleLine((string) $v, 256);
            if ($val !== '') {
                $clean[$allow[$lower]] = $val;
            }
        }
        return $clean;
    }

    /**
     * @param array<int, mixed> $specs
     * @return array<int, array{filename: string, mime_type: string, bytes: string}>
     */
    private function resolveVfsAttachments(array $specs, ?WorkspaceManager $workspaces, ?string $memberId): array
    {
        if (count($specs) === 0) {
            return [];
        }
        if ($workspaces === null || $memberId === null || $memberId === '') {
            throw new McpException(McpException::VALIDATION_ERROR, 'vfs_attachments requires a valid workspace member_id.');
        }
        if (count($specs) > 5) {
            throw new McpException(McpException::VALIDATION_ERROR, 'Maximum 5 VFS attachments per email.');
        }

        $totalBytes = 0;
        $attachments = [];
        foreach ($specs as $item) {
            $path = is_string($item) ? $item : (is_array($item) ? (string) ($item['path'] ?? $item['vfs_path'] ?? '') : '');
            $filename = is_array($item) && isset($item['filename']) && is_string($item['filename'])
                ? $this->sanitizeSingleLine($item['filename'], 120)
                : basename($path);
            if (trim($path) === '') {
                continue;
            }
            $file = $workspaces->readVfsFile($memberId, $path);
            $bytes = ($file['encoding'] ?? 'utf-8') === 'base64'
                ? (base64_decode((string) ($file['content'] ?? ''), true) ?: '')
                : (string) ($file['content'] ?? '');
            $totalBytes += strlen($bytes);
            if ($totalBytes > 5 * 1024 * 1024) {
                throw new McpException(McpException::QUOTA_EXCEEDED, 'Total VFS attachment size exceeds 5 MB limit.');
            }
            $attachments[] = [
                'filename' => $filename !== '' ? $filename : 'attachment.bin',
                'mime_type' => (string) ($file['mime_type'] ?? 'application/octet-stream'),
                'bytes' => $bytes,
            ];
        }
        return $attachments;
    }

    private function openLedgerDb(): ?\PDO
    {
        if (!extension_loaded('pdo_sqlite')) {
            return null;
        }
        $dataDir = rtrim((string) ($this->config['data_dir'] ?? dirname(__DIR__) . '/storage/data'), DIRECTORY_SEPARATOR);
        if (!is_dir($dataDir)) {
            @mkdir($dataDir, 0750, true);
        }
        $dbPath = $dataDir . DIRECTORY_SEPARATOR . 'email_ledger.sqlite';
        $journalMode = (string) ($this->config['cache']['sqlite_journal_mode'] ?? 'DELETE');
        $pdo = SqliteConnectionFactory::open($dbPath, $journalMode, 5000, 'NORMAL', 0640);
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS email_ledger (
                id TEXT PRIMARY KEY,
                scope_key TEXT NOT NULL,
                idempotency_key TEXT NULL,
                message_id TEXT NOT NULL,
                status TEXT NOT NULL,
                latency_ms INTEGER NOT NULL,
                recipient_count INTEGER NOT NULL,
                masked_recipients_json TEXT NOT NULL,
                subject TEXT NOT NULL,
                attachment_count INTEGER NOT NULL DEFAULT 0,
                response_json TEXT NOT NULL,
                expires_at INTEGER NULL,
                created_at TEXT NOT NULL
            )'
        );
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_email_ledger_idem ON email_ledger(scope_key, idempotency_key)');
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_email_ledger_scope_ts ON email_ledger(scope_key, created_at)');
        return $pdo;
    }

    /**
     * @return array<string, mixed>|null
     */
    private function findIdempotentRecord(string $scopeKey, string $idempotencyKey): ?array
    {
        $pdo = $this->openLedgerDb();
        if ($pdo === null) {
            return null;
        }
        $stmt = $pdo->prepare(
            "SELECT response_json, expires_at FROM email_ledger WHERE scope_key = ? AND idempotency_key = ? AND status IN ('sent', 'sandbox') ORDER BY created_at DESC LIMIT 1"
        );
        $stmt->execute([$scopeKey, $idempotencyKey]);
        $row = $stmt->fetch(\PDO::FETCH_ASSOC);
        if (!is_array($row)) {
            return null;
        }
        if ($row['expires_at'] !== null && (int) $row['expires_at'] < time()) {
            return null;
        }
        $decoded = json_decode((string) $row['response_json'], true);
        return is_array($decoded) ? $decoded : null;
    }

    private function countDailySendsForScope(string $scopeKey): int
    {
        $pdo = $this->openLedgerDb();
        if ($pdo === null) {
            return 0;
        }
        $since = gmdate('c', time() - 86400);
        $stmt = $pdo->prepare(
            "SELECT COUNT(*) FROM email_ledger WHERE scope_key = ? AND status = 'sent' AND created_at >= ?"
        );
        $stmt->execute([$scopeKey, $since]);
        return (int) $stmt->fetchColumn();
    }

    /**
     * @param string[] $maskedRecipients
     * @param array<int, array<string, mixed>> $attachments
     * @param array<string, mixed> $response
     */
    private function recordLedgerEntry(
        string $id,
        string $scopeKey,
        string $idempotencyKey,
        string $messageId,
        string $status,
        int $latencyMs,
        array $maskedRecipients,
        string $subject,
        array $attachments,
        array $response
    ): void {
        try {
            $pdo = $this->openLedgerDb();
            if ($pdo === null) {
                return;
            }
            $stmt = $pdo->prepare(
                'INSERT OR REPLACE INTO email_ledger (
                    id, scope_key, idempotency_key, message_id, status, latency_ms,
                    recipient_count, masked_recipients_json, subject, attachment_count,
                    response_json, expires_at, created_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            );
            $stmt->execute([
                $id,
                $scopeKey,
                $idempotencyKey !== '' ? $idempotencyKey : null,
                $messageId,
                $status,
                $latencyMs,
                count($maskedRecipients),
                json_encode($maskedRecipients, JSON_UNESCAPED_SLASHES) ?: '[]',
                $subject,
                count($attachments),
                json_encode($response, JSON_UNESCAPED_SLASHES) ?: '{}',
                $idempotencyKey !== '' ? (time() + 86400) : null,
                gmdate('c'),
            ]);
        } catch (\Throwable) {
            // Best-effort ledger write
        }
    }

    /**
     * @return array<string, mixed>
     */
    private function getMailConfig(): array
    {
        return is_array($this->config['mail'] ?? null) ? $this->config['mail'] : [];
    }

    private function resolveFromAddress(): string
    {
        $mailCfg = $this->getMailConfig();
        $contactCfg = is_array($this->config['contact'] ?? null) ? $this->config['contact'] : [];

        $candidates = [
            $mailCfg['from'] ?? null,
            $contactCfg['from'] ?? null,
            getenv('MAIL_FROM') ?: null,
            getenv('CONTACT_FROM_EMAIL') ?: null,
        ];

        foreach ($candidates as $candidate) {
            if (!is_string($candidate)) {
                continue;
            }
            $valid = $this->sanitizeEmail($candidate);
            if ($valid !== null) {
                return $valid;
            }
        }

        return self::DEFAULT_FROM;
    }

    private function resolveFromName(): string
    {
        $mailCfg = $this->getMailConfig();
        $name = $this->sanitizeSingleLine((string) ($mailCfg['from_name'] ?? self::DEFAULT_FROM_NAME), 80);
        return $name !== '' ? $name : self::DEFAULT_FROM_NAME;
    }

    /**
     * @return string[]
     */
    private function resolveAllowedDomains(): array
    {
        $mailCfg = $this->getMailConfig();
        $raw = $mailCfg['allowed_domains'] ?? [];
        if (is_string($raw)) {
            $raw = array_map('trim', explode(',', $raw));
        }
        if (!is_array($raw)) {
            return [];
        }

        $domains = [];
        foreach ($raw as $item) {
            if (!is_string($item)) {
                continue;
            }
            $clean = strtolower(trim($item));
            $clean = ltrim($clean, '@');
            if ($clean !== '' && preg_match('/^[a-z0-9.-]+\.[a-z]{2,}$/', $clean)) {
                $domains[] = $clean;
            }
        }

        return array_values(array_unique($domains));
    }

    /**
     * @return string[]
     */
    private function parseRecipientList(mixed $raw, bool $required): array
    {
        $items = [];
        if (is_string($raw)) {
            $items = array_map('trim', explode(',', $raw));
        } elseif (is_array($raw)) {
            foreach ($raw as $entry) {
                if (is_string($entry)) {
                    $items[] = trim($entry);
                }
            }
        }

        $valid = [];
        foreach ($items as $item) {
            if ($item === '') {
                continue;
            }
            $email = $this->sanitizeEmail($item);
            if ($email === null) {
                throw new \InvalidArgumentException('Invalid email address: ' . $this->sanitizeSingleLine($item, 80));
            }
            $valid[] = $email;
        }

        $unique = array_values(array_unique($valid));
        if ($required && count($unique) === 0) {
            throw new \InvalidArgumentException('At least one valid recipient email address is required in "to".');
        }
        return $unique;
    }

    private function sanitizeEmail(string $raw): ?string
    {
        $trimmed = trim($raw);
        if ($trimmed === '' || strlen($trimmed) > 254) {
            return null;
        }
        if (preg_match('/[\r\n\0\x00-\x1f\x7f]/', $trimmed) === 1) {
            return null;
        }
        $validated = filter_var($trimmed, FILTER_VALIDATE_EMAIL);
        return is_string($validated) ? strtolower($validated) : null;
    }

    private function sanitizeSingleLine(string $raw, int $maxLength): string
    {
        $cleaned = preg_replace('/[\r\n\0\x00-\x1f\x7f]+/', ' ', $raw);
        $collapsed = preg_replace('/\s+/', ' ', is_string($cleaned) ? $cleaned : '');
        $trimmed = trim(is_string($collapsed) ? $collapsed : '');
        return mb_substr($trimmed, 0, $maxLength, 'UTF-8');
    }

    private function extractDomain(string $email): string
    {
        $at = strrchr($email, '@');
        $domain = is_string($at) ? substr($at, 1) : 'localhost';
        return preg_match('/^[a-z0-9.-]+$/i', $domain) ? $domain : 'localhost';
    }

    /**
     * @param string[] $to
     * @param string[] $cc
     * @return array{encoded_subject: string, mail_headers: string[], body: string, full_message: string}
     */
    /**
     * @param string[] $to
     * @param string[] $cc
     * @param array<string, string> $customHeaders
     * @param array<int, array{filename: string, mime_type: string, bytes: string}> $attachments
     * @return array{encoded_subject: string, mail_headers: string[], body: string, full_message: string}
     */
    private function buildMimeMessage(
        string $fromEmail,
        string $fromName,
        array $to,
        array $cc,
        ?string $replyTo,
        string $subject,
        string $textBody,
        string $htmlBody,
        string $messageId,
        array $customHeaders = [],
        array $attachments = []
    ): array {
        $encodedFromName = '=?UTF-8?B?' . base64_encode($fromName) . '?=';
        $encodedSubject = '=?UTF-8?B?' . base64_encode($subject) . '?=';

        $commonHeaders = [
            'Date: ' . gmdate('D, d M Y H:i:s') . ' +0000',
            'Message-ID: ' . $messageId,
            'MIME-Version: 1.0',
            'From: ' . $encodedFromName . ' <' . $fromEmail . '>',
        ];

        if (count($cc) > 0) {
            $commonHeaders[] = 'Cc: ' . implode(', ', $cc);
        }
        if ($replyTo !== null) {
            $commonHeaders[] = 'Reply-To: ' . $replyTo;
        }
        foreach ($customHeaders as $hk => $hv) {
            $commonHeaders[] = $hk . ': ' . $hv;
        }
        $commonHeaders[] = 'X-Mailer: PapiHost-Agent/1.4';

        $contentHeaders = [];
        if ($textBody !== '' && $htmlBody !== '') {
            $boundary = 'ph_alt_' . bin2hex(random_bytes(12));
            $innerContentType = 'multipart/alternative; boundary="' . $boundary . '"';
            $innerBody = implode("\r\n", [
                '--' . $boundary,
                'Content-Type: text/plain; charset=UTF-8',
                'Content-Transfer-Encoding: base64',
                '',
                chunk_split(base64_encode($textBody)),
                '--' . $boundary,
                'Content-Type: text/html; charset=UTF-8',
                'Content-Transfer-Encoding: base64',
                '',
                chunk_split(base64_encode($htmlBody)),
                '--' . $boundary . '--',
                '',
            ]);
            $innerTransferEncoding = null;
        } elseif ($htmlBody !== '') {
            $innerContentType = 'text/html; charset=UTF-8';
            $innerBody = chunk_split(base64_encode($htmlBody));
            $innerTransferEncoding = 'base64';
        } else {
            $innerContentType = 'text/plain; charset=UTF-8';
            $innerBody = chunk_split(base64_encode($textBody));
            $innerTransferEncoding = 'base64';
        }

        if (count($attachments) > 0) {
            $mixedBoundary = 'ph_mix_' . bin2hex(random_bytes(12));
            $contentHeaders[] = 'Content-Type: multipart/mixed; boundary="' . $mixedBoundary . '"';
            $parts = [
                '--' . $mixedBoundary,
                'Content-Type: ' . $innerContentType,
            ];
            if ($innerTransferEncoding !== null) {
                $parts[] = 'Content-Transfer-Encoding: ' . $innerTransferEncoding;
            }
            $parts[] = '';
            $parts[] = $innerBody;

            foreach ($attachments as $att) {
                $safeName = str_replace(['"', "\r", "\n"], '', $att['filename']);
                $parts[] = '--' . $mixedBoundary;
                $parts[] = 'Content-Type: ' . $att['mime_type'] . '; name="' . $safeName . '"';
                $parts[] = 'Content-Disposition: attachment; filename="' . $safeName . '"';
                $parts[] = 'Content-Transfer-Encoding: base64';
                $parts[] = '';
                $parts[] = chunk_split(base64_encode($att['bytes']));
            }
            $parts[] = '--' . $mixedBoundary . '--';
            $parts[] = '';
            $body = implode("\r\n", $parts);
        } else {
            $contentHeaders[] = 'Content-Type: ' . $innerContentType;
            if ($innerTransferEncoding !== null) {
                $contentHeaders[] = 'Content-Transfer-Encoding: ' . $innerTransferEncoding;
            }
            $body = $innerBody;
        }

        $mailHeaders = array_merge($commonHeaders, $contentHeaders);
        $smtpHeaders = array_merge(
            [
                'To: ' . implode(', ', $to),
                'Subject: ' . $encodedSubject,
            ],
            $mailHeaders
        );

        return [
            'encoded_subject' => $encodedSubject,
            'mail_headers' => $mailHeaders,
            'body' => $body,
            'full_message' => implode("\r\n", $smtpHeaders) . "\r\n\r\n" . $body,
        ];
    }

    /**
     * Minimal zero-dependency RFC 5321 SMTP client supporting TLS, STARTTLS, and AUTH LOGIN/PLAIN.
     *
     * @param array<string, mixed> $smtp
     * @param string[] $recipients
     */
    private function deliverViaSmtp(array $smtp, string $fromEmail, array $recipients, string $fullMessage): void
    {
        $host = trim((string) ($smtp['host'] ?? ''));
        $port = max(1, min(65535, (int) ($smtp['port'] ?? 587)));
        $encryption = strtolower(trim((string) ($smtp['encryption'] ?? 'starttls')));
        $username = (string) ($smtp['username'] ?? '');
        $password = (string) ($smtp['password'] ?? '');
        $timeout = max(5, min(30, (int) ($smtp['timeout'] ?? 15)));

        if ($host === '' || preg_match('/[\r\n\s]/', $host) === 1) {
            throw new \RuntimeException('Invalid SMTP host configuration.');
        }

        $scheme = $encryption === 'tls' || $encryption === 'ssl' ? 'ssl://' : 'tcp://';
        $context = stream_context_create([
            'ssl' => [
                'verify_peer' => true,
                'verify_peer_name' => true,
                'allow_self_signed' => false,
            ],
        ]);

        $errno = 0;
        $errstr = '';
        $socket = @stream_socket_client(
            $scheme . $host . ':' . $port,
            $errno,
            $errstr,
            $timeout,
            STREAM_CLIENT_CONNECT,
            $context
        );

        if (!is_resource($socket)) {
            throw new \RuntimeException(sprintf('Could not connect to SMTP server %s:%d (%s).', $host, $port, $errstr ?: (string) $errno));
        }

        stream_set_timeout($socket, $timeout);

        try {
            $this->smtpExpect($socket, [220]);
            $ehloHost = $this->extractDomain($fromEmail);
            $ehloResp = $this->smtpCommand($socket, 'EHLO ' . $ehloHost, [250]);

            if ($encryption === 'starttls') {
                if (stripos($ehloResp, 'STARTTLS') === false) {
                    throw new \RuntimeException('SMTP server does not advertise STARTTLS support.');
                }
                $this->smtpCommand($socket, 'STARTTLS', [220]);
                $cryptoOk = @stream_socket_enable_crypto($socket, true, STREAM_CRYPTO_METHOD_TLS_CLIENT);
                if ($cryptoOk !== true) {
                    throw new \RuntimeException('Failed to negotiate STARTTLS encryption with SMTP server.');
                }
                $ehloResp = $this->smtpCommand($socket, 'EHLO ' . $ehloHost, [250]);
            }

            if ($username !== '') {
                if (stripos($ehloResp, 'PLAIN') !== false) {
                    $authToken = base64_encode("\0" . $username . "\0" . $password);
                    $this->smtpCommand($socket, 'AUTH PLAIN ' . $authToken, [235]);
                } else {
                    $this->smtpCommand($socket, 'AUTH LOGIN', [334]);
                    $this->smtpCommand($socket, base64_encode($username), [334]);
                    $this->smtpCommand($socket, base64_encode($password), [235]);
                }
            }

            $this->smtpCommand($socket, 'MAIL FROM:<' . $fromEmail . '>', [250]);
            foreach ($recipients as $rcpt) {
                $this->smtpCommand($socket, 'RCPT TO:<' . $rcpt . '>', [250, 251]);
            }

            $this->smtpCommand($socket, 'DATA', [354]);

            // RFC 5321 dot-stuffing
            $normalized = str_replace(["\r\n", "\r"], "\n", $fullMessage);
            $stuffed = preg_replace('/^\./m', '..', $normalized);
            $wireBody = str_replace("\n", "\r\n", is_string($stuffed) ? $stuffed : $normalized);

            fwrite($socket, $wireBody . "\r\n.\r\n");
            $this->smtpExpect($socket, [250]);
            @fwrite($socket, "QUIT\r\n");
        } finally {
            fclose($socket);
        }
    }

    /**
     * @param resource $socket
     * @param int[] $expectedCodes
     */
    private function smtpCommand($socket, string $command, array $expectedCodes): string
    {
        $written = @fwrite($socket, $command . "\r\n");
        if ($written === false) {
            throw new \RuntimeException('Failed writing to SMTP connection.');
        }
        return $this->smtpExpect($socket, $expectedCodes);
    }

    /**
     * @param resource $socket
     * @param int[] $expectedCodes
     */
    private function smtpExpect($socket, array $expectedCodes): string
    {
        $response = '';
        $code = 0;

        while (($line = fgets($socket, 1024)) !== false) {
            $response .= $line;
            if (strlen($line) >= 3 && ctype_digit(substr($line, 0, 3))) {
                $code = (int) substr($line, 0, 3);
            }
            if (strlen($line) < 4 || $line[3] === ' ') {
                break;
            }
        }

        if (!in_array($code, $expectedCodes, true)) {
            $snippet = $this->sanitizeSingleLine($response, 180);
            throw new \RuntimeException(sprintf('Unexpected SMTP response (%d): %s', $code, $snippet !== '' ? $snippet : 'connection closed'));
        }

        return $response;
    }

    private function getDataDir(): string
    {
        $dir = (string) ($this->config['data_dir'] ?? (defined('PAPIHOST_STORAGE_DIR') ? PAPIHOST_STORAGE_DIR . '/data' : ''));
        if ($dir !== '' && !is_dir($dir)) {
            @mkdir($dir, 0750, true);
        }
        return rtrim($dir, DIRECTORY_SEPARATOR);
    }

    private function getLogFilePath(): string
    {
        return $this->getDataDir() . DIRECTORY_SEPARATOR . 'mail_log.jsonl';
    }

    private function getRateLimitFilePath(): string
    {
        return $this->getDataDir() . DIRECTORY_SEPARATOR . 'mail_ratelimit.json';
    }

    private function countRecentSends(): int
    {
        $file = $this->getRateLimitFilePath();
        if (!is_file($file)) {
            return 0;
        }
        $raw = @file_get_contents($file);
        if (!is_string($raw) || $raw === '') {
            return 0;
        }
        $timestamps = json_decode($raw, true);
        if (!is_array($timestamps)) {
            return 0;
        }
        $cutoff = time() - 3600;
        $recent = array_filter($timestamps, static fn($ts): bool => (int) $ts > $cutoff);
        return count($recent);
    }

    /**
     * @return array{allowed: bool, count: int}
     */
    private function consumeHourlyQuota(int $limit): array
    {
        $file = $this->getRateLimitFilePath();
        $fp = @fopen($file, 'c+');
        if ($fp === false) {
            return ['allowed' => true, 'count' => 1];
        }

        flock($fp, LOCK_EX);
        $raw = stream_get_contents($fp);
        $timestamps = is_string($raw) && $raw !== '' ? json_decode($raw, true) : [];
        if (!is_array($timestamps)) {
            $timestamps = [];
        }

        $now = time();
        $cutoff = $now - 3600;
        $recent = array_values(array_filter($timestamps, static fn($ts): bool => (int) $ts > $cutoff));

        if (count($recent) >= $limit) {
            flock($fp, LOCK_UN);
            fclose($fp);
            return ['allowed' => false, 'count' => count($recent)];
        }

        $recent[] = $now;
        ftruncate($fp, 0);
        rewind($fp);
        fwrite($fp, (string) json_encode($recent));
        flock($fp, LOCK_UN);
        fclose($fp);

        return ['allowed' => true, 'count' => count($recent)];
    }

    /**
     * @param array<string, mixed> $record
     */
    private function appendLog(array $record): void
    {
        $line = json_encode($record, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        if (is_string($line)) {
            @file_put_contents($this->getLogFilePath(), $line . "\n", FILE_APPEND | LOCK_EX);
        }
    }
}
