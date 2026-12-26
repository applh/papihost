<?php
declare(strict_types=1);

namespace PapiHost\Forms;

use PapiHost\Cache\CacheConfig;
use PapiHost\Cache\SafePath;
use PapiHost\Core\HardenedHttpClient;
use PapiHost\Domains\ProxySecurityGuard;
use PapiHost\MailService;
use PapiHost\Plugins\PluginRuntime;
use PapiHost\Security;

/**
 * Public HTTP handler for hosted-domain form routes:
 *   GET  /_forms/runtime.js         -> Zero-dependency Light-DOM <papihost-form> Web Component
 *   GET  /_forms/token?form=<id>    -> Stateless HMAC-SHA256 submit token (no-store, cache-safe)
 *   GET  /_forms/<id>.json          -> Stripped public schema projection (private NEVER exposed)
 *   POST /_forms/<id>/submit        -> Validated form submission & backend action pipeline
 */
final class FormRuntimeHandler
{
    public const TOKEN_TTL_SEC = 7200; // 2 hours
    public const MAX_SUBMIT_BODY_BYTES = 131072; // 128 KB

    /** @var array<string, mixed> */
    private readonly array $config;
    private readonly FormManager $formManager;
    /** @var callable|null */
    private $mailDispatcher;
    /** @var callable|null */
    private $webhookTransport;
    /** @var callable|null */
    private $dnsResolver;
    private ?PluginRuntime $pluginRuntime;

    /**
     * @param array<string, mixed> $config
     * @param (callable(array<string, mixed>, string): array<string, mixed>)|null $mailDispatcher
     * @param (callable(string, string, int, string, array<string, string>, string): array{status: int, ok: bool, error?: string})|null $webhookTransport
     * @param (callable(string): string[])|null $dnsResolver
     */
    public function __construct(
        array $config,
        ?FormManager $formManager = null,
        ?callable $mailDispatcher = null,
        ?callable $webhookTransport = null,
        ?callable $dnsResolver = null,
        ?PluginRuntime $pluginRuntime = null
    ) {
        $this->config = $config;
        $this->formManager = $formManager ?? new FormManager(new Security($config), $config);
        $this->mailDispatcher = $mailDispatcher;
        $this->webhookTransport = $webhookTransport;
        $this->dnsResolver = $dnsResolver;
        $this->pluginRuntime = $pluginRuntime;
    }

    /**
     * Evaluates a `/_forms/*` request and returns a structured response plan (testable in CLI).
     *
     * @param array<string, mixed> $domainConfig Compiled DomainRegistry entry for the active host.
     * @param array<string, mixed> $server
     * @param array<string, mixed> $query
     * @param array<string, mixed>|null $parsedBody Optional pre-parsed POST body for CLI tests.
     * @return array{status: int, headers: array<string, string>, body: string, sendBody: bool}
     */
    public function prepareResponse(
        array $domainConfig,
        string $requestHost,
        string $rawUriPath,
        array $server = [],
        array $query = [],
        ?array $parsedBody = null
    ): array {
        $formsCfg = is_array($this->config['forms'] ?? null) ? $this->config['forms'] : [];
        if (($formsCfg['enabled'] ?? true) === false) {
            return $this->jsonResponse(404, ['ok' => false, 'error' => 'Domain forms are disabled on this host.']);
        }

        $method = strtoupper(trim((string) ($server['REQUEST_METHOD'] ?? 'GET')));
        $primaryHost = is_string($domainConfig['primary_host'] ?? null) && trim($domainConfig['primary_host']) !== ''
            ? SafePath::sanitizeHost((string) $domainConfig['primary_host'])
            : SafePath::sanitizeHost($requestHost);
        $zipFile = is_string($domainConfig['zip_file'] ?? null) && trim($domainConfig['zip_file']) !== ''
            ? trim((string) $domainConfig['zip_file'])
            : null;
        $zipDocroot = is_string($domainConfig['zip_docroot'] ?? null)
            ? trim((string) $domainConfig['zip_docroot'])
            : '';

        // 1. GET /_forms/runtime.js
        if ($rawUriPath === '/_forms/runtime.js') {
            if ($method !== 'GET' && $method !== 'HEAD') {
                return $this->jsonResponse(405, ['ok' => false, 'error' => 'Method not allowed.'], ['Allow' => 'GET, HEAD']);
            }
            $js = self::runtimeScriptSource();
            $etag = '"' . substr(hash('sha256', $js), 0, 16) . '"';
            $headers = [
                'Content-Type' => 'application/javascript; charset=utf-8',
                'Cache-Control' => 'public, max-age=3600',
                'ETag' => $etag,
                'X-Content-Type-Options' => 'nosniff',
            ];
            if (trim((string) ($server['HTTP_IF_NONE_MATCH'] ?? '')) === $etag) {
                return ['status' => 304, 'headers' => $headers, 'body' => '', 'sendBody' => false];
            }
            $headers['Content-Length'] = (string) strlen($js);
            return ['status' => 200, 'headers' => $headers, 'body' => $js, 'sendBody' => $method !== 'HEAD'];
        }

        // 2. GET /_forms/token?form=<id>
        if ($rawUriPath === '/_forms/token') {
            if ($method !== 'GET') {
                return $this->jsonResponse(405, ['ok' => false, 'error' => 'Method not allowed.'], ['Allow' => 'GET']);
            }
            $formId = strtolower(trim((string) ($query['form'] ?? '')));
            if (!FormSchemaValidator::isValidSlug($formId)) {
                return $this->jsonResponse(400, ['ok' => false, 'error' => 'Invalid form identifier.']);
            }
            $resolved = $this->formManager->resolveForm($primaryHost, $formId, $zipFile, $zipDocroot);
            if ($resolved === null) {
                return $this->jsonResponse(404, ['ok' => false, 'error' => 'Form not found.']);
            }
            $issuedAt = time();
            $token = $this->mintSubmitToken($primaryHost, $formId, $issuedAt);
            return $this->jsonResponse(200, [
                'ok' => true,
                'form_id' => $formId,
                'token' => $token,
                'expires_in_sec' => self::TOKEN_TTL_SEC,
            ], ['Cache-Control' => 'no-store, max-age=0']);
        }

        // 3. GET /_forms/<id>.json (strictly public projection only)
        if (preg_match('#^/_forms/([a-z0-9][a-z0-9_-]{0,63})\.json$#', $rawUriPath, $m) === 1) {
            if ($method !== 'GET' && $method !== 'HEAD') {
                return $this->jsonResponse(405, ['ok' => false, 'error' => 'Method not allowed.'], ['Allow' => 'GET, HEAD']);
            }
            $formId = $m[1];
            $resolved = $this->formManager->resolveForm($primaryHost, $formId, $zipFile, $zipDocroot);
            if ($resolved === null) {
                return $this->jsonResponse(404, ['ok' => false, 'error' => 'Form not found.']);
            }
            $body = (string) json_encode($resolved['public_projection'], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
            $etag = '"' . $resolved['version_hash'] . '"';
            $headers = [
                'Content-Type' => 'application/json; charset=utf-8',
                'Cache-Control' => 'public, max-age=300',
                'ETag' => $etag,
                'X-Content-Type-Options' => 'nosniff',
            ];
            if (trim((string) ($server['HTTP_IF_NONE_MATCH'] ?? '')) === $etag) {
                return ['status' => 304, 'headers' => $headers, 'body' => '', 'sendBody' => false];
            }
            $headers['Content-Length'] = (string) strlen($body);
            return ['status' => 200, 'headers' => $headers, 'body' => $body, 'sendBody' => $method !== 'HEAD'];
        }

        // 4. POST /_forms/<id>/submit
        if (preg_match('#^/_forms/([a-z0-9][a-z0-9_-]{0,63})/submit$#', $rawUriPath, $m) === 1) {
            if ($method !== 'POST') {
                return $this->jsonResponse(405, ['ok' => false, 'error' => 'Method not allowed.'], ['Allow' => 'POST']);
            }
            return $this->handleSubmit($primaryHost, $requestHost, $m[1], $zipFile, $zipDocroot, $server, $parsedBody);
        }

        return $this->jsonResponse(404, ['ok' => false, 'error' => 'Form endpoint not found.']);
    }

    /**
     * Generates a stateless HMAC-SHA256 submit token bound to host, form_id, and timestamp.
     */
    public function mintSubmitToken(string $primaryHost, string $formId, ?int $issuedAt = null): string
    {
        $ts = $issuedAt ?? time();
        $nonce = bin2hex(random_bytes(8));
        $payload = $primaryHost . '|' . $formId . '|' . $ts . '|' . $nonce;
        $sig = hash_hmac('sha256', $payload, $this->tokenSigningKey());
        return rtrim(strtr(base64_encode($payload . '|' . $sig), '+/', '-_'), '=');
    }

    /**
     * Verifies a stateless submit token against host, form_id, TTL, and min_submit_sec.
     *
     * @return array{ok: bool, error?: string}
     */
    public function verifySubmitToken(string $token, string $primaryHost, string $formId, int $minSubmitSec = 0): array
    {
        $trimmed = trim($token);
        if ($trimmed === '' || strlen($trimmed) > 512) {
            return ['ok' => false, 'error' => 'Missing or invalid form security token.'];
        }

        $b64 = strtr($trimmed, '-_', '+/');
        $pad = (4 - (strlen($b64) % 4)) % 4;
        $decoded = base64_decode($b64 . str_repeat('=', $pad), true);
        if (!is_string($decoded)) {
            return ['ok' => false, 'error' => 'Malformed form security token.'];
        }

        $parts = explode('|', $decoded);
        if (count($parts) !== 5) {
            return ['ok' => false, 'error' => 'Malformed form security token.'];
        }

        [$tokHost, $tokFormId, $tokTsStr, $tokNonce, $tokSig] = $parts;
        if ($tokHost !== $primaryHost || $tokFormId !== $formId || !ctype_digit($tokTsStr) || $tokNonce === '') {
            return ['ok' => false, 'error' => 'Form security token scope mismatch.'];
        }

        $expectedSig = hash_hmac('sha256', $tokHost . '|' . $tokFormId . '|' . $tokTsStr . '|' . $tokNonce, $this->tokenSigningKey());
        if (!hash_equals($expectedSig, $tokSig)) {
            return ['ok' => false, 'error' => 'Form security token signature verification failed.'];
        }

        $now = time();
        $issuedAt = (int) $tokTsStr;
        if ($issuedAt > $now + 10 || ($now - $issuedAt) > self::TOKEN_TTL_SEC) {
            return ['ok' => false, 'error' => 'Form security token has expired. Please reload and try again.'];
        }

        if ($minSubmitSec > 0 && ($now - $issuedAt) < $minSubmitSec) {
            return ['ok' => false, 'error' => 'Submission arrived too quickly. Please wait a moment and try again.'];
        }

        return ['ok' => true];
    }

    /**
     * @param array<string, mixed> $server
     * @param array<string, mixed>|null $parsedBody
     * @return array{status: int, headers: array<string, string>, body: string, sendBody: bool}
     */
    private function handleSubmit(
        string $primaryHost,
        string $requestHost,
        string $formId,
        ?string $zipFile,
        string $zipDocroot,
        array $server,
        ?array $parsedBody
    ): array {
        $resolved = $this->formManager->resolveForm($primaryHost, $formId, $zipFile, $zipDocroot);
        if ($resolved === null) {
            return $this->jsonResponse(404, ['ok' => false, 'error' => 'Form not found.']);
        }

        $spec = $resolved['spec'];
        $privateCfg = is_array($spec['private'] ?? null) ? $spec['private'] : [];
        $antiSpam = is_array($privateCfg['anti_spam'] ?? null) ? $privateCfg['anti_spam'] : [];
        $rateCfg = is_array($privateCfg['rate_limit'] ?? null) ? $privateCfg['rate_limit'] : [];
        $respCfg = is_array($privateCfg['response'] ?? null) ? $privateCfg['response'] : [];
        $actions = is_array($privateCfg['actions'] ?? null) ? $privateCfg['actions'] : [];

        $wantsJson = $this->clientWantsJson($server);

        // 1. Same-origin verification (Origin / Sec-Fetch-Site)
        if (!$this->verifySameOrigin($server, $requestHost, $primaryHost)) {
            return $this->jsonResponse(403, ['ok' => false, 'error' => 'Cross-origin form submissions are not permitted.']);
        }

        // 2. Parse request body (JSON or form-urlencoded)
        $payload = $parsedBody ?? $this->readPostPayload($server);
        if ($payload === null) {
            return $this->jsonResponse(400, ['ok' => false, 'error' => 'Invalid or oversized form submission payload.']);
        }

        // 3. Honeypot trap check
        if (($antiSpam['honeypot'] ?? true) === true) {
            $hpVal = trim((string) ($payload['_hp_field'] ?? ''));
            if ($hpVal !== '') {
                return $this->jsonResponse(422, ['ok' => false, 'error' => 'Spam protection rejected this submission.']);
            }
        }

        // 4. Stateless HMAC token + min_submit_sec check
        if (($antiSpam['require_token'] ?? true) === true) {
            $token = (string) ($payload['_token'] ?? ($server['HTTP_X_PAPIHOST_FORM_TOKEN'] ?? ''));
            $minSec = max(0, (int) ($antiSpam['min_submit_sec'] ?? 2));
            $tokCheck = $this->verifySubmitToken($token, $primaryHost, $formId, $minSec);
            if (!$tokCheck['ok']) {
                return $this->jsonResponse(403, ['ok' => false, 'error' => $tokCheck['error'] ?? 'Invalid form token.']);
            }
        }

        // 5. Rate limiting (per IP hash + per form in per-domain forms.sqlite)
        $clientIp = trim((string) ($server['REMOTE_ADDR'] ?? '0.0.0.0'));
        $ipHash = hash_hmac('sha256', $clientIp, $this->tokenSigningKey());
        $maxReq = max(1, min(120, (int) ($rateCfg['max_requests'] ?? 5)));
        $windowSec = max(10, min(86400, (int) ($rateCfg['window_sec'] ?? 300)));

        $rate = $this->formManager->formStore()->consumeRateLimit($primaryHost, $formId, $ipHash, $maxReq, $windowSec);
        if (!$rate['allowed']) {
            return $this->jsonResponse(
                429,
                ['ok' => false, 'error' => 'Too many submissions. Please wait before trying again.'],
                ['Retry-After' => (string) $rate['retry_after_sec']]
            );
        }

        // 6. Authoritative schema & visible_when validation
        $validation = FormSchemaValidator::validateSubmission($spec, $payload);
        if (!$validation['valid']) {
            return $this->jsonResponse(422, [
                'ok' => false,
                'error' => 'Please fix the highlighted fields and try again.',
                'field_errors' => $validation['errors'],
            ]);
        }

        $values = $validation['values'];
        $meta = [
            'host' => $primaryHost,
            'request_host' => $requestHost,
            'form_id' => $formId,
            'version_hash' => $resolved['version_hash'],
            'user_agent' => mb_substr(trim((string) ($server['HTTP_USER_AGENT'] ?? '')), 0, 200, 'UTF-8'),
            'submitted_at' => gmdate('c'),
            'remote_addr' => $clientIp,
        ];

        // 6b. Plugin `form.before_submit` veto / enrichment hook (e.g. CAPTCHA & attachments)
        if ($this->pluginRuntime !== null) {
            $before = $this->pluginRuntime->runFormBeforeSubmit($primaryHost, $formId, array_merge($payload, $values), $meta);
            if ($before['reject']) {
                return $this->jsonResponse($before['status'], [
                    'ok' => false,
                    'error' => $before['message'] !== '' ? $before['message'] : 'Submission rejected by form validation plugin.',
                ]);
            }
            foreach ($values as $k => $_) {
                if (array_key_exists($k, $before['payload'])) {
                    $values[$k] = $before['payload'][$k];
                }
            }
            if (isset($before['payload']['_attachments']) && is_array($before['payload']['_attachments'])) {
                $values['_attachments'] = $before['payload']['_attachments'];
            }
        }

        // 7. Execute private.actions pipeline (save_db first if present so data is never lost)
        $actionResults = [];
        $submissionId = null;

        foreach ($actions as $action) {
            $type = (string) ($action['type'] ?? '');
            if ($type === 'save_db') {
                $collection = (string) ($action['collection'] ?? $formId);
                $saved = $this->formManager->formStore()->insertSubmission(
                    $primaryHost,
                    $formId,
                    $collection,
                    $values,
                    $meta,
                    [],
                    $ipHash
                );
                $submissionId = $saved['id'];
                $actionResults[] = [
                    'type' => 'save_db',
                    'status' => 'ok',
                    'submission_id' => $submissionId,
                    'collection' => $collection,
                ];
            }
        }

        foreach ($actions as $action) {
            $type = (string) ($action['type'] ?? '');
            if ($type === 'save_db') {
                continue;
            }
            if ($type === 'send_email') {
                $actionResults[] = $this->executeEmailAction($action, $primaryHost, $formId, $values, $meta);
            } elseif ($type === 'webhook') {
                $actionResults[] = $this->executeWebhookAction($action, $primaryHost, $formId, $values, $meta, $submissionId);
            }
        }

        if ($submissionId !== null) {
            $this->formManager->formStore()->updateSubmissionActions($primaryHost, $submissionId, $actionResults);
        }

        if ($this->pluginRuntime !== null) {
            $this->pluginRuntime->emitLifecycleEvent('form.submitted', [
                'host' => $primaryHost,
                'form_id' => $formId,
                'submission_id' => $submissionId,
                'values' => $values,
                'meta' => $meta,
            ]);
        }

        $respMode = (string) ($respCfg['mode'] ?? 'json');
        $successMessage = (string) ($respCfg['success_message'] ?? 'Thank you! Your submission has been received.');
        $successRedirect = (string) ($respCfg['success_redirect'] ?? '');

        if (!$wantsJson && $respMode === 'redirect' && FormSchemaValidator::isSafeRelativePath($successRedirect)) {
            return [
                'status' => 303,
                'headers' => [
                    'Location' => $successRedirect,
                    'Cache-Control' => 'no-store, max-age=0',
                    'X-Content-Type-Options' => 'nosniff',
                ],
                'body' => '',
                'sendBody' => false,
            ];
        }

        return $this->jsonResponse(200, [
            'ok' => true,
            'form_id' => $formId,
            'submission_id' => $submissionId,
            'message' => $successMessage,
            'redirect' => ($respMode === 'redirect' && FormSchemaValidator::isSafeRelativePath($successRedirect))
                ? $successRedirect
                : null,
        ]);
    }

    /**
     * @param array<string, mixed> $action
     * @param array<string, mixed> $values
     * @param array<string, mixed> $meta
     * @return array<string, mixed>
     */
    private function executeEmailAction(
        array $action,
        string $host,
        string $formId,
        array $values,
        array $meta
    ): array {
        $alias = strtolower(trim((string) ($action['to_alias'] ?? '')));
        $formsCfg = is_array($this->config['forms'] ?? null) ? $this->config['forms'] : [];
        $aliases = is_array($formsCfg['email_aliases'] ?? null) ? $formsCfg['email_aliases'] : [];

        $recipient = $aliases[$alias] ?? null;
        if ($recipient === null && $alias === 'default') {
            $recipient = $this->config['contact']['to'] ?? ($this->config['mail']['from'] ?? null);
        }

        if ((!is_string($recipient) && !is_array($recipient)) || $recipient === '' || $recipient === []) {
            return [
                'type' => 'send_email',
                'to_alias' => $alias,
                'status' => 'skipped',
                'error' => sprintf('Email alias "%s" is not configured in config/config.php forms.email_aliases.', $alias),
            ];
        }

        $tplContext = array_merge($values, [
            'host' => $host,
            'form_id' => $formId,
            'submitted_at' => (string) ($meta['submitted_at'] ?? gmdate('c')),
        ]);
        $subject = FormSchemaValidator::renderTemplate(
            (string) ($action['subject_template'] ?? '[{{host}}] New {{form_id}} submission'),
            $tplContext,
            200
        );

        $lines = [
            sprintf('New form submission on %s (%s)', $host, $formId),
            sprintf('Submitted at: %s', (string) ($meta['submitted_at'] ?? gmdate('c'))),
            str_repeat('-', 44),
        ];
        foreach ($values as $k => $v) {
            $display = is_bool($v) ? ($v ? 'Yes' : 'No') : (string) $v;
            $lines[] = sprintf('%s: %s', $k, $display);
        }

        $mailPayload = [
            'to' => $recipient,
            'subject' => $subject !== '' ? $subject : sprintf('[%s] New %s submission', $host, $formId),
            'text' => implode("\n", $lines),
        ];

        $replyToField = (string) ($action['reply_to_field'] ?? '');
        if ($replyToField !== '' && isset($values[$replyToField]) && is_string($values[$replyToField])) {
            $candidate = trim($values[$replyToField]);
            if (filter_var($candidate, FILTER_VALIDATE_EMAIL) !== false && preg_match('/[\r\n]/', $candidate) !== 1) {
                $mailPayload['reply_to'] = $candidate;
            }
        }

        try {
            $actor = 'form:' . $host . '/' . $formId;
            if ($this->mailDispatcher !== null) {
                $res = ($this->mailDispatcher)($mailPayload, $actor);
            } else {
                $res = (new MailService($this->config))->sendEmail($mailPayload, $actor);
            }
            return [
                'type' => 'send_email',
                'to_alias' => $alias,
                'status' => 'ok',
                'mail_id' => $res['id'] ?? null,
            ];
        } catch (\Throwable $e) {
            return [
                'type' => 'send_email',
                'to_alias' => $alias,
                'status' => 'failed',
                'error' => $e->getMessage(),
            ];
        }
    }

    /**
     * @param array<string, mixed> $action
     * @param array<string, mixed> $values
     * @param array<string, mixed> $meta
     * @return array<string, mixed>
     */
    private function executeWebhookAction(
        array $action,
        string $host,
        string $formId,
        array $values,
        array $meta,
        ?string $submissionId
    ): array {
        $alias = strtolower(trim((string) ($action['webhook_alias'] ?? '')));
        $formsCfg = is_array($this->config['forms'] ?? null) ? $this->config['forms'] : [];
        $aliases = is_array($formsCfg['webhook_aliases'] ?? null) ? $formsCfg['webhook_aliases'] : [];
        $targetCfg = $aliases[$alias] ?? null;

        $url = '';
        $extraHeaders = [];
        $signingSecret = '';
        if (is_string($targetCfg)) {
            $url = trim($targetCfg);
        } elseif (is_array($targetCfg)) {
            $url = trim((string) ($targetCfg['url'] ?? ''));
            $extraHeaders = is_array($targetCfg['headers'] ?? null) ? $targetCfg['headers'] : [];
            $signingSecret = is_string($targetCfg['secret'] ?? null) ? trim($targetCfg['secret']) : '';
        }

        if ($url === '') {
            return [
                'type' => 'webhook',
                'webhook_alias' => $alias,
                'status' => 'skipped',
                'error' => sprintf('Webhook alias "%s" is not configured in config/config.php forms.webhook_aliases.', $alias),
            ];
        }

        try {
            $resolved = ProxySecurityGuard::resolveAndValidateTarget($url, [$host], $this->dnsResolver);
            if ($resolved['scheme'] !== 'https') {
                throw new \RuntimeException('Webhook alias URL must use https://.');
            }
        } catch (\Throwable $e) {
            return [
                'type' => 'webhook',
                'webhook_alias' => $alias,
                'status' => 'blocked',
                'error' => $e->getMessage(),
            ];
        }

        $bodyArr = [
            'event' => 'form.submitted',
            'host' => $host,
            'form_id' => $formId,
            'submission_id' => $submissionId,
            'values' => $values,
        ];
        if (($action['include_meta'] ?? true) === true) {
            $bodyArr['meta'] = $meta;
        }
        $jsonBody = (string) json_encode($bodyArr, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);

        $headers = [
            'Content-Type' => 'application/json; charset=utf-8',
            'User-Agent' => 'PapiHost-FormsWebhook/1.0',
            'X-PapiHost-Form-Id' => $formId,
            'X-PapiHost-Host' => $host,
        ];
        if ($signingSecret !== '') {
            $headers['X-PapiHost-Form-Signature'] = 'sha256=' . hash_hmac('sha256', $jsonBody, $signingSecret);
        }
        foreach ($extraHeaders as $hName => $hVal) {
            if (is_string($hName) && is_string($hVal) && preg_match('/[\r\n]/', $hName . $hVal) !== 1) {
                $headers[$hName] = $hVal;
            }
        }

        if ($this->webhookTransport !== null) {
            $res = ($this->webhookTransport)(
                $resolved['normalized_url'],
                $resolved['host'],
                $resolved['port'],
                $resolved['pinned_ip'],
                $headers,
                $jsonBody
            );
            return [
                'type' => 'webhook',
                'webhook_alias' => $alias,
                'status' => !empty($res['ok']) ? 'ok' : 'failed',
                'http_status' => (int) ($res['status'] ?? 0),
                'error' => $res['error'] ?? null,
            ];
        }

        if (!function_exists('curl_init')) {
            return [
                'type' => 'webhook',
                'webhook_alias' => $alias,
                'status' => 'failed',
                'error' => 'PHP cURL extension is unavailable.',
            ];
        }

        $curlHeaders = [];
        foreach ($headers as $k => $v) {
            $curlHeaders[] = $k . ': ' . $v;
        }

        try {
            $resp = HardenedHttpClient::send([
                'method' => 'POST',
                'url' => $resolved['normalized_url'],
                'host' => $resolved['host'],
                'port' => $resolved['port'],
                'pinned_ip' => $resolved['pinned_ip'],
                'headers' => $curlHeaders,
                'body' => $jsonBody,
                'connect_timeout_sec' => 4,
                'timeout_sec' => 6,
                'max_bytes' => 65536,
            ]);
            $httpStatus = $resp['status'];
            $ok = $httpStatus >= 200 && $httpStatus < 300;
            return [
                'type' => 'webhook',
                'webhook_alias' => $alias,
                'status' => $ok ? 'ok' : 'failed',
                'http_status' => $httpStatus,
                'error' => $ok ? null : ('HTTP ' . $httpStatus),
            ];
        } catch (\RuntimeException $e) {
            return [
                'type' => 'webhook',
                'webhook_alias' => $alias,
                'status' => 'failed',
                'http_status' => 0,
                'error' => $e->getMessage(),
            ];
        }
    }

    /**
     * @param array<string, mixed> $server
     */
    private function verifySameOrigin(array $server, string $requestHost, string $primaryHost): bool
    {
        $secFetchSite = strtolower(trim((string) ($server['HTTP_SEC_FETCH_SITE'] ?? '')));
        if ($secFetchSite !== '' && !in_array($secFetchSite, ['same-origin', 'same-site', 'none'], true)) {
            return false;
        }

        $origin = trim((string) ($server['HTTP_ORIGIN'] ?? ''));
        if ($origin !== '' && $origin !== 'null') {
            $parsedHost = strtolower((string) (parse_url($origin, PHP_URL_HOST) ?? ''));
            if ($parsedHost === '' || ($parsedHost !== $requestHost && $parsedHost !== $primaryHost)) {
                return false;
            }
        }

        return true;
    }

    /**
     * @param array<string, mixed> $server
     * @return array<string, mixed>|null
     */
    private function readPostPayload(array $server): ?array
    {
        $contentType = strtolower(trim((string) ($server['CONTENT_TYPE'] ?? '')));
        $raw = (string) file_get_contents('php://input');
        if (strlen($raw) > self::MAX_SUBMIT_BODY_BYTES) {
            return null;
        }

        if (str_contains($contentType, 'application/json')) {
            $decoded = json_decode($raw, true);
            return is_array($decoded) ? $decoded : null;
        }

        if ($_POST !== []) {
            return $_POST;
        }

        if ($raw !== '') {
            $parsed = [];
            parse_str($raw, $parsed);
            return is_array($parsed) ? $parsed : null;
        }

        return [];
    }

    /**
     * @param array<string, mixed> $server
     */
    private function clientWantsJson(array $server): bool
    {
        $accept = strtolower((string) ($server['HTTP_ACCEPT'] ?? ''));
        $ct = strtolower((string) ($server['CONTENT_TYPE'] ?? ''));
        $xrw = strtolower((string) ($server['HTTP_X_REQUESTED_WITH'] ?? ''));
        return str_contains($accept, 'application/json') || str_contains($ct, 'application/json') || $xrw === 'xmlhttprequest';
    }

    private function tokenSigningKey(): string
    {
        $secret = trim((string) ($this->config['hmac_secret'] ?? ''));
        if ($secret === '' || $secret === 'REPLACE_WITH_GENERATED_HMAC_SECRET') {
            $secret = trim((string) ($this->config['mcp']['token'] ?? 'papihost-forms-fallback-key'));
        }
        return hash('sha256', 'papihost-domain-forms-v1|' . $secret);
    }

    /**
     * @param array<string, mixed> $payload
     * @param array<string, string> $extraHeaders
     * @return array{status: int, headers: array<string, string>, body: string, sendBody: bool}
     */
    private function jsonResponse(int $status, array $payload, array $extraHeaders = []): array
    {
        $body = (string) json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        $headers = array_merge([
            'Content-Type' => 'application/json; charset=utf-8',
            'Cache-Control' => 'no-store, max-age=0',
            'X-Content-Type-Options' => 'nosniff',
            'Content-Length' => (string) strlen($body),
        ], $extraHeaders);

        return [
            'status' => $status,
            'headers' => $headers,
            'body' => $body,
            'sendBody' => true,
        ];
    }

    /**
     * Zero-dependency Light-DOM <papihost-form id="..."> Custom Element runtime.
     * Uses document.createElement + textContent exclusively (zero innerHTML on untrusted data).
     */
    public static function runtimeScriptSource(): string
    {
        return <<<'JS'
(() => {
  if (typeof window === 'undefined' || !window.customElements || window.customElements.get('papihost-form')) {
    return;
  }

  function injectBaseStyles() {
    if (document.getElementById('papihost-form-base-styles')) return;
    const style = document.createElement('style');
    style.id = 'papihost-form-base-styles';
    style.textContent = [
      ':where(papihost-form) { display: block; font-family: inherit; }',
      ':where(.pf-shell) { display: block; border: 1px solid rgba(15,23,42,0.12); border-radius: 12px; padding: 24px; background: var(--pf-bg, #ffffff); color: var(--pf-fg, #0f172a); }',
      ':where(.pf-shell[data-theme="dark"]) { --pf-bg: #0f172a; --pf-fg: #f8fafc; border-color: rgba(248,250,252,0.14); }',
      ':where(.pf-title) { margin: 0 0 6px; font-size: 1.25rem; font-weight: 600; line-height: 1.3; }',
      ':where(.pf-desc) { margin: 0 0 20px; font-size: 0.925rem; opacity: 0.78; line-height: 1.5; }',
      ':where(.pf-grid) { display: grid; grid-template-columns: 1fr; gap: 16px; }',
      '@media (min-width: 640px) { :where(.pf-grid[data-layout="two_column"]) { grid-template-columns: repeat(2, minmax(0, 1fr)); } :where(.pf-field[data-width="full"]) { grid-column: 1 / -1; } }',
      ':where(.pf-field) { display: flex; flex-direction: column; gap: 6px; }',
      ':where(.pf-field[hidden]) { display: none !important; }',
      ':where(.pf-label) { font-size: 0.875rem; font-weight: 500; }',
      ':where(.pf-req) { color: #dc2626; margin-left: 3px; }',
      ':where(.pf-input, .pf-select, .pf-textarea) { width: 100%; box-sizing: border-box; font: inherit; font-size: 0.9375rem; padding: 10px 12px; border: 1px solid rgba(15,23,42,0.2); border-radius: 8px; background: transparent; color: inherit; }',
      ':where(.pf-input:focus, .pf-select:focus, .pf-textarea:focus) { outline: 2px solid var(--pf-accent, #2563eb); outline-offset: 1px; border-color: var(--pf-accent, #2563eb); }',
      ':where(.pf-help) { font-size: 0.78rem; opacity: 0.7; }',
      ':where(.pf-field-error) { font-size: 0.8rem; color: #dc2626; margin: 0; }',
      ':where(.pf-check-row) { display: flex; align-items: flex-start; gap: 10px; font-size: 0.9rem; cursor: pointer; }',
      ':where(.pf-radio-group) { display: flex; flex-direction: column; gap: 8px; }',
      ':where(.pf-hp) { position: absolute !important; left: -9999px !important; width: 1px !important; height: 1px !important; overflow: hidden !important; }',
      ':where(.pf-submit) { margin-top: 20px; display: inline-flex; align-items: center; justify-content: center; padding: 10px 20px; border-radius: 8px; border: 0; background: var(--pf-accent, #2563eb); color: #ffffff; font: inherit; font-size: 0.9375rem; font-weight: 600; cursor: pointer; }',
      ':where(.pf-submit:disabled) { opacity: 0.6; cursor: not-allowed; }',
      ':where(.pf-status) { margin-top: 16px; padding: 12px 14px; border-radius: 8px; font-size: 0.9rem; }',
      ':where(.pf-status[data-kind="ok"]) { background: #ecfdf5; color: #065f46; border: 1px solid #a7f3d0; }',
      ':where(.pf-status[data-kind="error"]) { background: #fef2f2; color: #991b1b; border: 1px solid #fecaca; }'
    ].join('\n');
    document.head.appendChild(style);
  }

  function evaluateCondition(cond, values) {
    if (!cond || !cond.field || !cond.op) return true;
    const raw = values[cond.field];
    const actual = typeof raw === 'boolean' ? (raw ? 'true' : 'false') : String(raw ?? '').trim();
    const expected = typeof cond.value === 'boolean' ? (cond.value ? 'true' : 'false') : String(cond.value ?? '').trim();
    if (cond.op === 'eq') return actual === expected;
    if (cond.op === 'neq') return actual !== expected;
    if (cond.op === 'in') return Array.isArray(cond.value) && cond.value.map(String).includes(actual);
    if (cond.op === 'not_empty') return actual !== '' && actual !== 'false';
    if (cond.op === 'empty') return actual === '' || actual === 'false';
    return true;
  }

  class PapiHostFormElement extends HTMLElement {
    connectedCallback() {
      if (this._mounted) return;
      this._mounted = true;
      injectBaseStyles();
      const formId = (this.getAttribute('id') || this.getAttribute('form-id') || '').trim().toLowerCase();
      const basePath = (this.getAttribute('endpoint-base') || '/_forms').replace(/\/+$/, '');
      if (!formId) {
        this.renderError('Missing form id attribute on <papihost-form>.');
        return;
      }
      this._formId = formId;
      this._basePath = basePath;
      this._token = '';
      this.loadSchema();
    }

    renderError(msg) {
      this.textContent = '';
      const box = document.createElement('div');
      box.className = 'pf-status';
      box.dataset.kind = 'error';
      box.textContent = msg;
      this.appendChild(box);
    }

    async loadSchema() {
      this.textContent = '';
      const loading = document.createElement('div');
      loading.className = 'pf-desc';
      loading.textContent = 'Loading form...';
      this.appendChild(loading);

      try {
        const res = await fetch(this._basePath + '/' + encodeURIComponent(this._formId) + '.json', {
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) throw new Error('Form "' + this._formId + '" is unavailable.');
        const data = await res.json();
        this._spec = data;
        this.renderForm(data);
        if (data.runtime && data.runtime.require_token) {
          this.fetchToken();
        }
      } catch (err) {
        this.renderError(err instanceof Error ? err.message : 'Unable to load form.');
      }
    }

    async fetchToken() {
      try {
        const res = await fetch(this._basePath + '/token?form=' + encodeURIComponent(this._formId), {
          headers: { Accept: 'application/json' },
          cache: 'no-store',
        });
        if (!res.ok) return;
        const data = await res.json();
        if (data && data.ok && typeof data.token === 'string') {
          this._token = data.token;
        }
      } catch (_) {}
    }

    collectValues(formEl, fields) {
      const values = {};
      for (const f of fields) {
        if (f.type === 'checkbox') {
          const el = formEl.querySelector('[name="' + CSS.escape(f.name) + '"]');
          values[f.name] = Boolean(el && el.checked);
        } else if (f.type === 'radio') {
          const checked = formEl.querySelector('[name="' + CSS.escape(f.name) + '"]:checked');
          values[f.name] = checked ? checked.value : '';
        } else {
          const el = formEl.querySelector('[name="' + CSS.escape(f.name) + '"]');
          values[f.name] = el ? el.value : '';
        }
      }
      return values;
    }

    renderForm(spec) {
      const pub = spec.public || {};
      const ui = pub.ui || {};
      const fields = Array.isArray(pub.fields) ? pub.fields : [];

      this.textContent = '';
      const shell = document.createElement('div');
      shell.className = 'pf-shell';
      if (ui.theme) shell.dataset.theme = ui.theme;
      if (ui.accent_color && /^#[0-9a-fA-F]{6}$/.test(ui.accent_color)) {
        shell.style.setProperty('--pf-accent', ui.accent_color);
      }

      if (pub.title) {
        const h = document.createElement('h3');
        h.className = 'pf-title';
        h.textContent = pub.title;
        shell.appendChild(h);
      }
      if (pub.description) {
        const p = document.createElement('p');
        p.className = 'pf-desc';
        p.textContent = pub.description;
        shell.appendChild(p);
      }

      const form = document.createElement('form');
      form.method = 'POST';
      form.action = this._basePath + '/' + encodeURIComponent(this._formId) + '/submit';
      form.noValidate = true;

      const grid = document.createElement('div');
      grid.className = 'pf-grid';
      grid.dataset.layout = ui.layout || 'stacked';

      const fieldNodes = new Map();
      const errorNodes = new Map();

      for (const f of fields) {
        const wrap = document.createElement('div');
        wrap.className = 'pf-field';
        wrap.dataset.width = f.width || 'full';
        const inputId = 'pf_' + this._formId + '_' + f.name;

        if (f.type === 'hidden') {
          const hid = document.createElement('input');
          hid.type = 'hidden';
          hid.name = f.name;
          hid.value = f.default_value !== undefined ? String(f.default_value) : '';
          form.appendChild(hid);
          continue;
        }

        if (f.type === 'checkbox') {
          const row = document.createElement('label');
          row.className = 'pf-check-row';
          row.htmlFor = inputId;
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.id = inputId;
          cb.name = f.name;
          cb.checked = Boolean(f.default_value);
          cb.required = Boolean(f.required);
          const span = document.createElement('span');
          span.textContent = f.label || f.name;
          if (f.required) {
            const req = document.createElement('span');
            req.className = 'pf-req';
            req.textContent = '*';
            span.appendChild(req);
          }
          row.appendChild(cb);
          row.appendChild(span);
          wrap.appendChild(row);
        } else {
          const lbl = document.createElement('label');
          lbl.className = 'pf-label';
          lbl.htmlFor = inputId;
          lbl.textContent = f.label || f.name;
          if (f.required) {
            const req = document.createElement('span');
            req.className = 'pf-req';
            req.textContent = '*';
            lbl.appendChild(req);
          }
          wrap.appendChild(lbl);

          if (f.type === 'textarea') {
            const ta = document.createElement('textarea');
            ta.className = 'pf-textarea';
            ta.id = inputId;
            ta.name = f.name;
            ta.rows = f.rows || 4;
            if (f.placeholder) ta.placeholder = f.placeholder;
            if (f.default_value !== undefined) ta.value = String(f.default_value);
            if (f.required) ta.required = true;
            if (f.max_length) ta.maxLength = f.max_length;
            wrap.appendChild(ta);
          } else if (f.type === 'select') {
            const sel = document.createElement('select');
            sel.className = 'pf-select';
            sel.id = inputId;
            sel.name = f.name;
            if (f.required) sel.required = true;
            const blank = document.createElement('option');
            blank.value = '';
            blank.textContent = f.placeholder || 'Select an option';
            sel.appendChild(blank);
            for (const opt of f.options || []) {
              const o = document.createElement('option');
              o.value = String(opt.value);
              o.textContent = String(opt.label || opt.value);
              if (f.default_value !== undefined && String(f.default_value) === o.value) o.selected = true;
              sel.appendChild(o);
            }
            wrap.appendChild(sel);
          } else if (f.type === 'radio') {
            const rg = document.createElement('div');
            rg.className = 'pf-radio-group';
            for (const opt of f.options || []) {
              const rlbl = document.createElement('label');
              rlbl.className = 'pf-check-row';
              const rad = document.createElement('input');
              rad.type = 'radio';
              rad.name = f.name;
              rad.value = String(opt.value);
              if (f.default_value !== undefined && String(f.default_value) === rad.value) rad.checked = true;
              const txt = document.createElement('span');
              txt.textContent = String(opt.label || opt.value);
              rlbl.appendChild(rad);
              rlbl.appendChild(txt);
              rg.appendChild(rlbl);
            }
            wrap.appendChild(rg);
          } else {
            const inp = document.createElement('input');
            inp.className = 'pf-input';
            inp.id = inputId;
            inp.name = f.name;
            inp.type = f.type || 'text';
            if (f.placeholder) inp.placeholder = f.placeholder;
            if (f.default_value !== undefined) inp.value = String(f.default_value);
            if (f.required) inp.required = true;
            if (f.max_length) inp.maxLength = f.max_length;
            if (f.min !== undefined) inp.min = String(f.min);
            if (f.max !== undefined) inp.max = String(f.max);
            wrap.appendChild(inp);
          }
        }

        if (f.help_text) {
          const help = document.createElement('span');
          help.className = 'pf-help';
          help.textContent = f.help_text;
          wrap.appendChild(help);
        }

        const errEl = document.createElement('p');
        errEl.className = 'pf-field-error';
        errEl.hidden = true;
        wrap.appendChild(errEl);

        fieldNodes.set(f.name, { wrap, field: f });
        errorNodes.set(f.name, errEl);
        grid.appendChild(wrap);
      }

      form.appendChild(grid);

      if (spec.runtime && spec.runtime.honeypot) {
        const hpWrap = document.createElement('div');
        hpWrap.className = 'pf-hp';
        hpWrap.setAttribute('aria-hidden', 'true');
        const hp = document.createElement('input');
        hp.type = 'text';
        hp.name = '_hp_field';
        hp.tabIndex = -1;
        hp.autocomplete = 'off';
        hpWrap.appendChild(hp);
        form.appendChild(hpWrap);
      }

      const submitBtn = document.createElement('button');
      submitBtn.type = 'submit';
      submitBtn.className = 'pf-submit';
      submitBtn.textContent = pub.submit_label || 'Submit';
      form.appendChild(submitBtn);

      const statusBox = document.createElement('div');
      statusBox.className = 'pf-status';
      statusBox.hidden = true;
      form.appendChild(statusBox);

      const syncVisibility = () => {
        const vals = this.collectValues(form, fields);
        for (const [, entry] of fieldNodes) {
          const vis = evaluateCondition(entry.field.visible_when, vals);
          entry.wrap.hidden = !vis;
        }
      };

      form.addEventListener('input', syncVisibility);
      form.addEventListener('change', syncVisibility);
      syncVisibility();

      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        statusBox.hidden = true;
        for (const [, errNode] of errorNodes) {
          errNode.hidden = true;
          errNode.textContent = '';
        }

        if (spec.runtime && spec.runtime.require_token && !this._token) {
          await this.fetchToken();
        }

        const vals = this.collectValues(form, fields);
        const payload = Object.assign({}, vals);
        const hpInput = form.querySelector('[name="_hp_field"]');
        if (hpInput) payload._hp_field = hpInput.value;
        if (this._token) payload._token = this._token;

        submitBtn.disabled = true;
        const origLabel = submitBtn.textContent;
        submitBtn.textContent = 'Sending...';

        try {
          const res = await fetch(form.action, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify(payload),
          });
          const data = await res.json();
          if (!res.ok || !data.ok) {
            if (data && data.field_errors && typeof data.field_errors === 'object') {
              for (const [fname, msg] of Object.entries(data.field_errors)) {
                const node = errorNodes.get(fname);
                if (node) {
                  node.textContent = String(msg);
                  node.hidden = false;
                }
              }
            }
            statusBox.dataset.kind = 'error';
            statusBox.textContent = (data && data.error) ? String(data.error) : 'Submission failed.';
            statusBox.hidden = false;
            if (res.status === 403) this.fetchToken();
          } else {
            if (data.redirect && typeof data.redirect === 'string' && data.redirect.startsWith('/') && !data.redirect.startsWith('//')) {
              window.location.assign(data.redirect);
              return;
            }
            statusBox.dataset.kind = 'ok';
            statusBox.textContent = String(data.message || 'Submitted successfully.');
            statusBox.hidden = false;
            form.reset();
            syncVisibility();
            this._token = '';
            if (spec.runtime && spec.runtime.require_token) this.fetchToken();
          }
        } catch (_) {
          statusBox.dataset.kind = 'error';
          statusBox.textContent = 'Network error while submitting form.';
          statusBox.hidden = false;
        } finally {
          submitBtn.disabled = false;
          submitBtn.textContent = origLabel;
        }
      });

      shell.appendChild(form);
      this.appendChild(shell);
    }
  }

  window.customElements.define('papihost-form', PapiHostFormElement);
})();
JS;
    }
}
