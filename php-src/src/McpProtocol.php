<?php
declare(strict_types=1);

namespace PapiHost;

/**
 * Shared MCP v1.4 protocol helpers: policy sanitization & enforcement,
 * argument alias normalization, exception classification, structured tool
 * envelopes, tool annotations/output schemas, and /.well-known/mcp.json builder.
 */
final class McpProtocol
{
    public const PROTOCOL_VERSION = '2025-03-26';
    public const SERVER_NAME = 'papihost-php-mcp';
    public const SERVER_VERSION = '1.8.1';
    public const LATEST_BREAKING_CHANGE_VERSION = '1.6.1';

    private function __construct()
    {
    }

    /** @var string[] */
    private const ALLOWED_CAPABILITIES = [
        'sqlite',
        'mariadb',
        'vfs',
        'kv',
        'schedules',
        'email',
        'files',
        'deploy',
        'domains',
        'forms',
        'plugins',
        'members',
        'backups',
        'cron',
        'tokens',
        'hosts',
        'hub',
        'github_read',
    ];

    /** @var string[] */
    private const META_TOOLS = [
        'papihost_whoami',
        'papihost_server_status',
    ];

    /** @var array<string, string> */
    private const ARG_ALIASES = [
        'hostId' => 'host_id',
        'memberId' => 'member_id',
        'db' => 'db_name',
        'dbName' => 'db_name',
        'dryRun' => 'dry_run',
        'autoCreate' => 'auto_create',
        'maxRows' => 'max_rows',
        'maxDepth' => 'max_depth',
        'maxMatches' => 'max_matches',
        'ttlSeconds' => 'ttl_seconds',
        'ttlMode' => 'ttl_mode',
        'fromPath' => 'from_path',
        'toPath' => 'to_path',
        'scheduleId' => 'schedule_id',
        'signingSecret' => 'signing_secret',
        'intervalSeconds' => 'interval_seconds',
        'maxRetries' => 'max_retries',
        'allowEmail' => 'allow_email',
        'expiresAt' => 'expires_at',
        'expiresInHours' => 'expires_in_hours',
        'expiresInDays' => 'expires_in_days',
        'idempotencyKey' => 'idempotency_key',
        'vfsAttachments' => 'vfs_attachments',
        'messageId' => 'message_id',
        'replyTo' => 'reply_to',
        'fromName' => 'from_name',
        'includeRevoked' => 'include_revoked',
        'includeHtml' => 'include_html',
        'tokenId' => 'token_id',
        'ifMatch' => 'if_match',
        'quotaMb' => 'quota_mb',
        'roleExpiresAt' => 'role_expires_at',
        'contentMarkdown' => 'content_markdown',
        'examplesMarkdown' => 'examples_markdown',
        'antiPatternsMarkdown' => 'anti_patterns_markdown',
        'expectedVersion' => 'expected_version',
        'trustLevel' => 'trust_level',
        'includeCommunity' => 'include_community',
        'problemStatement' => 'problem_statement',
        'proposedSolution' => 'proposed_solution',
        'targetArea' => 'target_area',
        'useCaseProject' => 'use_case_project',
        'useCaseNote' => 'use_case_note',
        'projectName' => 'project_name',
        'bodyMarkdown' => 'body_markdown',
        'featureId' => 'feature_id',
        'adminResponse' => 'admin_response',
        'shippedInVersion' => 'shipped_in_version',
        'mariadbAlias' => 'mariadb_alias',
        'tablePrefix' => 'table_prefix',
        'migrateFromSqlite' => 'migrate_from_sqlite',
        'updatedSince' => 'updated_since',
        'sortBy' => 'sort_by',
        'includeRevisions' => 'include_revisions',
        'eventType' => 'event_type',
        'expectedSha256' => 'expected_sha256',
        'maxBytes' => 'max_bytes',
        'expiresInSeconds' => 'expires_in_seconds',
        'onboardingOnly' => 'onboarding_only',
        'includeExamples' => 'include_examples',
        'includeAntiPatterns' => 'include_anti_patterns',
        'includeTip' => 'include_tip',
        'allowAgentUpgrade' => 'allow_agent_upgrade',
        'expectedPlanHash' => 'expected_plan_hash',
        'autoRollback' => 'auto_rollback',
        'clearOpcache' => 'clear_opcache',
        'healthCheckUrl' => 'health_check_url',
        'healthCheckStatus' => 'health_check_status',
        'moderationNotes' => 'moderation_notes',
        'supersedesSlug' => 'supersedes_slug',
        'resetDeadLetter' => 'reset_dead_letter',
        'runImmediately' => 'run_immediately',
        'sinceCursor' => 'since_cursor',
        'includeDeleted' => 'include_deleted',
        'sourcePath' => 'source_path',
        'destPath' => 'dest_path',
        'pathOrPrefix' => 'path_or_prefix',
        'targetMemberId' => 'target_member_id',
        'ownerMemberId' => 'owner_member_id',
        'maxDownloads' => 'max_downloads',
        'shareId' => 'share_id',
        'repoUrl' => 'repo_url',
        'runtimeVersions' => 'runtime_versions',
        'exposedContracts' => 'exposed_contracts',
        'currentPhase' => 'current_phase',
        'fromProject' => 'from_project',
        'toProjects' => 'to_projects',
        'linkedFeatureId' => 'linked_feature_id',
        'linkedStandardSlugs' => 'linked_standard_slugs',
        'contractJson' => 'contract_json',
        'contractPatchJson' => 'contract_patch_json',
        'summaryMarkdown' => 'summary_markdown',
        'messageMarkdown' => 'message_markdown',
        'acceptanceCriteria' => 'acceptance_criteria',
        'handoffId' => 'handoff_id',
        'forProject' => 'for_project',
        'unreadOnly' => 'unread_only',
        'upToCursor' => 'up_to_cursor',
        'sinceHash' => 'since_hash',
        'sinceVersion' => 'since_version',
        'manifestPath' => 'manifest_path',
        'pathPrefix' => 'path_prefix',
        'maxEntries' => 'max_entries',
        'startLine' => 'start_line',
        'maxLines' => 'max_lines',
        'verifyManifestSha256' => 'verify_manifest_sha256',
        'docType' => 'doc_type',
        'logicalPath' => 'logical_path',
        'vfsPath' => 'vfs_path',
        'docId' => 'doc_id',
        'includeContent' => 'include_content',
        'runId' => 'run_id',
        'allowedProjects' => 'allowed_projects',
    ];

    /**
     * @return array<string, mixed>|null
     */
    public static function sanitizePolicy(mixed $raw): ?array
    {
        if (!is_array($raw)) {
            return null;
        }

        $policy = [];

        if (isset($raw['capabilities']) && is_array($raw['capabilities'])) {
            $caps = [];
            foreach ($raw['capabilities'] as $cap) {
                if (!is_string($cap)) {
                    continue;
                }
                $c = strtolower(trim($cap));
                if ($c !== '' && in_array($c, self::ALLOWED_CAPABILITIES, true) && !in_array($c, $caps, true)) {
                    $caps[] = $c;
                }
                if (count($caps) >= 32) {
                    break;
                }
            }
            if (count($caps) > 0) {
                $policy['capabilities'] = $caps;
            }
        }

        if (isset($raw['allowed_dbs']) && is_array($raw['allowed_dbs'])) {
            $dbs = self::sanitizeStringList($raw['allowed_dbs'], 64, 48, true);
            if (count($dbs) > 0) {
                $policy['allowed_dbs'] = $dbs;
            }
        }

        if (isset($raw['allowed_vfs_prefixes']) && is_array($raw['allowed_vfs_prefixes'])) {
            $prefixes = [];
            foreach ($raw['allowed_vfs_prefixes'] as $item) {
                if (!is_string($item)) {
                    continue;
                }
                $norm = ltrim(str_replace('\\', '/', trim($item)), '/');
                if ($norm !== '' && strlen($norm) <= 160 && !in_array($norm, $prefixes, true)) {
                    $prefixes[] = $norm;
                }
                if (count($prefixes) >= 64) {
                    break;
                }
            }
            if (count($prefixes) > 0) {
                $policy['allowed_vfs_prefixes'] = $prefixes;
            }
        }

        if (isset($raw['allowed_kv_prefixes']) && is_array($raw['allowed_kv_prefixes'])) {
            $kvPrefixes = self::sanitizeStringList($raw['allowed_kv_prefixes'], 64, 120, false);
            if (count($kvPrefixes) > 0) {
                $policy['allowed_kv_prefixes'] = $kvPrefixes;
            }
        }

        if (isset($raw['allowed_projects']) && is_array($raw['allowed_projects'])) {
            $allowedProjects = array_values(array_filter(
                self::sanitizeStringList($raw['allowed_projects'], 32, 64, true),
                static fn(string $p): bool => preg_match('/^[a-z0-9._-]{1,64}$/', $p) === 1
            ));
            if (count($allowedProjects) > 0) {
                $policy['allowed_projects'] = $allowedProjects;
            }
        }

        if (($raw['read_only'] ?? false) === true) {
            $policy['read_only'] = true;
        }

        if (($raw['allow_agent_upgrade'] ?? false) === true) {
            $policy['allow_agent_upgrade'] = true;
        }

        if (isset($raw['email_daily_cap']) && is_numeric($raw['email_daily_cap'])) {
            $cap = (int) floor((float) $raw['email_daily_cap']);
            if ($cap >= 0 && $cap <= 10000) {
                $policy['email_daily_cap'] = $cap;
            }
        }

        if (isset($raw['expires_at']) && is_string($raw['expires_at']) && trim($raw['expires_at']) !== '') {
            $ts = strtotime(trim($raw['expires_at']));
            if ($ts !== false) {
                $policy['expires_at'] = gmdate('c', $ts);
            }
        }

        return count($policy) > 0 ? $policy : null;
    }

    /**
     * @param array<string, mixed>|null $policy
     * @param array<string, mixed> $args
     * @throws McpException
     */
    public static function enforceTokenPolicy(?array $policy, string $toolName, array $args, bool $isMutating): void
    {
        if ($policy === null || count($policy) === 0) {
            return;
        }

        if (isset($policy['expires_at']) && is_string($policy['expires_at'])) {
            $expTs = strtotime($policy['expires_at']);
            if ($expTs !== false && time() > $expTs) {
                throw new McpException(McpException::UNAUTHORIZED, 'MCP token policy expiration timestamp has passed.', [], 401);
            }
        }

        if (in_array($toolName, self::META_TOOLS, true)) {
            return;
        }

        $isDryRun = (bool) ($args['dry_run'] ?? false);
        if (($policy['read_only'] ?? false) === true && $isMutating && !$isDryRun) {
            throw new McpException(
                McpException::FORBIDDEN,
                sprintf('Access denied by read_only token policy: tool "%s" performs a write operation.', $toolName),
                ['tool' => $toolName],
                403
            );
        }

        if (isset($policy['capabilities']) && is_array($policy['capabilities']) && count($policy['capabilities']) > 0) {
            $cap = self::inferToolCapability($toolName);
            if ($cap !== null && !in_array($cap, $policy['capabilities'], true)) {
                throw new McpException(
                    McpException::FORBIDDEN,
                    sprintf('Access denied by token policy: capability "%s" is not enabled for this token.', $cap),
                    ['capability' => $cap, 'tool' => $toolName],
                    403
                );
            }
        }

        if (isset($policy['allowed_dbs']) && is_array($policy['allowed_dbs']) && count($policy['allowed_dbs']) > 0) {
            $dbCandidate = '';
            if (isset($args['db_name']) && is_string($args['db_name']) && trim($args['db_name']) !== '') {
                $dbCandidate = strtolower(trim($args['db_name']));
            } elseif (isset($args['alias']) && is_string($args['alias']) && trim($args['alias']) !== '') {
                $dbCandidate = strtolower(trim($args['alias']));
            }
            if ($dbCandidate !== '' && !in_array($dbCandidate, $policy['allowed_dbs'], true)) {
                throw new McpException(
                    McpException::FORBIDDEN,
                    sprintf('Access denied by token policy: database "%s" is not in allowed_dbs.', $dbCandidate),
                    ['db' => $dbCandidate],
                    403
                );
            }
        }

        if (
            isset($policy['allowed_vfs_prefixes']) &&
            is_array($policy['allowed_vfs_prefixes']) &&
            count($policy['allowed_vfs_prefixes']) > 0 &&
            (str_contains($toolName, '_vfs_') || str_contains($toolName, '_share_'))
        ) {
            $vfsCandidates = [];
            foreach (['path', 'from_path', 'to_path', 'source_path', 'dest_path', 'path_or_prefix', 'prefix'] as $key) {
                if (isset($args[$key]) && is_string($args[$key]) && trim($args[$key]) !== '') {
                    $vfsCandidates[] = ltrim(str_replace('\\', '/', trim($args[$key])), '/');
                }
            }

            if (isset($args['paths']) && is_array($args['paths'])) {
                foreach (array_values($args['paths']) as $idx => $pathEntry) {
                    if (!is_string($pathEntry) || trim($pathEntry) === '') {
                        throw new McpException(
                            McpException::FORBIDDEN,
                            sprintf('Access denied by token policy: batch VFS path #%d is invalid.', $idx),
                            ['index' => $idx],
                            403
                        );
                    }
                    $vfsCandidates[] = ltrim(str_replace('\\', '/', trim($pathEntry)), '/');
                }
            }

            $batchEntries = null;
            if (isset($args['files']) && is_array($args['files'])) {
                $batchEntries = $args['files'];
            } elseif (isset($args['items']) && is_array($args['items'])) {
                $batchEntries = $args['items'];
            } elseif (isset($args['entries']) && is_array($args['entries'])) {
                $batchEntries = $args['entries'];
            }
            if ($batchEntries !== null) {
                foreach (array_values($batchEntries) as $idx => $entry) {
                    if (is_string($entry) && trim($entry) !== '') {
                        $vfsCandidates[] = ltrim(str_replace('\\', '/', trim($entry)), '/');
                        continue;
                    }
                    if (!is_array($entry) || !isset($entry['path']) || !is_string($entry['path']) || trim($entry['path']) === '') {
                        throw new McpException(
                            McpException::FORBIDDEN,
                            sprintf('Access denied by token policy: batch VFS entry #%d is missing a valid path.', $idx),
                            ['index' => $idx],
                            403
                        );
                    }
                    $vfsCandidates[] = ltrim(str_replace('\\', '/', trim($entry['path'])), '/');
                }
            }

            foreach ($vfsCandidates as $candidate) {
                if (preg_match('#(^|/)\.\.(/|$)#', $candidate) === 1) {
                    throw new McpException(
                        McpException::FORBIDDEN,
                        sprintf('Access denied by token policy: VFS path "%s" contains disallowed traversal segments.', $candidate),
                        ['path' => $candidate],
                        403
                    );
                }
                $allowed = false;
                foreach ($policy['allowed_vfs_prefixes'] as $prefix) {
                    if (is_string($prefix) && str_starts_with($candidate, $prefix)) {
                        $allowed = true;
                        break;
                    }
                }
                if (!$allowed) {
                    throw new McpException(
                        McpException::FORBIDDEN,
                        sprintf('Access denied by token policy: VFS path "%s" is outside allowed_vfs_prefixes.', $candidate),
                        ['path' => $candidate],
                        403
                    );
                }
            }
        }

        if (
            isset($policy['allowed_kv_prefixes']) &&
            is_array($policy['allowed_kv_prefixes']) &&
            count($policy['allowed_kv_prefixes']) > 0 &&
            str_contains($toolName, '_kv_')
        ) {
            $kvKey = '';
            if (isset($args['key']) && is_string($args['key']) && trim($args['key']) !== '') {
                $kvKey = trim($args['key']);
            } elseif (isset($args['prefix']) && is_string($args['prefix']) && trim($args['prefix']) !== '') {
                $kvKey = trim($args['prefix']);
            }
            if ($kvKey !== '') {
                $allowed = false;
                foreach ($policy['allowed_kv_prefixes'] as $prefix) {
                    if (is_string($prefix) && str_starts_with($kvKey, $prefix)) {
                        $allowed = true;
                        break;
                    }
                }
                if (!$allowed) {
                    throw new McpException(
                        McpException::FORBIDDEN,
                        sprintf('Access denied by token policy: KV key "%s" is outside allowed_kv_prefixes.', $kvKey),
                        ['key' => $kvKey],
                        403
                    );
                }
            }
        }
    }

    /**
     * @param array<string, mixed> $rawArgs
     * @return array<string, mixed>
     */
    public static function normalizeArguments(string $toolName, array $rawArgs): array
    {
        $normalized = $rawArgs;
        foreach (self::ARG_ALIASES as $alias => $canonical) {
            if (array_key_exists($alias, $rawArgs) && !array_key_exists($canonical, $normalized)) {
                $normalized[$canonical] = $rawArgs[$alias];
            }
        }
        if (array_key_exists('by', $rawArgs) && !array_key_exists('delta', $normalized)) {
            $normalized['delta'] = $rawArgs['by'];
        }
        if (array_key_exists('delta', $rawArgs) && !array_key_exists('by', $normalized)) {
            $normalized['by'] = $rawArgs['delta'];
        }
        if (array_key_exists('id', $rawArgs) && !array_key_exists('schedule_id', $normalized) && str_contains($toolName, 'schedule')) {
            $normalized['schedule_id'] = $rawArgs['id'];
        }
        if (array_key_exists('id', $rawArgs) && !array_key_exists('share_id', $normalized) && str_contains($toolName, '_share_')) {
            $normalized['share_id'] = $rawArgs['id'];
        }
        if (array_key_exists('id', $rawArgs) && !array_key_exists('handoff_id', $normalized) && str_contains($toolName, '_handoff_')) {
            $normalized['handoff_id'] = $rawArgs['id'];
        }
        if (array_key_exists('id', $rawArgs) && !array_key_exists('doc_id', $normalized) && str_contains($toolName, '_project_doc_')) {
            $normalized['doc_id'] = $rawArgs['id'];
        }
        if (array_key_exists('id', $rawArgs) && !array_key_exists('run_id', $normalized) && str_contains($toolName, '_ci_status_')) {
            $normalized['run_id'] = $rawArgs['id'];
        }
        if (
            in_array($toolName, ['papihost_workspace_vfs_presign_download_batch', 'papihost_workspace_vfs_presign_upload_batch'], true) &&
            isset($normalized['entries']) &&
            is_array($normalized['entries'])
        ) {
            $normalizedEntries = [];
            foreach ($normalized['entries'] as $entry) {
                if (is_array($entry)) {
                    if (array_key_exists('expiresInSeconds', $entry) && !array_key_exists('expires_in_seconds', $entry)) {
                        $entry['expires_in_seconds'] = $entry['expiresInSeconds'];
                    }
                    if (array_key_exists('ttlSeconds', $entry) && !array_key_exists('ttl_seconds', $entry)) {
                        $entry['ttl_seconds'] = $entry['ttlSeconds'];
                    }
                    if (array_key_exists('maxBytes', $entry) && !array_key_exists('max_bytes', $entry)) {
                        $entry['max_bytes'] = $entry['maxBytes'];
                    }
                    if (array_key_exists('expectedSha256', $entry) && !array_key_exists('expected_sha256', $entry)) {
                        $entry['expected_sha256'] = $entry['expectedSha256'];
                    }
                }
                $normalizedEntries[] = $entry;
            }
            $normalized['entries'] = $normalizedEntries;
        }
        if ($toolName === 'papihost_workspace_vfs_write_batch') {
            if (array_key_exists('items', $rawArgs) && !array_key_exists('files', $normalized)) {
                $normalized['files'] = $rawArgs['items'];
            }
            if (isset($normalized['files']) && is_array($normalized['files'])) {
                $normalizedFiles = [];
                foreach ($normalized['files'] as $entry) {
                    if (is_array($entry)) {
                        if (array_key_exists('ifMatch', $entry) && !array_key_exists('if_match', $entry)) {
                            $entry['if_match'] = $entry['ifMatch'];
                        }
                        if (array_key_exists('ttlSeconds', $entry) && !array_key_exists('ttl_seconds', $entry)) {
                            $entry['ttl_seconds'] = $entry['ttlSeconds'];
                        }
                    }
                    $normalizedFiles[] = $entry;
                }
                $normalized['files'] = $normalizedFiles;
            }
        }
        if ($toolName === 'papihost_kb_review_batch' && isset($normalized['items']) && is_array($normalized['items'])) {
            $normalizedItems = [];
            foreach ($normalized['items'] as $entry) {
                if (is_array($entry)) {
                    if (array_key_exists('trustLevel', $entry) && !array_key_exists('trust_level', $entry)) {
                        $entry['trust_level'] = $entry['trustLevel'];
                    }
                    if (array_key_exists('moderationNotes', $entry) && !array_key_exists('moderation_notes', $entry)) {
                        $entry['moderation_notes'] = $entry['moderationNotes'];
                    }
                    if (array_key_exists('supersedesSlug', $entry) && !array_key_exists('supersedes_slug', $entry)) {
                        $entry['supersedes_slug'] = $entry['supersedesSlug'];
                    }
                }
                $normalizedItems[] = $entry;
            }
            $normalized['items'] = $normalizedItems;
        }
        return $normalized;
    }

    /**
     * Tools whose argument sets are strictly validated even if a caller attempts
     * to pass plausible-looking alternative keys (e.g. `code` instead of `php_code`).
     *
     * @var string[]
     */
    private const STRICT_VALIDATOR_TOOLS = [
        'papihost_plugins_validate',
        'papihost_forms_validate',
    ];

    /**
     * Validates raw caller arguments against the compiled MCP tool inputSchema.
     * Enforces strict unknown-argument rejection on all tools declaring
     * `additionalProperties: false`, all security validator tools, and all mutating tools.
     * Recognized camelCase/shorthand aliases remain accepted ONLY when their canonical
     * target exists in the tool's declared `inputSchema.properties`.
     *
     * @param array<string, mixed> $rawArgs
     * @param array<string, mixed> $toolDef
     * @return array{unexpected_keys: string[], allowed_keys: string[], message: string}|null
     */
    public static function validateToolArguments(
        string $toolName,
        array $rawArgs,
        array $toolDef,
        bool $isMutating = false
    ): ?array {
        $schema = isset($toolDef['inputSchema']) && is_array($toolDef['inputSchema'])
            ? $toolDef['inputSchema']
            : [];
        $disallowAdditional = ($schema['additionalProperties'] ?? null) === false;
        $isStrictValidator = in_array($toolName, self::STRICT_VALIDATOR_TOOLS, true);

        if (!$disallowAdditional && !$isStrictValidator && !$isMutating) {
            return null;
        }

        $rawProps = $schema['properties'] ?? [];
        $allowedMap = [];
        if (is_array($rawProps)) {
            foreach (array_keys($rawProps) as $propKey) {
                $allowedMap[(string) $propKey] = true;
            }
        } elseif ($rawProps instanceof \stdClass) {
            foreach (array_keys(get_object_vars($rawProps)) as $propKey) {
                $allowedMap[(string) $propKey] = true;
            }
        }

        $unexpected = [];
        foreach (array_keys($rawArgs) as $key) {
            $k = (string) $key;
            if (isset($allowedMap[$k])) {
                continue;
            }

            $canonical = self::resolveCanonicalArgAlias($toolName, $k);
            if ($canonical !== null && isset($allowedMap[$canonical])) {
                continue;
            }

            $unexpected[] = $k;
        }

        if (count($unexpected) === 0) {
            return null;
        }

        sort($unexpected, SORT_STRING);
        $allowedKeys = array_keys($allowedMap);
        sort($allowedKeys, SORT_STRING);

        $hint = '';
        if ($toolName === 'papihost_plugins_validate' && in_array('code', $unexpected, true)) {
            $hint = ' Use "php_code" instead of "code" so static security scanning is never bypassed.';
        }

        $allowedSummary = count($allowedKeys) > 0 ? implode(', ', $allowedKeys) : '(none)';
        $message = sprintf(
            'Invalid arguments for tool "%s": unexpected argument(s): %s. Allowed arguments: %s.%s',
            $toolName,
            implode(', ', $unexpected),
            $allowedSummary,
            $hint
        );

        return [
            'unexpected_keys' => $unexpected,
            'allowed_keys' => $allowedKeys,
            'message' => $message,
        ];
    }

    /**
     * Resolves a recognized alias key to its canonical snake_case property name for a tool.
     */
    private static function resolveCanonicalArgAlias(string $toolName, string $key): ?string
    {
        if (isset(self::ARG_ALIASES[$key])) {
            return self::ARG_ALIASES[$key];
        }
        if ($key === 'by' && $toolName === 'papihost_workspace_kv_incr') {
            return 'delta';
        }
        if ($key === 'delta' && $toolName === 'papihost_workspace_kv_incr') {
            return 'by';
        }
        if ($key === 'id' && str_contains($toolName, 'schedule')) {
            return 'schedule_id';
        }
        if ($key === 'id' && str_contains($toolName, '_share_')) {
            return 'share_id';
        }
        if ($key === 'id' && str_contains($toolName, '_handoff_')) {
            return 'handoff_id';
        }
        if ($key === 'id' && str_contains($toolName, '_project_doc_')) {
            return 'doc_id';
        }
        if ($key === 'id' && str_contains($toolName, '_ci_status_')) {
            return 'run_id';
        }
        if ($key === 'items' && $toolName === 'papihost_workspace_vfs_write_batch') {
            return 'files';
        }
        if ($toolName === 'papihost_workspace_vfs_move') {
            if ($key === 'from') {
                return 'from_path';
            }
            if ($key === 'to') {
                return 'to_path';
            }
        }
        if ($toolName === 'papihost_workspace_vfs_presign_upload' && $key === 'sha256') {
            return 'expected_sha256';
        }
        if ($toolName === 'papihost_get_member' && $key === 'id') {
            return 'member_id';
        }
        return null;
    }

    /**
     * Computes a deterministic 64-character lowercase SHA-256 hex digest over
     * a canonicalized tools/list array (tools sorted by name, object keys sorted recursively).
     *
     * @param array<int, array<string, mixed>> $tools
     */
    public static function computeToolsSchemaHash(array $tools): string
    {
        $sortedTools = array_values($tools);
        usort($sortedTools, static function (mixed $a, mixed $b): int {
            $nameA = is_array($a) ? (string) ($a['name'] ?? '') : '';
            $nameB = is_array($b) ? (string) ($b['name'] ?? '') : '';
            return strcmp($nameA, $nameB);
        });

        $canonical = self::canonicalizeForHash($sortedTools);
        $json = json_encode($canonical, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        return hash('sha256', is_string($json) ? $json : '[]');
    }

    private static function canonicalizeForHash(mixed $value): mixed
    {
        if ($value instanceof \stdClass) {
            $vars = get_object_vars($value);
            if (count($vars) === 0) {
                return new \stdClass();
            }
            $value = $vars;
        }

        if (!is_array($value)) {
            return $value;
        }

        if (array_is_list($value)) {
            $out = [];
            foreach ($value as $item) {
                $out[] = self::canonicalizeForHash($item);
            }
            return $out;
        }

        ksort($value, SORT_STRING);
        $out = [];
        foreach ($value as $k => $v) {
            $out[(string) $k] = self::canonicalizeForHash($v);
        }
        return $out;
    }

    /**
     * @return array{code: string, message: string, details: array<string, mixed>}
     */
    public static function classifyException(\Throwable $e): array
    {
        if ($e instanceof McpException) {
            return [
                'code' => $e->getErrorCode(),
                'message' => $e->getMessage(),
                'details' => $e->getDetails(),
            ];
        }

        $msg = $e->getMessage();
        $lower = strtolower($msg);

        if ($e instanceof \InvalidArgumentException) {
            return ['code' => McpException::VALIDATION_ERROR, 'message' => $msg, 'details' => []];
        }
        if (str_contains($lower, 'unauthorized') || str_contains($lower, 'expired')) {
            return ['code' => McpException::UNAUTHORIZED, 'message' => $msg, 'details' => []];
        }
        if (str_contains($lower, 'forbidden') || str_contains($lower, 'access denied') || str_contains($lower, 'read-only')) {
            return ['code' => McpException::FORBIDDEN, 'message' => $msg, 'details' => []];
        }
        if (str_contains($lower, 'rate limit')) {
            return ['code' => McpException::RATE_LIMITED, 'message' => $msg, 'details' => []];
        }
        if (str_contains($lower, 'quota') || str_contains($lower, 'daily cap') || str_contains($lower, 'exceeds')) {
            return ['code' => McpException::QUOTA_EXCEEDED, 'message' => $msg, 'details' => []];
        }
        if (str_contains($lower, 'already exists') || str_contains($lower, 'conflict') || str_contains($lower, 'etag')) {
            return ['code' => McpException::CONFLICT, 'message' => $msg, 'details' => []];
        }
        if (str_contains($lower, 'not found') || str_contains($lower, 'does not exist')) {
            $code = str_contains($lower, 'database') ? McpException::DB_NOT_FOUND : McpException::FILE_NOT_FOUND;
            return ['code' => $code, 'message' => $msg, 'details' => []];
        }

        return ['code' => McpException::INTERNAL_ERROR, 'message' => $msg, 'details' => []];
    }

    /**
     * @param array<string, mixed> $data
     * @return array<string, mixed>
     */
    public static function toolSuccess(array $data): array
    {
        return [
            'content' => [
                [
                    'type' => 'text',
                    'text' => json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES) ?: '{}',
                ],
            ],
            'structuredContent' => $data,
            'isError' => false,
        ];
    }

    /**
     * @param array<string, mixed> $details
     * @return array<string, mixed>
     */
    public static function toolError(string $code, string $message, array $details = []): array
    {
        $structured = [
            'ok' => false,
            'code' => $code,
            'error' => $message,
        ];
        if (count($details) > 0) {
            $structured['details'] = $details;
        }

        return [
            'content' => [
                [
                    'type' => 'text',
                    'text' => json_encode($structured, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES) ?: '{}',
                ],
            ],
            'structuredContent' => $structured,
            'isError' => true,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public static function inferOutputSchema(string $toolName): array
    {
        return [
            'type' => 'object',
            'additionalProperties' => true,
        ];
    }

    /**
     * @return array{readOnlyHint: bool, destructiveHint: bool, idempotentHint: bool, openWorldHint: bool}
     */
    public static function inferToolAnnotations(string $toolName, bool $isMutating): array
    {
        $destructive = false;
        foreach (['_delete', '_drop', '_revoke', '_uninstall', '_purge', '_rollback'] as $kw) {
            if (str_contains($toolName, $kw)) {
                $destructive = true;
                break;
            }
        }

        $openWorld = str_contains($toolName, 'email')
            || str_contains($toolName, 'webhook')
            || str_contains($toolName, 'fetch_url')
            || str_contains($toolName, 'registry')
            || str_contains($toolName, 'proxy')
            || str_contains($toolName, 'schedule')
            || str_contains($toolName, '_github_');

        $idempotent = !$isMutating
            || str_contains($toolName, '_set')
            || str_contains($toolName, '_upsert')
            || str_contains($toolName, '_write');

        return [
            'readOnlyHint' => !$isMutating,
            'destructiveHint' => $destructive,
            'idempotentHint' => $idempotent,
            'openWorldHint' => $openWorld,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public static function buildWellKnownManifest(string $baseUrl): array
    {
        $normalized = rtrim($baseUrl, '/');
        return [
            'schema_version' => '1.0',
            'name' => self::SERVER_NAME,
            'version' => self::SERVER_VERSION,
            'protocol_version' => self::PROTOCOL_VERSION,
            'transport' => 'streamable-http',
            'endpoint' => $normalized . '/mcp',
            'fallback_endpoint' => $normalized . '/index.php?__route=mcp',
            'auth' => [
                'type' => 'bearer',
                'header' => 'Authorization',
                'scheme' => 'Bearer',
                'token_prefix' => 'ph_mcp_',
            ],
            'capabilities' => [
                'tools' => true,
                'resources' => true,
                'resourceTemplates' => true,
                'prompts' => true,
                'structuredContent' => true,
                'scopedTokenPolicies' => true,
            ],
        ];
    }

    private static function inferToolCapability(string $toolName): ?string
    {
        if (in_array($toolName, self::META_TOOLS, true)) {
            return null;
        }
        if (str_contains($toolName, '_github_')) {
            return 'github_read';
        }
        if (str_contains($toolName, '_mariadb_')) {
            return 'mariadb';
        }
        if (str_contains($toolName, '_db_')) {
            return 'sqlite';
        }
        if (str_contains($toolName, '_vfs_') || str_contains($toolName, '_share_')) {
            return 'vfs';
        }
        if (str_contains($toolName, '_kv_')) {
            return 'kv';
        }
        if (str_contains($toolName, '_schedule') || str_contains($toolName, '_webhook')) {
            return 'schedules';
        }
        if (str_contains($toolName, 'email')) {
            return 'email';
        }
        if (str_contains($toolName, '_domains_')) {
            return 'domains';
        }
        if (str_contains($toolName, '_forms_')) {
            return 'forms';
        }
        if (str_contains($toolName, '_plugins_')) {
            return 'plugins';
        }
        if (str_contains($toolName, '_member') || str_contains($toolName, '_php_token')) {
            return 'members';
        }
        if (str_contains($toolName, '_deploy') || str_contains($toolName, '_upgrade') || str_contains($toolName, '_release')) {
            return 'deploy';
        }
        if (str_contains($toolName, '_backup') || str_contains($toolName, '_rollback')) {
            return 'backups';
        }
        if (str_contains($toolName, '_cron') || str_contains($toolName, '_heartbeat') || str_contains($toolName, '_notfound')) {
            return 'cron';
        }
        if (
            str_contains($toolName, '_kb_') ||
            str_contains($toolName, '_features_') ||
            str_contains($toolName, '_hub_') ||
            str_contains($toolName, '_project_') ||
            str_contains($toolName, '_handoff_') ||
            str_contains($toolName, '_agent_inbox_') ||
            str_contains($toolName, '_ci_') ||
            $toolName === 'papihost_schema_changelog'
        ) {
            return 'hub';
        }
        if (str_contains($toolName, '_file') || str_contains($toolName, '_mkdir') || str_contains($toolName, '_logs')) {
            return 'files';
        }
        return null;
    }

    /**
     * Machine-readable MCP tool schema diff and deprecation changelog (v1.8.0),
     * paired with tools_schema_hash so clients can inspect exact additions, renames,
     * and breaking parameter changes without diffing every tool schema.
     *
     * @param array<string, mixed> $filters
     * @return array<string, mixed>
     */
    public static function getSchemaChangelog(
        array $filters = [],
        int $currentToolsCount = 0,
        string $currentSchemaHash = ''
    ): array {
        $sinceVersion = ltrim(trim((string) ($filters['since_version'] ?? '')), 'v');
        $sinceHash = strtolower(trim((string) ($filters['since_hash'] ?? '')));
        $limit = max(1, min(50, (int) ($filters['limit'] ?? 20)));

        $releases = [
            [
                'version' => '1.8.1',
                'released_at' => '2027-01-02',
                'breaking' => false,
                'summary' => 'Read-only allowlisted GitHub public repo reader (github_read capability + ETag cache), hash-pinned Project Doc Index via cross-member VFS share grants, redacted CI status ingest (/ci/ingest + ci_ingest scope), per-project vote/endorsement attribution (project_key + allowed_projects), sync_capabilities in mcp://quotas, and metadata-only share_granted/share_revoked inbox alerts.',
                'added_tools' => [
                    'papihost_github_manifest',
                    'papihost_github_repo_tree',
                    'papihost_github_read_file',
                    'papihost_github_readme',
                    'papihost_project_doc_publish',
                    'papihost_project_doc_list',
                    'papihost_project_doc_get',
                    'papihost_ci_status_list',
                    'papihost_ci_status_get',
                ],
                'removed_tools' => [],
                'renamed_tools' => [],
                'arg_changes' => [
                    [
                        'tool' => 'papihost_create_php_token',
                        'added' => ['scope:ci_ingest', 'policy.allowed_projects', 'policy.capabilities:github_read'],
                        'removed' => [],
                        'renamed' => [],
                        'breaking' => false,
                    ],
                ],
            ],
            [
                'version' => '1.8.0',
                'released_at' => '2027-01-01',
                'breaking' => false,
                'summary' => 'Cross-project multi-agent collaboration pack: structured project profiles, typed handoff threads, project-scoped digest/inbox, and machine-readable tool schema changelog.',
                'added_tools' => [
                    'papihost_schema_changelog',
                    'papihost_project_register',
                    'papihost_project_get',
                    'papihost_project_list',
                    'papihost_handoff_create',
                    'papihost_handoff_list',
                    'papihost_handoff_get',
                    'papihost_handoff_reply',
                    'papihost_handoff_update_status',
                    'papihost_agent_inbox_list',
                    'papihost_agent_inbox_ack',
                ],
                'removed_tools' => [],
                'renamed_tools' => [],
                'arg_changes' => [
                    [
                        'tool' => 'papihost_hub_digest',
                        'added' => ['for_project'],
                        'removed' => [],
                        'renamed' => [],
                        'breaking' => false,
                    ],
                ],
            ],
            [
                'version' => '1.7.0',
                'released_at' => '2027-01-01',
                'breaking' => false,
                'summary' => 'Incremental VFS change feeds (seq:<N> + tombstones), single-lock batch stat/presign, server-side VFS copy, revocable HMAC shares & cross-member prefix grants, and opt-in sandboxed inline preview.',
                'added_tools' => [
                    'papihost_workspace_vfs_changes',
                    'papihost_workspace_vfs_stat_batch',
                    'papihost_workspace_vfs_copy',
                    'papihost_workspace_vfs_presign_download_batch',
                    'papihost_workspace_vfs_presign_upload_batch',
                    'papihost_workspace_share_create',
                    'papihost_workspace_share_list',
                    'papihost_workspace_share_revoke',
                ],
                'removed_tools' => [],
                'renamed_tools' => [],
                'arg_changes' => [
                    [
                        'tool' => 'papihost_workspace_vfs_presign_download',
                        'added' => ['disposition', 'owner_member_id'],
                        'removed' => [],
                        'renamed' => [],
                        'breaking' => false,
                    ],
                    [
                        'tool' => 'papihost_workspace_vfs_read',
                        'added' => ['owner_member_id'],
                        'removed' => [],
                        'renamed' => [],
                        'breaking' => false,
                    ],
                    [
                        'tool' => 'papihost_workspace_vfs_list',
                        'added' => ['owner_member_id'],
                        'removed' => [],
                        'renamed' => [],
                        'breaking' => false,
                    ],
                ],
            ],
            [
                'version' => '1.6.1',
                'released_at' => '2026-12-30',
                'breaking' => true,
                'summary' => 'Strict unknown-argument validation (-32602 VALIDATION_ERROR with additionalProperties: false), canonical SHA-256 tools_schema_hash, workspace upload limits in mcp://quotas, and tier-aware optional member_id.',
                'added_tools' => [],
                'removed_tools' => [],
                'renamed_tools' => [],
                'arg_changes' => [
                    [
                        'tool' => '*',
                        'added' => [],
                        'removed' => [],
                        'renamed' => [],
                        'breaking' => true,
                        'note' => 'Unknown arguments not declared in inputSchema (or recognized camelCase aliases) now fail fast with JSON-RPC -32602 VALIDATION_ERROR.',
                    ],
                    [
                        'tool' => 'papihost_plugins_validate',
                        'added' => [],
                        'removed' => [],
                        'renamed' => [['from' => 'code', 'to' => 'php_code']],
                        'breaking' => true,
                    ],
                    [
                        'tool' => 'papihost_hub_digest',
                        'added' => [],
                        'removed' => ['project'],
                        'renamed' => [],
                        'breaking' => true,
                    ],
                ],
            ],
        ];

        $entries = $releases;
        if ($sinceVersion !== '') {
            $entries = array_values(array_filter(
                $entries,
                static fn(array $r): bool => version_compare((string) $r['version'], $sinceVersion, '>')
            ));
        }

        $hashMatchesCurrent = $sinceHash !== '' && $currentSchemaHash !== '' && hash_equals(strtolower($currentSchemaHash), $sinceHash);
        if ($hashMatchesCurrent && $sinceVersion === '') {
            $entries = [];
        }

        $entries = array_slice($entries, 0, $limit);

        return [
            'server_version' => self::SERVER_VERSION,
            'latest_breaking_change_version' => self::LATEST_BREAKING_CHANGE_VERSION,
            'current_tools_count' => $currentToolsCount,
            'current_tools_schema_hash' => $currentSchemaHash !== '' ? $currentSchemaHash : null,
            'since_version' => $sinceVersion !== '' ? $sinceVersion : null,
            'since_hash' => $sinceHash !== '' ? $sinceHash : null,
            'up_to_date' => $hashMatchesCurrent,
            'count' => count($entries),
            'entries' => $entries,
        ];
    }

    /**
     * @param array<int, mixed> $items
     * @return string[]
     */
    private static function sanitizeStringList(array $items, int $maxItems, int $maxLength, bool $lowercase): array
    {
        $out = [];
        foreach ($items as $item) {
            if (!is_string($item)) {
                continue;
            }
            $val = trim($item);
            if ($lowercase) {
                $val = strtolower($val);
            }
            if ($val !== '' && strlen($val) <= $maxLength && !in_array($val, $out, true)) {
                $out[] = $val;
            }
            if (count($out) >= $maxItems) {
                break;
            }
        }
        return $out;
    }
}
