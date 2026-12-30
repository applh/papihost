<?php
declare(strict_types=1);

namespace PapiHost;

/**
 * Contact form handler for the applh.com AI Startup Studio landing page.
 *
 * Resolves sender (`from`) and recipient (`to`) addresses from:
 * 1. Explicit values in config/config.php (`contact.from` / `contact.to`, or flat keys)
 * 2. Server environment variables (`CONTACT_FROM_EMAIL` / `MAIL_FROM`, `CONTACT_TO_EMAIL` / `MAIL_TO`)
 * 3. Default fallback: `contact@applh.com`
 */
final class ContactMailer
{
    public const DEFAULT_EMAIL = 'contact@applh.com';
    public const PUBLISHED_DOMAIN = 'applh.com';
    private const MAX_RATE_LIMIT_BUCKETS = 2000;

    /** @var array<string, string> */
    public const TOPICS = [
        'studio' => 'General Studio Inquiry (applh.com)',
        'fraise' => 'fraise.ai.studio — Applied AI Products',
        'formations' => 'formations.ai.studio — AI Training & Workshops',
        'partnership' => 'Venture Co-Building & Partnerships',
    ];

    /** @var array<string, mixed> */
    private array $config;

    /**
     * @param array<string, mixed>|null $config
     */
    public function __construct(?array $config = null)
    {
        if (is_array($config)) {
            $this->config = $config;
            return;
        }

        try {
            $this->config = isConfigured() ? loadConfig() : [];
        } catch (\Throwable) {
            $this->config = [];
        }
    }

    /**
     * Resolves validated `from` and `to` addresses from config.php, env vars, or default contact@applh.com.
     *
     * @return array{from: string, to: string}
     */
    public function resolveAddresses(): array
    {
        $contactCfg = is_array($this->config['contact'] ?? null) ? $this->config['contact'] : [];

        $fromCandidates = [
            $contactCfg['from'] ?? null,
            $this->config['contact_from'] ?? null,
            $this->config['mail_from'] ?? null,
            $this->config['from'] ?? null,
            getenv('CONTACT_FROM_EMAIL') ?: null,
            getenv('MAIL_FROM') ?: null,
            getenv('APPLH_CONTACT_FROM') ?: null,
        ];

        $toCandidates = [
            $contactCfg['to'] ?? null,
            $this->config['contact_to'] ?? null,
            $this->config['mail_to'] ?? null,
            $this->config['to'] ?? null,
            getenv('CONTACT_TO_EMAIL') ?: null,
            getenv('MAIL_TO') ?: null,
            getenv('APPLH_CONTACT_TO') ?: null,
        ];

        return [
            'from' => $this->firstValidEmail($fromCandidates) ?? self::DEFAULT_EMAIL,
            'to' => $this->firstValidEmail($toCandidates) ?? self::DEFAULT_EMAIL,
        ];
    }

    /**
     * Issues a stateless time-bounded HMAC-SHA256 CSRF token (no PHP session files needed).
     */
    public function createCsrfToken(?int $now = null): string
    {
        $timestamp = (string) ($now ?? time());
        $signature = hash_hmac('sha256', 'applh-contact:' . $timestamp, $this->csrfSecret());
        return $timestamp . '.' . $signature;
    }

    public function verifyCsrfToken(string $token, int $maxAgeSec = 7200): bool
    {
        $parts = explode('.', trim($token), 2);
        if (count($parts) !== 2 || !ctype_digit($parts[0])) {
            return false;
        }

        $ts = (int) $parts[0];
        $now = time();
        if ($ts > $now + 60 || ($now - $ts) > $maxAgeSec) {
            return false;
        }

        $expected = hash_hmac('sha256', 'applh-contact:' . $parts[0], $this->csrfSecret());
        return hash_equals($expected, $parts[1]);
    }

    /**
     * Validates and dispatches an incoming contact submission.
     *
     * @param array<string, mixed> $input
     * @return array{ok: bool, status: int, message: string, referenceId?: string, to?: string, fieldErrors?: array<string, string>}
     */
    public function handleSubmission(array $input, bool $verifyCsrf = true): array
    {
        if ($verifyCsrf) {
            $token = (string) ($input['csrf_token'] ?? '');
            if (!$this->verifyCsrfToken($token)) {
                return [
                    'ok' => false,
                    'status' => 403,
                    'message' => 'Your form session expired. Please reload the page and submit again.',
                ];
            }
        }

        $clientIp = (string) ($_SERVER['REMOTE_ADDR'] ?? 'unknown');
        if (!$this->checkRateLimit($clientIp)) {
            return [
                'ok' => false,
                'status' => 429,
                'message' => 'Too many messages sent recently. Please wait a few minutes and try again.',
            ];
        }

        // Silent honeypot for automated bots
        $honeypot = trim((string) ($input['website'] ?? ''));
        $addresses = $this->resolveAddresses();
        if ($honeypot !== '') {
            return [
                'ok' => true,
                'status' => 200,
                'referenceId' => 'APPLH-RECEIVED',
                'message' => 'Thank you. Your inquiry has been received.',
            ];
        }

        $name = $this->sanitizeSingleLine((string) ($input['name'] ?? ''), 120);
        $rawEmail = trim((string) ($input['email'] ?? ''));
        $email = $this->sanitizeEmail($rawEmail);
        $organization = $this->sanitizeSingleLine((string) ($input['organization'] ?? ''), 120);
        $topicKey = trim((string) ($input['topic'] ?? 'studio'));
        if (!array_key_exists($topicKey, self::TOPICS)) {
            $topicKey = 'studio';
        }
        $message = trim(str_replace(["\r\n", "\r"], "\n", (string) ($input['message'] ?? '')));

        $fieldErrors = [];
        if (mb_strlen($name, 'UTF-8') < 2) {
            $fieldErrors['name'] = 'Please enter your name (at least 2 characters).';
        }
        if ($email === null) {
            $fieldErrors['email'] = 'Please enter a valid email address.';
        }
        if (mb_strlen($message, 'UTF-8') < 10) {
            $fieldErrors['message'] = 'Please include a brief message (at least 10 characters).';
        } elseif (mb_strlen($message, 'UTF-8') > 3000) {
            $fieldErrors['message'] = 'Message must be 3,000 characters or fewer.';
        }

        if (count($fieldErrors) > 0) {
            $firstError = reset($fieldErrors);
            return [
                'ok' => false,
                'status' => 400,
                'message' => is_string($firstError) ? $firstError : 'Please review the highlighted fields.',
                'fieldErrors' => $fieldErrors,
            ];
        }

        $topicLabel = self::TOPICS[$topicKey];
        $referenceId = 'APPLH-' . strtoupper(bin2hex(random_bytes(4)));
        $rawSubject = sprintf('[%s] %s — %s', self::PUBLISHED_DOMAIN, $topicLabel, $name);
        $encodedSubject = '=?UTF-8?B?' . base64_encode($this->sanitizeSingleLine($rawSubject, 180)) . '?=';

        $bodyLines = [
            'New inquiry received via https://' . self::PUBLISHED_DOMAIN . '/',
            'Reference: ' . $referenceId,
            'Date (UTC): ' . gmdate('Y-m-d H:i:s') . ' UTC',
            'Topic: ' . $topicLabel,
            'Name: ' . $name,
            'Email: ' . $email,
        ];
        if ($organization !== '') {
            $bodyLines[] = 'Organization: ' . $organization;
        }
        $bodyLines[] = '';
        $bodyLines[] = 'Message:';
        $bodyLines[] = $message;

        $mailBody = implode("\r\n", $bodyLines);

        $headers = [
            'MIME-Version: 1.0',
            'Content-Type: text/plain; charset=UTF-8',
            'Content-Transfer-Encoding: 8bit',
            'From: applh.com Studio <' . $addresses['from'] . '>',
            'Reply-To: ' . $email,
            'X-Auto-Response-Suppress: OOF, AutoReply',
        ];

        $sent = @mail($addresses['to'], $encodedSubject, $mailBody, implode("\r\n", $headers));
        $this->recordSubmissionLog($referenceId, $topicKey, $addresses['from'], $addresses['to'], $sent);

        if (!$sent) {
            return [
                'ok' => false,
                'status' => 502,
                'message' => 'Mail delivery is currently unavailable on this server. Please try again later.',
            ];
        }

        return [
            'ok' => true,
            'status' => 200,
            'referenceId' => $referenceId,
            'message' => sprintf('Thank you, %s. Your message has been sent to the applh.com studio team.', $name),
        ];
    }

    /**
     * @param array<int, mixed> $candidates
     */
    private function firstValidEmail(array $candidates): ?string
    {
        foreach ($candidates as $candidate) {
            if (!is_string($candidate)) {
                continue;
            }
            $valid = $this->sanitizeEmail($candidate);
            if ($valid !== null) {
                return $valid;
            }
        }
        return null;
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
        if (!is_string($validated)) {
            return null;
        }
        return strtolower($validated);
    }

    private function sanitizeSingleLine(string $raw, int $maxLength): string
    {
        $cleaned = preg_replace('/[\r\n\0\x00-\x1f\x7f]+/', ' ', $raw);
        $collapsed = preg_replace('/\s+/', ' ', is_string($cleaned) ? $cleaned : '');
        $trimmed = trim(is_string($collapsed) ? $collapsed : '');
        return mb_substr($trimmed, 0, $maxLength, 'UTF-8');
    }

    private function csrfSecret(): string
    {
        $configured = (string) ($this->config['hmac_secret'] ?? '');
        if ($configured !== '' && !str_starts_with($configured, 'REPLACE_WITH_')) {
            return $configured;
        }
        $apiKey = (string) ($this->config['api_key'] ?? '');
        if ($apiKey !== '' && !str_starts_with($apiKey, 'REPLACE_WITH_')) {
            return hash('sha256', 'applh-contact-csrf|' . $apiKey);
        }
        return hash('sha256', __FILE__ . '|' . self::PUBLISHED_DOMAIN);
    }

    private function checkRateLimit(string $ip): bool
    {
        $dataDir = (string) ($this->config['data_dir'] ?? (defined('PAPIHOST_STORAGE_DIR') ? PAPIHOST_STORAGE_DIR . '/data' : ''));
        if ($dataDir === '' || (!is_dir($dataDir) && !@mkdir($dataDir, 0750, true))) {
            return true;
        }

        $file = rtrim($dataDir, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'contact_ratelimit.json';
        $fp = @fopen($file, 'c+');
        if ($fp === false) {
            return true;
        }
        @chmod($file, 0640);

        flock($fp, LOCK_EX);
        try {
            $raw = stream_get_contents($fp);
            $state = is_string($raw) && $raw !== '' ? json_decode($raw, true) : [];
            if (!is_array($state)) {
                $state = [];
            }

            $now = time();
            $windowSec = 600;
            $maxPerWindow = 5;
            $bucketKey = hash('sha256', $ip);

            foreach ($state as $k => $timestamps) {
                if (!is_array($timestamps)) {
                    unset($state[$k]);
                    continue;
                }
                $filtered = array_values(array_filter($timestamps, static fn($ts): bool => ((int) $ts) > ($now - $windowSec)));
                if (count($filtered) === 0) {
                    unset($state[$k]);
                } else {
                    $state[$k] = $filtered;
                }
            }

            $current = is_array($state[$bucketKey] ?? null) ? $state[$bucketKey] : [];
            if (count($current) >= $maxPerWindow) {
                return false;
            }

            $current[] = $now;
            $state[$bucketKey] = $current;

            if (count($state) > self::MAX_RATE_LIMIT_BUCKETS) {
                uasort($state, static function (array $a, array $b): int {
                    $la = count($a) > 0 ? (int) $a[count($a) - 1] : 0;
                    $lb = count($b) > 0 ? (int) $b[count($b) - 1] : 0;
                    return $lb <=> $la;
                });
                $state = array_slice($state, 0, self::MAX_RATE_LIMIT_BUCKETS, true);
            }

            ftruncate($fp, 0);
            rewind($fp);
            fwrite($fp, (string) json_encode($state));
            fflush($fp);
            return true;
        } finally {
            flock($fp, LOCK_UN);
            fclose($fp);
        }
    }

    private function recordSubmissionLog(string $referenceId, string $topic, string $from, string $to, bool $sent): void
    {
        $dataDir = (string) ($this->config['data_dir'] ?? (defined('PAPIHOST_STORAGE_DIR') ? PAPIHOST_STORAGE_DIR . '/data' : ''));
        if ($dataDir === '' || !is_dir($dataDir)) {
            return;
        }
        $logFile = rtrim($dataDir, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'contact.log';
        $line = json_encode([
            'ts' => gmdate('c'),
            'ref' => $referenceId,
            'topic' => $topic,
            'from' => $from,
            'to' => $to,
            'sent' => $sent,
        ], JSON_UNESCAPED_SLASHES);
        if (is_string($line)) {
            if (@file_put_contents($logFile, $line . "\n", FILE_APPEND | LOCK_EX) !== false) {
                @chmod($logFile, 0640);
            }
        }
    }
}
