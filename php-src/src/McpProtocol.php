<?php
declare(strict_types=1);

namespace PapiHost;

/**
 * Shared MCP 2025-03-26 / v1.4.0 protocol helpers:
 * - Parameter alias normalization (snake_case <-> camelCase)
 * - Scoped token policy sanitization & enforcement
 * - Standardized structuredContent + isError envelope builders
 * - Tool annotations & outputSchema inference
 * - /.well-known/mcp.json discovery manifest builder
 */
final class McpProtocol
{
    public const SERVER_VERSION = '1.4.0';
    public const PROTOCOL_VERSION = '2025-03-26';

    /** @var array<string, string> */
    private const GLOBAL_CAMEL_MAP = [
        'memberId' => 'member_id',
        'dbName' => 'db_name',
        'autoCreate' => 'auto_create',
        'dryRun' => 'dry_run',
        'readOnly' => 'read_only',
        'maxRows' => 'max_rows',
        'ifMatch' => 'if_match',
        'ttlSeconds' => 'ttl_seconds',
        'ttlMode' => 'ttl_mode',
        'vfsPath' => 'vfs_path',
        'fromPath' => 'from_path',
        'toPath' => 'to_path',
        'contentBase64' => 'content_base64',
        'idempotencyKey' => 'idempotency_key',
        'replyTo' => 'reply_to',
        'vfsAttachments' => 'vfs_attachments',
        'fromName' => 'from_name',
        'fromEmail' => 'from_email',
        'cronExpr' => 'cron_expr',
        'intervalSeconds' => 'interval_seconds',
        'signingSecret' => 'signing_secret',
        'maxRetries' => 'max_retries',
        'scheduleId' => 'schedule_id',
        'expiresInSeconds' => 'expires_in_seconds',
        'allowEmail' => 'allow_email',
        'clearOpcache' => 'clear_opcache',
        'stripRoot' => 'strip_root',
        'preservePaths' => 'preserve_paths',
        'maintenanceMode' => 'maintenance_mode',
        'zipBase64' => 'zip_base64',
        'uploadId' => 'upload_id',
        'chunkIndex' => 'chunk_index',
        'totalChunks' => 'total_chunks',
        'chunkBase64' => 'chunk_base64',
        'expectedSha256' => 'expected_sha256',
        'maxResults' => 'max_results',
        'isRegex' => 'is_regex',
        'caseSensitive' => 'case_sensitive',
        'includeContent' => 'include_content',
    ];

    /**
     * Normalizes camelCase & convenience parameter aliases into canonical snake_case keys.
     *
     * @param array<string, mixed> $args
     * @return array<string, mixed>
     */
    public static function normalizeArguments(string $toolName, array $args): array
    {
        $out = $args;

        foreach (self::GLOBAL_CAMEL_MAP as $camel => $snake) {
            if (!array_key_exists($snake, $out) && array_key_exists($camel, $out)) {
                $out[$snake] = $out[$camel];
            }
        }

        // Preserve MariaDB `database` parameter while allowing `database` -> `db_name` for SQLite workspace tools
        $isSqliteWorkspaceTool = str_starts_with($toolName, 'papihost_workspace_db_');
        if ($isSqliteWorkspaceTool && !array_key_exists('db_name', $out) && array_key_exists('database', $out)) {
            $out['db_name'] = $out['database'];
        }
        if ($isSqliteWorkspaceTool && !array_key_exists('db_name', $out) && array_key_exists('db', $out)) {
            $out['db_name'] = $out['db'];
        }

        // Support `cron` shorthand for schedules
        if (str_starts_with($toolName, 'papihost_workspace_schedule_') && !array_key_exists('cron_expr', $out) && array_key_exists('cron', $out)) {
            $out['cron_expr'] = $out['cron'];
        }

        // Support `from` / `to` aliases for VFS move
        if ($toolName === 'papihost_workspace_vfs_move') {
            if (!array_key_exists('from_path', $out) && array_key_exists('from', $out)) {
                $out['from_path'] = $out['from'];
            }
            if (!array_key_exists('to_path', $out) && array_key_exists('to', $out)) {
                $out['to_path'] = $out['to'];
            }
        }

        // Support `ttl` shorthand on KV / VFS
        if (
            (str_starts_with($toolName, 'papihost_workspace_kv_') || str_starts_with($toolName, 'papihost_workspace_vfs_'))
            && !array_key_exists('ttl_seconds', $out)
            && array_key_exists('ttl', $out)
        ) {
            $out['ttl_seconds'] = $out['ttl'];
        }

        return $out;
    }

    /**
     * Sanitizes a token policy object to safe bounded primitives.
     *
     * @param mixed $raw
     * @return array<string, mixed>|null
     */
    public static function sanitizePolicy(mixed $raw): ?array
    {
        if (!is_array($raw)) {
            return null;
        }

        $policy = [];

        if (isset($raw['tenant']) && is_string($raw['tenant'])) {
            $tenant = strtolower(trim($raw['tenant']));
            if ($tenant !== '' && preg_match('/^[a-z0-9._-]{1,64}$/', $tenant) === 1) {
                $policy['tenant'] = $tenant;
            }
        }

        $prefixFields = [
            'allowed_db_prefixes',
            'allowed_vfs_prefixes',
            'allowed_kv_prefixes',
            'allowed_schedule_prefixes',
        ];

        foreach ($prefixFields as $field) {
            if (!isset($raw[$field]) || !is_array($raw[$field])) {
                continue;
            }
            $clean = [];
            foreach ($raw[$field] as $item) {
                if (!is_string($item)) {
                    continue;
                }
                $val = trim($item);
                if ($val === '' || str_contains($val, '..') || str_contains($val, "\0")) {
                    continue;
                }
                if (strlen($val) > 120) {
                    $val = substr($val, 0, 120);
                }
                $clean[] = $val;
                if (count($clean) >= 32) {
                    break;
                }
            }
            if (count($clean) > 0) {
                $policy[$field] = array_values(array_unique($clean));
            }
        }

        if (isset($raw['capabilities']) && is_array($raw['capabilities'])) {
            $allowedCaps = ['sqlite', 'mariadb', 'vfs', 'email', 'kv', 'schedules', 'files', 'deploy', 'domains', 'plugins', 'admin'];
            $caps = [];
            foreach ($raw['capabilities'] as $cap) {
                if (is_string($cap)) {
                    $c = strtolower(trim($cap));
                    if (in_array($c, $allowedCaps, true)) {
                        $caps[] = $c;
                    }
                }
            }
            if (count($caps) > 0) {
                $policy['capabilities'] = array_values(array_unique($caps));
            }
        }

        if (array_key_exists('read_only', $raw)) {
            $policy['read_only'] = (bool) $raw['read_only'];
        }
        if (array_key_exists('email_sandbox', $raw)) {
            $policy['email_sandbox'] = (bool) $raw['email_sandbox'];
        }
        if (isset($raw['email_daily_cap']) && is_numeric($raw['email_daily_cap'])) {
            $cap = (int) $raw['email_daily_cap'];
            if ($cap >= 0 && $cap <= 100000) {
                $policy['email_daily_cap'] = $cap;
            }
        }

        return count($policy) > 0 ? $policy : null;
    }

    /**
     * Checks whether a value matches at least one allowed prefix (supports optional trailing `*`).
     *
     * @param string[] $prefixes
     */
    public static function matchesPrefix(string $value, array $prefixes): bool
    {
        if (count($prefixes) === 0) {
            return true;
        }
        $normalized = ltrim(str_replace('\\', '/', trim($value)), '/');
        foreach ($prefixes as $prefix) {
            $p = ltrim(str_replace('\\', '/', trim($prefix)), '/');
            if ($p === '*' || $p === '') {
                return true;
            }
            if (str_ends_with($p, '*')) {
                $stem = substr($p, 0, -1);
                if ($stem === '' || str_starts_with($normalized, $stem)) {
                    return true;
                }
            } elseif (str_starts_with($normalized, $p)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Infers the capability pillar for a tool name.
     */
    public static function inferToolCapability(string $toolName): ?string
    {
        if (str_starts_with($toolName, 'papihost_workspace_db_')) {
            return 'sqlite';
        }
        if (str_contains($toolName, 'mariadb')) {
            return 'mariadb';
        }
        if (str_starts_with($toolName, 'papihost_workspace_vfs_')) {
            return 'vfs';
        }
        if (str_contains($toolName, 'email')) {
            return 'email';
        }
        if (str_starts_with($toolName, 'papihost_workspace_kv_')) {
            return 'kv';
        }
        if (str_starts_with($toolName, 'papihost_workspace_schedule_') || str_starts_with($toolName, 'papihost_workspace_webhook_') || $toolName === 'papihost_schedules_tick') {
            return 'schedules';
        }
        if (str_starts_with($toolName, 'papihost_domain_') || str_starts_with($toolName, 'papihost_form_')) {
            return 'domains';
        }
        if (str_starts_with($toolName, 'papihost_plugin_')) {
            return 'plugins';
        }
        if (in_array($toolName, ['papihost_list_files', 'papihost_read_file', 'papihost_write_file', 'papihost_delete_file', 'papihost_mkdir', 'papihost_search_files'], true)) {
            return 'files';
        }
        if (str_contains($toolName, 'deploy') || str_contains($toolName, 'rollback') || str_contains($toolName, 'upgrade_project') || str_contains($toolName, 'stage_zip')) {
            return 'deploy';
        }
        return null;
    }

    /**
     * Enforces scoped token policy before tool execution.
     *
     * @param array<string, mixed>|null $policy
     * @param array<string, mixed> $args
     */
    public static function enforceTokenPolicy(
        ?array $policy,
        string $toolName,
        array $args,
        bool $isMutating
    ): void {
        if ($policy === null || count($policy) === 0) {
            return;
        }

        // Introspection tools are always allowed
        if (in_array($toolName, ['papihost_whoami', 'papihost_server_status', 'papihost_workspace_summary'], true)) {
            return;
        }

        // 1. Read-only policy guardrail
        $dryRun = (bool) ($args['dry_run'] ?? false);
        if (!empty($policy['read_only']) && $isMutating && !$dryRun) {
            throw new McpException(
                McpException::FORBIDDEN,
                "Token policy is read-only and cannot invoke mutating tool '{$toolName}'.",
                ['tool' => $toolName, 'policy_rule' => 'read_only'],
                403
            );
        }

        // 2. Capability allowlist
        if (isset($policy['capabilities']) && is_array($policy['capabilities']) && count($policy['capabilities']) > 0) {
            $cap = self::inferToolCapability($toolName);
            if ($cap !== null && !in_array($cap, $policy['capabilities'], true)) {
                throw new McpException(
                    McpException::FORBIDDEN,
                    "Token policy does not grant '{$cap}' capability for tool '{$toolName}'.",
                    ['tool' => $toolName, 'required_capability' => $cap],
                    403
                );
            }
        }

        // 3. SQLite DB prefix fence
        if (str_starts_with($toolName, 'papihost_workspace_db_') && isset($policy['allowed_db_prefixes']) && is_array($policy['allowed_db_prefixes'])) {
            $dbName = (string) ($args['db_name'] ?? '');
            if ($dbName !== '' && !self::matchesPrefix($dbName, $policy['allowed_db_prefixes'])) {
                throw new McpException(
                    McpException::FORBIDDEN,
                    "Database '{$dbName}' is outside this token's allowed_db_prefixes policy.",
                    ['db_name' => $dbName, 'allowed_db_prefixes' => $policy['allowed_db_prefixes']],
                    403
                );
            }
        }

        // 4. VFS path prefix fence
        if (
            (str_starts_with($toolName, 'papihost_workspace_vfs_') || $toolName === 'papihost_workspace_db_backup_to_vfs')
            && isset($policy['allowed_vfs_prefixes'])
            && is_array($policy['allowed_vfs_prefixes'])
        ) {
            $pathsToCheck = [];
            foreach (['path', 'vfs_path', 'from_path', 'to_path', 'prefix'] as $key) {
                if (isset($args[$key]) && is_string($args[$key]) && trim($args[$key]) !== '') {
                    $pathsToCheck[] = trim($args[$key]);
                }
            }
            foreach ($pathsToCheck as $p) {
                if (!self::matchesPrefix($p, $policy['allowed_vfs_prefixes'])) {
                    throw new McpException(
                        McpException::FORBIDDEN,
                        "VFS path '{$p}' is outside this token's allowed_vfs_prefixes policy.",
                        ['path' => $p, 'allowed_vfs_prefixes' => $policy['allowed_vfs_prefixes']],
                        403
                    );
                }
            }
        }

        // 5. KV prefix fence
        if (str_starts_with($toolName, 'papihost_workspace_kv_') && isset($policy['allowed_kv_prefixes']) && is_array($policy['allowed_kv_prefixes'])) {
            $k = (string) ($args['key'] ?? ($args['prefix'] ?? ''));
            if ($k !== '' && !self::matchesPrefix($k, $policy['allowed_kv_prefixes'])) {
                throw new McpException(
                    McpException::FORBIDDEN,
                    "KV key '{$k}' is outside this token's allowed_kv_prefixes policy.",
                    ['key' => $k, 'allowed_kv_prefixes' => $policy['allowed_kv_prefixes']],
                    403
                );
            }
        }

        // 6. Schedule prefix fence
        if (str_starts_with($toolName, 'papihost_workspace_schedule_') && isset($policy['allowed_schedule_prefixes']) && is_array($policy['allowed_schedule_prefixes'])) {
            $name = (string) ($args['name'] ?? '');
            if ($name !== '' && !self::matchesPrefix($name, $policy['allowed_schedule_prefixes'])) {
                throw new McpException(
                    McpException::FORBIDDEN,
                    "Schedule name '{$name}' is outside this token's allowed_schedule_prefixes policy.",
                    ['name' => $name, 'allowed_schedule_prefixes' => $policy['allowed_schedule_prefixes']],
                    403
                );
            }
        }
    }

    /**
     * Classifies arbitrary exceptions into standardized MCP v1.4 typed error codes.
     *
     * @return array{code: string, message: string, details: array<string, mixed>}
     */
    public static function classifyException(\Throwable $e): array
    {
        if ($e instanceof McpException) {
            return [
                'code' => $e->errorCode(),
                'message' => $e->getMessage(),
                'details' => $e->details(),
            ];
        }

        $msg = $e->getMessage();
        $lower = strtolower($msg);

        if (str_contains($lower, 'not found') && (str_contains($lower, 'database') || str_contains($lower, 'db'))) {
            $code = McpException::DB_NOT_FOUND;
        } elseif (str_contains($lower, 'not found') || str_contains($lower, 'does not exist')) {
            $code = McpException::FILE_NOT_FOUND;
        } elseif (str_contains($lower, 'conflict') || str_contains($lower, 'already exists') || str_contains($lower, 'etag') || str_contains($lower, 'if_match')) {
            $code = McpException::CONFLICT;
        } elseif (str_contains($lower, 'quota') || str_contains($lower, 'exceeds') || str_contains($lower, 'limit reached')) {
            $code = McpException::QUOTA_EXCEEDED;
        } elseif (str_contains($lower, 'rate limit') || str_contains($lower, 'too many')) {
            $code = McpException::RATE_LIMITED;
        } elseif (str_contains($lower, 'unauthorized') || str_contains($lower, 'bearer')) {
            $code = McpException::UNAUTHORIZED;
        } elseif (str_contains($lower, 'forbidden') || str_contains($lower, 'not permitted') || str_contains($lower, 'read-only') || str_contains($lower, 'blocked') || str_contains($lower, 'requires')) {
            $code = McpException::FORBIDDEN;
        } elseif (str_contains($lower, 'timeout') || str_contains($lower, 'timed out')) {
            $code = McpException::TIMEOUT;
        } elseif (
            str_contains($lower, 'invalid') ||
            str_contains($lower, 'required') ||
            str_contains($lower, 'must be') ||
            str_contains($lower, 'empty') ||
            str_contains($lower, 'missing')
        ) {
            $code = McpException::VALIDATION_ERROR;
        } else {
            $code = McpException::INTERNAL_ERROR;
        }

        return [
            'code' => $code,
            'message' => $msg,
            'details' => [],
        ];
    }

    /**
     * Builds an MCP 2025-03-26 compliant tool success result with structuredContent + text fallback.
     *
     * @param array<string, mixed> $payload
     * @return array<string, mixed>
     */
    public static function toolSuccess(array $payload): array
    {
        $structured = array_merge(['ok' => true], $payload);
        return [
            'content' => [
                [
                    'type' => 'text',
                    'text' => json_encode($structured, JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT) ?: '{}',
                ],
            ],
            'structuredContent' => $structured,
            'isError' => false,
        ];
    }

    /**
     * Builds an MCP 2025-03-26 compliant tool error result with isError: true and typed error code.
     *
     * @param array<string, mixed> $details
     * @return array<string, mixed>
     */
    public static function toolError(string $code, string $message, array $details = []): array
    {
        $structured = [
            'ok' => false,
            'code' => $code,
            'message' => $message,
        ];
        if (count($details) > 0) {
            $structured['details'] = $details;
        }

        return [
            'content' => [
                [
                    'type' => 'text',
                    'text' => json_encode($structured, JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT) ?: '{}',
                ],
            ],
            'structuredContent' => $structured,
            'isError' => true,
        ];
    }

    /**
     * Infers MCP 2025-03-26 ToolAnnotations from a tool name & mutating classification.
     *
     * @return array<string, bool>
     */
    public static function inferToolAnnotations(string $name, bool $isMutating): array
    {
        $destructive = $isMutating && (
            str_contains($name, 'delete') ||
            str_contains($name, 'drop') ||
            str_contains($name, 'revoke') ||
            str_contains($name, 'purge') ||
            str_contains($name, 'uninstall') ||
            str_contains($name, 'rollback')
        );

        $idempotent = !$isMutating || (
            str_contains($name, '_set') ||
            str_contains($name, '_write') ||
            str_contains($name, '_put') ||
            str_contains($name, '_toggle') ||
            str_contains($name, '_delete')
        );

        $openWorld = (
            str_contains($name, 'email') ||
            str_contains($name, 'webhook') ||
            str_contains($name, 'schedule') ||
            str_contains($name, 'from_url') ||
            str_contains($name, 'proxy')
        );

        return [
            'readOnlyHint' => !$isMutating,
            'destructiveHint' => $destructive,
            'idempotentHint' => $idempotent,
            'openWorldHint' => $openWorld,
        ];
    }

    /**
     * Returns a lightweight JSON Schema describing structuredContent for MCP 2025-03-26 tools.
     *
     * @return array<string, mixed>
     */
    public static function inferOutputSchema(string $name): array
    {
        return [
            'type' => 'object',
            'properties' => [
                'ok' => ['type' => 'boolean'],
                'code' => ['type' => 'string'],
                'message' => ['type' => 'string'],
                'dry_run' => ['type' => 'boolean'],
            ],
            'required' => ['ok'],
            'additionalProperties' => true,
        ];
    }

    /**
     * Builds the unauthenticated /.well-known/mcp.json discovery manifest.
     *
     * @return array<string, mixed>
     */
    public static function buildWellKnownManifest(string $baseUrl): array
    {
        $trimmed = rtrim($baseUrl, '/');
        return [
            'name' => 'papihost-php',
            'server' => [
                'name' => 'papihost-php',
                'version' => self::SERVER_VERSION,
            ],
            'protocol_version' => self::PROTOCOL_VERSION,
            'endpoint' => $trimmed . '/mcp',
            'fallback_endpoint' => $trimmed . '/index.php?__route=mcp',
            'transport' => [
                'type' => 'streamable-http',
                'json' => true,
                'sse_post_framing' => true,
                'get_sse_stream' => false,
            ],
            'auth' => [
                'type' => 'bearer',
                'header' => 'Authorization',
                'scheme' => 'Bearer',
                'tiers' => ['root_admin', 'admin', 'member'],
                'scoped_policies' => true,
            ],
            'capabilities' => [
                'tools' => true,
                'resources' => true,
                'resource_templates' => true,
                'prompts' => true,
                'structured_content' => true,
                'output_schema' => true,
                'annotations' => true,
                'dry_run' => true,
                'sqlite_batch' => true,
                'mariadb_batch' => true,
                'vfs_sidecar_etag_ttl' => true,
                'email_idempotency_sandbox' => true,
                'kv_store' => true,
                'scheduled_webhooks' => true,
            ],
            'error_codes' => [
                McpException::DB_NOT_FOUND,
                McpException::FILE_NOT_FOUND,
                McpException::CONFLICT,
                McpException::VALIDATION_ERROR,
                McpException::QUOTA_EXCEEDED,
                McpException::RATE_LIMITED,
                McpException::UNAUTHORIZED,
                McpException::FORBIDDEN,
                McpException::TIMEOUT,
                McpException::INTERNAL_ERROR,
            ],
        ];
    }
}
