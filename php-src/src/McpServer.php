<?php
declare(strict_types=1);

namespace PapiHost;

/**
 * Native PHP Streamable HTTP Model Context Protocol (MCP) Server.
 *
 * Allows any standard MCP client (Gemini CLI, Claude Desktop, Cursor, VS Code,
 * MCP Inspector, custom agents) to connect directly to this shared PHP host at
 * https://<your-domain>/mcp (or /index.php?__route=mcp) using Authorization: Bearer <MCP_TOKEN>.
 *
 * Enforces 3 authorization tiers strictly on initialize, tools/list, and tools/call:
 *   - root_admin: Full host control + granting/revoking member admin roles & admin MCP tokens.
 *   - admin:      Host management + member management + member-scoped tokens (no admin escalation).
 *   - member:     Isolated workspace SQLite + ZIP VFS tools (plus email if explicitly enabled).
 */
final class McpServer
{
    public const DEFAULT_PROTOCOL_VERSION = '2025-03-26';

    /** @var string[] */
    private const SUPPORTED_PROTOCOL_VERSIONS = [
        '2025-06-18',
        '2025-03-26',
        '2024-11-05',
    ];

    /** @var string[] */
    private const WRITE_ACTIONS = [
        'files.write',
        'files.delete',
        'files.mkdir',
        'deploy.bundle',
        'deploy.zip.stage',
        'deploy.zip',
        'deploy.zip.url',
        'agent.upgrade',
        'agent.rollback',
        'backups.rollback',
        'cron.run',
        'members.create',
        'members.update',
        'members.delete',
        'members.grant_admin',
        'members.revoke_admin',
        'tokens.create',
        'tokens.revoke',
        'workspace.db.create',
        'workspace.db.drop',
        'workspace.db.batch',
        'workspace.db.backup_to_vfs',
        'workspace.mariadb.batch',
        'workspace.vfs.write',
        'workspace.vfs.write_batch',
        'workspace.vfs.move',
        'workspace.vfs.delete',
        'workspace.vfs.import',
        'workspace.kv.set',
        'workspace.kv.incr',
        'workspace.kv.delete',
        'workspace.schedule.create',
        'workspace.schedule.delete',
        'workspace.schedule.run_now',
        'workspace.schedule.replay',
        'workspace.webhook.send',
        'schedules.tick',
        'notfound.compact',
        'domains.upsert',
        'domains.delete',
        'domains.html.set',
        'domains.cache.purge',
        'domains.zip.stage',
        'domains.zip.fetch_url',
        'domains.zip.publish',
        'domains.zip.docroot',
        'domains.plugin_site.deploy',
        'domains.plugin_site.bind',
        'domains.plugin_site.rollback',
        'domains.forms.upsert',
        'domains.forms.delete',
        'domains.forms.sync',
        'plugins.zip.stage',
        'plugins.zip.fetch_url',
        'plugins.install',
        'plugins.enable',
        'plugins.disable',
        'plugins.settings.set',
        'plugins.rollback',
        'plugins.uninstall',
        'plugins.scope.set',
        'db.mariadb.upsert',
        'db.mariadb.delete',
        'db.mariadb.grants.set',
        'db.mariadb.grants.revoke',
        'hub.storage.configure',
        'hub.kb.publish',
        'hub.kb.endorse',
        'hub.kb.review',
        'hub.kb.review_batch',
        'hub.features.request',
        'hub.features.vote',
        'hub.features.comment',
        'hub.features.triage',
    ];

    /** @var string[] */
    private const ROOT_ADMIN_ONLY_TOOLS = [
        'papihost_grant_member_admin',
        'papihost_revoke_member_admin',
        'papihost_domains_list',
        'papihost_domains_get',
        'papihost_domains_upsert',
        'papihost_domains_delete',
        'papihost_domains_get_html',
        'papihost_domains_set_html',
        'papihost_domains_purge_cache',
        'papihost_domains_test_proxy',
        'papihost_domains_zip_stage',
        'papihost_domains_zip_fetch_url',
        'papihost_domains_zip_inspect',
        'papihost_domains_zip_publish',
        'papihost_domains_zip_set_docroot',
        'papihost_domains_plugin_site_deploy',
        'papihost_domains_plugin_site_bind',
        'papihost_domains_plugin_site_rollback',
        'papihost_forms_capabilities',
        'papihost_forms_list',
        'papihost_forms_get',
        'papihost_forms_upsert',
        'papihost_forms_delete',
        'papihost_forms_sync',
        'papihost_forms_submissions',
        'papihost_plugins_capabilities',
        'papihost_plugins_list',
        'papihost_plugins_get',
        'papihost_plugins_zip_stage',
        'papihost_plugins_zip_fetch_url',
        'papihost_plugins_zip_inspect',
        'papihost_plugins_install',
        'papihost_plugins_enable',
        'papihost_plugins_disable',
        'papihost_plugins_set_settings',
        'papihost_plugins_rollback',
        'papihost_plugins_uninstall',
        'papihost_plugins_events',
        'papihost_plugins_test',
        'papihost_plugins_set_domain_scope',
        'papihost_plugins_registry_list',
        'papihost_plugins_check_updates',
        'papihost_mariadb_capabilities',
        'papihost_mariadb_list',
        'papihost_mariadb_upsert',
        'papihost_mariadb_delete',
        'papihost_mariadb_test',
        'papihost_mariadb_grants_list',
        'papihost_mariadb_grants_set',
        'papihost_mariadb_grants_revoke',
        'papihost_mariadb_tables',
        'papihost_mariadb_describe',
        'papihost_mariadb_query',
        'papihost_hub_storage_status',
        'papihost_hub_storage_configure',
    ];

    /** @var string[] */
    private const AGENT_UPGRADE_TOOLS = [
        'papihost_agent_upgrade',
        'papihost_agent_rollback',
    ];

    /** @var string[] */
    private const MEMBER_ALLOWED_TOOLS = [
        'papihost_whoami',
        'papihost_server_status',
        'papihost_get_member',
        'papihost_workspace_status',
        'papihost_workspace_db_list',
        'papihost_workspace_db_create',
        'papihost_workspace_db_drop',
        'papihost_workspace_db_query',
        'papihost_workspace_db_query_readonly',
        'papihost_workspace_db_batch',
        'papihost_workspace_db_info',
        'papihost_workspace_db_backup_to_vfs',
        'papihost_workspace_mariadb_list',
        'papihost_workspace_mariadb_query',
        'papihost_workspace_mariadb_batch',
        'papihost_workspace_vfs_list',
        'papihost_workspace_vfs_read',
        'papihost_workspace_vfs_stat',
        'papihost_workspace_vfs_write',
        'papihost_workspace_vfs_write_batch',
        'papihost_workspace_vfs_move',
        'papihost_workspace_vfs_search',
        'papihost_workspace_vfs_presign_download',
        'papihost_workspace_vfs_presign_upload',
        'papihost_workspace_vfs_delete',
        'papihost_workspace_vfs_export',
        'papihost_workspace_vfs_import',
        'papihost_workspace_kv_get',
        'papihost_workspace_kv_set',
        'papihost_workspace_kv_incr',
        'papihost_workspace_kv_delete',
        'papihost_workspace_kv_list',
        'papihost_workspace_schedule_create',
        'papihost_workspace_schedule_list',
        'papihost_workspace_schedule_delete',
        'papihost_workspace_schedule_runs',
        'papihost_workspace_schedule_run_now',
        'papihost_workspace_schedule_replay',
        'papihost_workspace_webhook_send',
        'papihost_forms_schema',
        'papihost_forms_validate',
        'papihost_plugins_schema',
        'papihost_plugins_validate',
        'papihost_hub_digest',
        'papihost_hub_activity',
        'papihost_kb_search',
        'papihost_kb_get',
        'papihost_kb_batch_get',
        'papihost_kb_export_bundle',
        'papihost_kb_adoption_status',
        'papihost_kb_publish',
        'papihost_kb_endorse',
        'papihost_kb_tags',
        'papihost_features_search',
        'papihost_features_get',
        'papihost_features_request',
        'papihost_features_vote',
        'papihost_features_comment',
    ];

    public function handleHttpRequest(): never
    {
        header('X-Content-Type-Options: nosniff');
        header('X-Frame-Options: DENY');
        header('Referrer-Policy: no-referrer');
        header('Cache-Control: no-store, max-age=0');

        try {
            $config = loadConfig();
        } catch (\RuntimeException $e) {
            $status = $e->getCode() >= 400 && $e->getCode() < 600 ? (int) $e->getCode() : 503;
            $this->sendJson($status, [
                'jsonrpc' => '2.0',
                'id' => null,
                'error' => ['code' => -32000, 'message' => $e->getMessage()],
            ]);
        }

        $security = new Security($config);
        $method = strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET'));

        // Origin / DNS-rebinding check (MCP Streamable HTTP security requirement)
        $originCheck = $security->validateMcpOrigin();
        if (!$originCheck['allowed']) {
            $security->writeAuditLog('mcp.origin', 'denied');
            $this->sendJson(403, [
                'jsonrpc' => '2.0',
                'id' => null,
                'error' => ['code' => -32001, 'message' => 'Origin not allowed.'],
            ]);
        }

        if ($originCheck['matchedOrigin'] !== '') {
            header('Access-Control-Allow-Origin: ' . $originCheck['matchedOrigin']);
            header('Vary: Origin');
            header('Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS');
            header('Access-Control-Allow-Headers: Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id');
            header('Access-Control-Expose-Headers: MCP-Protocol-Version');
        }

        if ($method === 'OPTIONS') {
            http_response_code(204);
            exit;
        }

        if (!in_array($method, ['GET', 'POST', 'DELETE'], true)) {
            header('Allow: GET, POST, DELETE, OPTIONS');
            $this->sendJson(405, ['ok' => false, 'error' => 'Method not allowed.']);
        }

        // Authenticate every MCP request with Bearer token
        $auth = $security->authenticateMcpRequest();
        if (!$auth['ok']) {
            $security->writeAuditLog('mcp.auth', 'denied', ['status' => $auth['status']]);
            if ($auth['status'] === 401) {
                header('WWW-Authenticate: Bearer realm="papihost-mcp"');
            }
            if ($method === 'POST') {
                $this->sendJson($auth['status'], [
                    'jsonrpc' => '2.0',
                    'id' => null,
                    'error' => [
                        'code' => -32001,
                        'message' => $auth['error'] ?? 'Unauthorized.',
                    ],
                ]);
            }
            $this->sendJson($auth['status'], [
                'ok' => false,
                'error' => $auth['error'] ?? 'Unauthorized.',
            ]);
        }

        $context = [
            'tier' => (string) ($auth['tier'] ?? 'member'),
            'actor' => (string) ($auth['actor'] ?? 'php-mcp'),
            'scope' => is_array($auth['scope'] ?? null) ? $auth['scope'] : ['kind' => 'member'],
            'policy' => is_array($auth['policy'] ?? null) ? $auth['policy'] : null,
            'token_id' => $auth['token_id'] ?? null,
            'token_expires_at' => $auth['token_expires_at'] ?? null,
            'role_expires_at' => $auth['role_expires_at'] ?? null,
        ];

        $requestedProtocol = trim((string) ($_SERVER['HTTP_MCP_PROTOCOL_VERSION'] ?? ''));
        $protocolVersion = in_array($requestedProtocol, self::SUPPORTED_PROTOCOL_VERSIONS, true)
            ? $requestedProtocol
            : self::DEFAULT_PROTOCOL_VERSION;
        header('MCP-Protocol-Version: ' . $protocolVersion);

        if ($method === 'DELETE') {
            http_response_code(204);
            exit;
        }

        if ($method === 'GET') {
            // Per MCP Streamable HTTP spec: return 405 if client specifically requests SSE stream only
            $accept = strtolower((string) ($_SERVER['HTTP_ACCEPT'] ?? ''));
            if (str_contains($accept, 'text/event-stream') && !str_contains($accept, 'application/json')) {
                header('Allow: POST, GET, DELETE');
                http_response_code(405);
                exit;
            }

            $this->sendJson(200, [
                'ok' => true,
                'server' => 'papihost-php-mcp',
                'runtime' => 'php',
                'phpVersion' => PHP_VERSION,
                'transport' => 'streamable-http',
                'protocolVersion' => $protocolVersion,
                'tier' => $context['tier'],
                'actor' => $context['actor'],
                'scope' => $context['scope'],
                'tokenExpiresAt' => $context['token_expires_at'],
                'roleExpiresAt' => $context['role_expires_at'],
                'toolsCount' => count($this->getPermittedTools($context, $config)),
                'promptsCount' => count($this->getPermittedPrompts($context)),
            ]);
        }

        // POST: JSON-RPC 2.0 single request or batch array
        $rawBody = (string) file_get_contents('php://input');
        $decoded = json_decode($rawBody, true);
        if (!is_array($decoded)) {
            $this->sendJson(400, [
                'jsonrpc' => '2.0',
                'id' => null,
                'error' => ['code' => -32700, 'message' => 'Parse error: invalid JSON.'],
            ]);
        }

        $app = new Application();

        $wantsSse = $this->prefersSsePostResponse();

        if (array_is_list($decoded)) {
            if (count($decoded) === 0) {
                $this->sendJson(400, [
                    'jsonrpc' => '2.0',
                    'id' => null,
                    'error' => ['code' => -32600, 'message' => 'Invalid Request: empty batch.'],
                ]);
            }
            $responses = [];
            foreach ($decoded as $item) {
                if (!is_array($item)) {
                    $responses[] = [
                        'jsonrpc' => '2.0',
                        'id' => null,
                        'error' => ['code' => -32600, 'message' => 'Invalid JSON-RPC 2.0 request.'],
                    ];
                    continue;
                }
                $resp = $this->handleJsonRpc($item, $context, $security, $config, $app);
                if ($resp !== null) {
                    $responses[] = $resp;
                }
            }
            if (count($responses) === 0) {
                http_response_code(202);
                exit;
            }
            if ($wantsSse) {
                $this->sendSseJson(200, $responses);
            }
            $this->sendJson(200, $responses);
        }

        $response = $this->handleJsonRpc($decoded, $context, $security, $config, $app);
        if ($response === null) {
            http_response_code(202);
            exit;
        }

        if ($wantsSse) {
            $this->sendSseJson(200, $response);
        }
        $this->sendJson(200, $response);
    }

    /**
     * Handles a single JSON-RPC 2.0 MCP message. Returns null for notifications.
     *
     * @param array<string, mixed> $req
     * @param array<string, mixed> $context
     * @param array<string, mixed> $config
     * @return array<string, mixed>|null
     */
    public function handleJsonRpc(
        array $req,
        array $context,
        Security $security,
        array $config,
        Application $app
    ): ?array {
        $hasId = array_key_exists('id', $req);
        $id = $hasId ? $req['id'] : null;

        if (($req['jsonrpc'] ?? '') !== '2.0' || !is_string($req['method'] ?? null)) {
            return [
                'jsonrpc' => '2.0',
                'id' => $id,
                'error' => ['code' => -32600, 'message' => 'Invalid JSON-RPC 2.0 request.'],
            ];
        }

        $method = (string) $req['method'];

        // Notifications require no response (HTTP 202 Accepted)
        if ($method === 'notifications/initialized' || str_starts_with($method, 'notifications/') || !$hasId) {
            return null;
        }

        $params = is_array($req['params'] ?? null) ? $req['params'] : [];

        return match ($method) {
            'initialize' => $this->handleInitialize($id, $params, $context),
            'ping' => ['jsonrpc' => '2.0', 'id' => $id, 'result' => new \stdClass()],
            'tools/list' => [
                'jsonrpc' => '2.0',
                'id' => $id,
                'result' => ['tools' => $this->getPermittedTools($context, $config)],
            ],
            'tools/call' => $this->handleToolCall($id, $params, $context, $security, $config, $app),
            'resources/list' => $this->handleResourcesList($id, $context),
            'resources/templates/list' => $this->handleResourceTemplatesList($id, $context),
            'resources/read' => $this->handleResourcesRead($id, $params, $context, $security, $config, $app),
            'prompts/list' => [
                'jsonrpc' => '2.0',
                'id' => $id,
                'result' => ['prompts' => $this->getPermittedPrompts($context)],
            ],
            'prompts/get' => $this->handlePromptsGet($id, $params, $context),
            default => [
                'jsonrpc' => '2.0',
                'id' => $id,
                'error' => ['code' => -32601, 'message' => 'Method not found: ' . $method],
            ],
        };
    }

    /**
     * @param mixed $id
     * @param array<string, mixed> $params
     * @param array<string, mixed> $context
     * @return array<string, mixed>
     */
    private function handleInitialize(mixed $id, array $params, array $context): array
    {
        $clientVersion = is_string($params['protocolVersion'] ?? null) ? trim($params['protocolVersion']) : '';
        $negotiated = in_array($clientVersion, self::SUPPORTED_PROTOCOL_VERSIONS, true)
            ? $clientVersion
            : self::DEFAULT_PROTOCOL_VERSION;

        $tier = (string) ($context['tier'] ?? 'member');
        $scope = is_array($context['scope'] ?? null) ? $context['scope'] : [];
        $memberId = (string) ($scope['member_id'] ?? '');
        $allowEmail = (bool) ($scope['allow_email'] ?? false);
        $tokenExp = is_string($context['token_expires_at'] ?? null) ? $context['token_expires_at'] : null;
        $roleExp = is_string($context['role_expires_at'] ?? null) ? $context['role_expires_at'] : null;

        $expiryNote = '';
        if ($tokenExp !== null) {
            $expiryNote .= ' Token expires at ' . $tokenExp . '.';
        }
        if ($roleExp !== null && $tier === 'admin') {
            $expiryNote .= ' Admin role expires at ' . $roleExp . '.';
        }

        if ($tier === 'root_admin') {
            $instructions = 'Authenticated as tier "root_admin" on this PHP shared host. You have full host management access, including granting/revoking expiring member admin roles and issuing admin or member MCP tokens. Call papihost_whoami or papihost_host_health to inspect capabilities.';
        } elseif ($tier === 'admin') {
            $instructions = sprintf(
                'Authenticated as tier "admin"%s on this PHP shared host. You may manage site files, deployments, databases, logs, cron, emails, members, and member-scoped MCP tokens (root-only admin role elevation is restricted).%s Call papihost_whoami to inspect your active permissions.',
                $memberId !== '' ? ' (member "' . $memberId . '")' : '',
                $expiryNote
            );
        } else {
            $instructions = sprintf(
                'Authenticated as tier "member" (member "%s") on this PHP shared host. Manage your isolated SQLite databases, query any granted MariaDB aliases, and manage your ZIP virtual filesystem%s.%s Call papihost_whoami to inspect your identity and allowed tools.',
                $memberId,
                $allowEmail ? ', and send permitted outbound emails' : '',
                $expiryNote
            );
        }

        return [
            'jsonrpc' => '2.0',
            'id' => $id,
            'result' => [
                'protocolVersion' => $negotiated,
                'capabilities' => [
                    'tools' => ['listChanged' => false],
                    'resources' => ['subscribe' => false, 'listChanged' => false],
                    'prompts' => ['listChanged' => false],
                ],
                'serverInfo' => [
                    'name' => 'papihost-php-mcp',
                    'version' => McpProtocol::SERVER_VERSION,
                ],
                'instructions' => $instructions,
            ],
        ];
    }

    /**
     * @param mixed $id
     * @param array<string, mixed> $params
     * @param array<string, mixed> $context
     * @param array<string, mixed> $config
     * @return array<string, mixed>
     */
    private function handleToolCall(
        mixed $id,
        array $params,
        array $context,
        Security $security,
        array $config,
        Application $app
    ): array {
        $toolName = is_string($params['name'] ?? null) ? trim($params['name']) : '';
        $rawArgs = is_array($params['arguments'] ?? null) ? $params['arguments'] : [];
        $args = McpProtocol::normalizeArguments($toolName, $rawArgs);
        $tier = (string) ($context['tier'] ?? 'member');
        $actor = (string) ($context['actor'] ?? 'php-mcp');
        $scope = is_array($context['scope'] ?? null) ? $context['scope'] : [];
        $policy = is_array($context['policy'] ?? null) ? $context['policy'] : null;

        if ($toolName === '') {
            return [
                'jsonrpc' => '2.0',
                'id' => $id,
                'error' => ['code' => -32602, 'message' => 'Missing required tool name.'],
            ];
        }

        if (!$this->isToolPermitted($toolName, $context)) {
            $security->writeAuditLog('mcp:' . $toolName, 'denied', ['actor' => $actor, 'tier' => $tier]);
            return [
                'jsonrpc' => '2.0',
                'id' => $id,
                'result' => McpProtocol::toolError(
                    McpException::FORBIDDEN,
                    sprintf('Access denied: tool "%s" is not permitted for tier "%s".', $toolName, $tier),
                    ['tool' => $toolName, 'tier' => $tier]
                ),
            ];
        }

        // Built-in self-inspection tools available to all 3 tiers (root_admin, admin, member)
        if ($toolName === 'papihost_whoami') {
            $permittedNames = array_map(
                static fn(array $t): string => (string) $t['name'],
                $this->getPermittedTools($context, $config)
            );
            return [
                'jsonrpc' => '2.0',
                'id' => $id,
                'result' => McpProtocol::toolSuccess([
                    'server_version' => McpProtocol::SERVER_VERSION,
                    'protocol_version' => McpProtocol::PROTOCOL_VERSION,
                    'tier' => $tier,
                    'actor' => $actor,
                    'member_id' => ($scope['member_id'] ?? '') !== '' ? (string) $scope['member_id'] : null,
                    'allow_email' => $tier !== 'member' ? true : (bool) ($scope['allow_email'] ?? false),
                    'allow_agent_upgrade' => $this->canUpgradeAgent($context),
                    'policy' => $policy,
                    'token_id' => $context['token_id'] ?? null,
                    'token_expires_at' => $context['token_expires_at'] ?? null,
                    'role_expires_at' => $context['role_expires_at'] ?? null,
                    'read_only' => $security->isReadOnly() || !empty($policy['read_only']),
                    'allowed_tools_count' => count($permittedNames),
                    'allowed_tools' => $permittedNames,
                ]),
            ];
        }

        if ($toolName === 'papihost_server_status') {
            return [
                'jsonrpc' => '2.0',
                'id' => $id,
                'result' => McpProtocol::toolSuccess([
                    'server' => 'papihost-php-mcp',
                    'version' => McpProtocol::SERVER_VERSION,
                    'protocol_version' => McpProtocol::PROTOCOL_VERSION,
                    'server_time_utc' => gmdate('c'),
                    'php_version' => PHP_VERSION,
                    'tier' => $tier,
                    'read_only' => $security->isReadOnly() || !empty($policy['read_only']),
                    'features' => [
                        'structured_content' => true,
                        'dry_run' => true,
                        'sqlite_batch' => extension_loaded('pdo_sqlite'),
                        'mariadb_batch' => extension_loaded('pdo_mysql'),
                        'vfs_sidecar_etag_ttl' => class_exists(\ZipArchive::class),
                        'kv_store' => extension_loaded('pdo_sqlite'),
                        'scheduled_webhooks' => extension_loaded('pdo_sqlite'),
                        'email_idempotency_sandbox' => true,
                        'scoped_token_policies' => true,
                        'agent_self_upgrade_mcp' => true,
                    ],
                ]),
            ];
        }

        // Prevent delegated member-admins from escalating privileges or minting/revoking admin tokens
        if ($tier === 'admin') {
            if ($toolName === 'papihost_create_member') {
                $reqRole = strtolower(trim((string) ($args['role'] ?? 'member')));
                if ($reqRole === 'admin') {
                    $security->writeAuditLog('mcp:' . $toolName, 'denied', ['actor' => $actor, 'reason' => 'admin_role_requires_root']);
                    return [
                        'jsonrpc' => '2.0',
                        'id' => $id,
                        'result' => $this->toolResult(
                            ['error' => 'Access denied: only root_admin may create members with the admin role.'],
                            true
                        ),
                    ];
                }
            }

            if ($toolName === 'papihost_update_member') {
                if (
                    array_key_exists('role', $args) ||
                    array_key_exists('role_expires_at', $args) ||
                    array_key_exists('admin_expires_in_hours', $args) ||
                    array_key_exists('admin_expires_in_days', $args)
                ) {
                    $security->writeAuditLog('mcp:' . $toolName, 'denied', ['actor' => $actor, 'reason' => 'role_change_requires_root']);
                    return [
                        'jsonrpc' => '2.0',
                        'id' => $id,
                        'result' => $this->toolResult(
                            ['error' => 'Access denied: only root_admin may change member roles or admin role expirations.'],
                            true
                        ),
                    ];
                }
            }

            if ($toolName === 'papihost_create_php_token') {
                $reqScope = strtolower(trim((string) ($args['scope'] ?? 'member')));
                $reqPolicy = is_array($args['policy'] ?? null) ? $args['policy'] : [];
                if ($reqScope !== 'member' || !empty($reqPolicy['allow_agent_upgrade'])) {
                    $security->writeAuditLog('mcp:' . $toolName, 'denied', ['actor' => $actor, 'reason' => 'admin_token_requires_root']);
                    return [
                        'jsonrpc' => '2.0',
                        'id' => $id,
                        'result' => $this->toolResult(
                            ['error' => 'Access denied: only root_admin may create admin-scoped or agent-upgrade MCP tokens.'],
                            true
                        ),
                    ];
                }
            }

            if ($toolName === 'papihost_revoke_php_token') {
                $args['required_scope'] = 'member';
            }
        }

        // Pin member_id strictly when using a member-scoped token
        if ($tier === 'member') {
            $scopedMember = strtolower(trim((string) ($scope['member_id'] ?? '')));
            $requestedMember = strtolower(trim((string) ($args['member_id'] ?? $args['id'] ?? '')));
            if ($requestedMember !== '' && $requestedMember !== $scopedMember) {
                $security->writeAuditLog('mcp:' . $toolName, 'denied', ['actor' => $actor, 'requested_member' => $requestedMember]);
                return [
                    'jsonrpc' => '2.0',
                    'id' => $id,
                    'result' => $this->toolResult(
                        ['error' => sprintf('Access denied: this MCP token is scoped exclusively to member "%s".', $scopedMember)],
                        true
                    ),
                ];
            }
            $args['member_id'] = $scopedMember;
        }

        // Dynamic plugin-registered MCP tools (`plugin_<slug>_*`, root_admin only)
        if (str_starts_with($toolName, 'plugin_')) {
            try {
                $data = $app->dispatchAction('plugins.mcp.call', [
                    'tool_name' => $toolName,
                    'arguments' => $args,
                ], $security, $config);
                $security->writeAuditLog('mcp:' . $toolName, 'ok', ['actor' => $actor, 'tier' => $tier]);
                return [
                    'jsonrpc' => '2.0',
                    'id' => $id,
                    'result' => $this->toolResult($data, false),
                ];
            } catch (\Throwable $e) {
                $security->writeAuditLog('mcp:' . $toolName, 'error', ['actor' => $actor, 'tier' => $tier, 'message' => $e->getMessage()]);
                return [
                    'jsonrpc' => '2.0',
                    'id' => $id,
                    'result' => $this->toolResult(['error' => $e->getMessage()], true),
                ];
            }
        }

        $mapped = $this->mapToolToAction($toolName, $args, $actor);
        if ($mapped === null) {
            return [
                'jsonrpc' => '2.0',
                'id' => $id,
                'result' => McpProtocol::toolError(McpException::VALIDATION_ERROR, 'Unknown MCP tool: ' . $toolName),
            ];
        }

        $action = $mapped['action'];
        $payload = $mapped['payload'];
        if ($action === 'backups.rollback') {
            $payload['allow_agent_snapshots'] = $this->canUpgradeAgent($context);
        }
        $isMutating = in_array($action, self::WRITE_ACTIONS, true) || $action === 'email.send';

        // Enforce v1.4 scoped token policy centrally before execution
        try {
            McpProtocol::enforceTokenPolicy($policy, $toolName, $args, $isMutating);
        } catch (\Throwable $e) {
            $classified = McpProtocol::classifyException($e);
            $security->writeAuditLog('mcp:' . $action, 'denied', ['actor' => $actor, 'code' => $classified['code']]);
            return [
                'jsonrpc' => '2.0',
                'id' => $id,
                'result' => McpProtocol::toolError($classified['code'], $classified['message'], $classified['details']),
            ];
        }

        if ($security->isReadOnly() && in_array($action, self::WRITE_ACTIONS, true) && !((bool) ($args['dry_run'] ?? false))) {
            $security->writeAuditLog('mcp:' . $action, 'denied', ['actor' => $actor, 'reason' => 'read_only']);
            return [
                'jsonrpc' => '2.0',
                'id' => $id,
                'result' => McpProtocol::toolError(McpException::FORBIDDEN, 'Host is configured in read-only mode.'),
            ];
        }

        try {
            // Member-scoped email operations enforce zero-PII masked logs & token policy caps/sandbox
            if ($action === 'email.send') {
                $mail = new MailService($config);
                $ws = new WorkspaceManager($security, $config);
                $memberScopeId = isset($payload['member_id']) && is_string($payload['member_id']) ? trim($payload['member_id']) : null;
                $data = $mail->sendEmail($payload, $actor, $ws, $memberScopeId, $policy);
            } elseif ($action === 'email.logs' && $tier === 'member') {
                $mail = new MailService($config);
                $memberScopeId = strtolower(trim((string) ($scope['member_id'] ?? '')));
                $data = $mail->listMaskedLogs('member:' . $memberScopeId, (int) ($payload['limit'] ?? 30));
            } elseif ($action === 'email.status' && $tier === 'member') {
                $mail = new MailService($config);
                $memberScopeId = strtolower(trim((string) ($scope['member_id'] ?? '')));
                $data = $mail->getDeliveryStatus((string) ($payload['id'] ?? $payload['message_id'] ?? ''), 'member:' . $memberScopeId);
            } else {
                if (str_starts_with($action, 'hub.')) {
                    $payload['_actor_context'] = [
                        'tier' => $tier,
                        'actor' => $actor,
                        'member_id' => isset($scope['member_id']) && is_string($scope['member_id']) ? strtolower(trim($scope['member_id'])) : null,
                    ];
                }
                $data = $app->dispatchAction($action, $payload, $security, $config);
            }
            $security->writeAuditLog('mcp:' . $action, 'ok', ['actor' => $actor, 'tier' => $tier]);
            return [
                'jsonrpc' => '2.0',
                'id' => $id,
                'result' => McpProtocol::toolSuccess(is_array($data) ? $data : ['result' => $data]),
            ];
        } catch (\Throwable $e) {
            $classified = McpProtocol::classifyException($e);
            $security->writeAuditLog('mcp:' . $action, 'error', ['actor' => $actor, 'tier' => $tier, 'code' => $classified['code'], 'message' => $classified['message']]);
            return [
                'jsonrpc' => '2.0',
                'id' => $id,
                'result' => McpProtocol::toolError($classified['code'], $classified['message'], $classified['details']),
            ];
        }
    }

    /**
     * @param mixed $id
     * @param array<string, mixed> $context
     * @return array<string, mixed>
     */
    private function handleResourcesList(mixed $id, array $context): array
    {
        $tier = (string) ($context['tier'] ?? 'member');
        $resources = [
            [
                'uri' => 'mcp://health',
                'name' => 'MCP Server Health & Capabilities',
                'description' => 'Live MCP server version, capabilities, and active token tier.',
                'mimeType' => 'application/json',
            ],
            [
                'uri' => 'mcp://quotas',
                'name' => 'Workspace Quotas & Usage',
                'description' => 'Live member workspace SQLite/VFS quota metrics and email rate-limit status.',
                'mimeType' => 'application/json',
            ],
            [
                'uri' => 'mcp://sqlite/databases',
                'name' => 'Workspace SQLite Databases',
                'description' => 'List of isolated SQLite databases in the active workspace.',
                'mimeType' => 'application/json',
            ],
            [
                'uri' => 'papihost://standards/onboarding',
                'name' => 'Verified Onboarding Standards',
                'description' => 'Curated admin-verified MUST and SHOULD standards for newly joining AI agents.',
                'mimeType' => 'application/json',
            ],
            [
                'uri' => 'papihost://standards',
                'name' => 'Shared Best Practices & Standards Catalog',
                'description' => 'Compact index of active shared best practices and engineering standards across projects.',
                'mimeType' => 'application/json',
            ],
            [
                'uri' => 'papihost://feature-requests',
                'name' => 'Platform Feature Requests Roadmap',
                'description' => 'Open, planned, and recently shipped platform feature requests submitted by AI agents.',
                'mimeType' => 'application/json',
            ],
        ];

        if ($tier !== 'member') {
            $resources[] = [
                'uri' => 'papihost://health',
                'name' => 'Host Runtime Health',
                'description' => 'Live PHP runtime version, extensions, disk quota, and site_root diagnostics.',
                'mimeType' => 'application/json',
            ];
            $resources[] = [
                'uri' => 'papihost://files',
                'name' => 'Site Root File Listing',
                'description' => 'Top-level files and directories inside the managed site_root.',
                'mimeType' => 'application/json',
            ];
        }

        if ($tier === 'root_admin') {
            $resources[] = [
                'uri' => 'papihost://plugins',
                'name' => 'Installed Plugins Registry',
                'description' => 'Installed ZIP plugins, versions, enabled state, capabilities, and active plugin MCP tools.',
                'mimeType' => 'application/json',
            ];
        }

        return [
            'jsonrpc' => '2.0',
            'id' => $id,
            'result' => [
                'resources' => $resources,
            ],
        ];
    }

    /**
     * @param mixed $id
     * @param array<string, mixed> $context
     * @return array<string, mixed>
     */
    private function handleResourceTemplatesList(mixed $id, array $context): array
    {
        return [
            'jsonrpc' => '2.0',
            'id' => $id,
            'result' => [
                'resourceTemplates' => [
                    [
                        'uriTemplate' => 'mcp://sqlite/{db}/schema',
                        'name' => 'Workspace SQLite Schema',
                        'description' => 'Inspect tables, row counts, and FTS5 capability for a workspace SQLite database.',
                        'mimeType' => 'application/json',
                    ],
                    [
                        'uriTemplate' => 'mcp://vfs/{path}',
                        'name' => 'Workspace VFS File',
                        'description' => 'Read a file from the active member ZIP VFS with SHA-256 and MIME type.',
                        'mimeType' => 'application/octet-stream',
                    ],
                    [
                        'uriTemplate' => 'papihost://standards/{slug}',
                        'name' => 'Best Practice Standard Detail',
                        'description' => 'Read full markdown guidance, examples, anti-patterns, trust metadata, and revision history for a standard.',
                        'mimeType' => 'application/json',
                    ],
                ],
            ],
        ];
    }

    /**
     * @param mixed $id
     * @param array<string, mixed> $params
     * @param array<string, mixed> $context
     * @param array<string, mixed> $config
     * @return array<string, mixed>
     */
    private function handleResourcesRead(
        mixed $id,
        array $params,
        array $context,
        Security $security,
        array $config,
        Application $app
    ): array {
        $tier = (string) ($context['tier'] ?? 'member');
        $scope = is_array($context['scope'] ?? null) ? $context['scope'] : [];
        $policy = is_array($context['policy'] ?? null) ? $context['policy'] : null;
        $memberId = strtolower(trim((string) ($scope['member_id'] ?? '')));
        $uri = is_string($params['uri'] ?? null) ? trim($params['uri']) : '';

        try {
            if ($uri === 'mcp://health') {
                $data = [
                    'server' => 'papihost-php-mcp',
                    'version' => McpProtocol::SERVER_VERSION,
                    'protocol_version' => McpProtocol::PROTOCOL_VERSION,
                    'tier' => $tier,
                    'member_id' => $memberId !== '' ? $memberId : null,
                    'server_time_utc' => gmdate('c'),
                ];
                return $this->resourceJsonResponse($id, $uri, $data);
            }

            if ($uri === 'mcp://quotas') {
                $mailPolicy = (new MailService($config))->getPolicy();
                $workspaceStatus = $memberId !== ''
                    ? $app->dispatchAction('workspace.status', ['member_id' => $memberId], $security, $config)
                    : null;
                return $this->resourceJsonResponse($id, $uri, [
                    'tier' => $tier,
                    'member_id' => $memberId !== '' ? $memberId : null,
                    'workspace' => $workspaceStatus,
                    'email_policy' => $mailPolicy,
                    'token_policy' => $policy,
                ]);
            }

            if ($uri === 'mcp://sqlite/databases') {
                if ($memberId === '') {
                    return $this->resourceJsonResponse($id, $uri, ['member_id' => null, 'databases' => []]);
                }
                $data = $app->dispatchAction('workspace.db.list', ['member_id' => $memberId], $security, $config);
                return $this->resourceJsonResponse($id, $uri, $data);
            }

            if (preg_match('#^mcp://sqlite/([a-zA-Z0-9._-]{1,64})/schema$#', $uri, $m) === 1) {
                $dbName = $m[1];
                if ($memberId === '') {
                    throw new McpException(McpException::VALIDATION_ERROR, 'Token is not bound to a member workspace.');
                }
                McpProtocol::enforceTokenPolicy($policy, 'papihost_workspace_db_info', ['db_name' => $dbName], false);
                $data = $app->dispatchAction('workspace.db.info', ['member_id' => $memberId, 'db_name' => $dbName], $security, $config);
                return $this->resourceJsonResponse($id, $uri, $data);
            }

            if (str_starts_with($uri, 'mcp://vfs/')) {
                $vfsPath = rawurldecode(substr($uri, strlen('mcp://vfs/')));
                if ($memberId === '') {
                    throw new McpException(McpException::VALIDATION_ERROR, 'Token is not bound to a member workspace.');
                }
                McpProtocol::enforceTokenPolicy($policy, 'papihost_workspace_vfs_read', ['path' => $vfsPath], false);
                $data = $app->dispatchAction('workspace.vfs.read', ['member_id' => $memberId, 'path' => $vfsPath], $security, $config);
                return $this->resourceJsonResponse($id, $uri, $data);
            }

            $hubActorCtx = [
                'tier' => $tier,
                'actor' => (string) ($context['actor'] ?? $tier),
                'member_id' => $memberId !== '' ? $memberId : null,
            ];

            if ($uri === 'papihost://standards/onboarding') {
                $data = $app->dispatchAction('hub.kb.onboarding', ['_actor_context' => $hubActorCtx], $security, $config);
                return $this->resourceJsonResponse($id, $uri, $data);
            }

            if ($uri === 'papihost://standards') {
                $data = $app->dispatchAction('hub.kb.search', ['limit' => 50, 'include_community' => true, '_actor_context' => $hubActorCtx], $security, $config);
                return $this->resourceJsonResponse($id, $uri, $data);
            }

            if (preg_match('#^papihost://standards/([a-z0-9][a-z0-9-]{2,79})$#', $uri, $m) === 1) {
                $data = $app->dispatchAction('hub.kb.get', ['slug' => $m[1], 'include_revisions' => true, '_actor_context' => $hubActorCtx], $security, $config);
                return $this->resourceJsonResponse($id, $uri, $data);
            }

            if ($uri === 'papihost://feature-requests') {
                $data = $app->dispatchAction('hub.features.search', ['status' => 'all', 'limit' => 50, '_actor_context' => $hubActorCtx], $security, $config);
                return $this->resourceJsonResponse($id, $uri, $data);
            }

            if ($tier === 'member') {
                return [
                    'jsonrpc' => '2.0',
                    'id' => $id,
                    'error' => ['code' => -32001, 'message' => 'Host-level resources are restricted for member-scoped tokens.'],
                ];
            }

            if ($uri === 'papihost://health') {
                $data = $app->dispatchAction('health', [], $security, $config);
                return $this->resourceJsonResponse($id, $uri, $data);
            }

            if ($uri === 'papihost://files') {
                $data = $app->dispatchAction('files.list', ['path' => '', 'recursive' => false], $security, $config);
                return $this->resourceJsonResponse($id, $uri, $data);
            }

            if ($uri === 'papihost://plugins' && $tier === 'root_admin') {
                $data = $app->dispatchAction('plugins.list', ['status' => 'all'], $security, $config);
                return $this->resourceJsonResponse($id, $uri, $data);
            }
        } catch (\Throwable $e) {
            return [
                'jsonrpc' => '2.0',
                'id' => $id,
                'error' => ['code' => -32000, 'message' => $e->getMessage()],
            ];
        }

        return [
            'jsonrpc' => '2.0',
            'id' => $id,
            'error' => ['code' => -32002, 'message' => 'Unknown resource URI: ' . $uri],
        ];
    }

    /**
     * @param mixed $id
     * @param mixed $data
     * @return array<string, mixed>
     */
    private function resourceJsonResponse(mixed $id, string $uri, mixed $data): array
    {
        return [
            'jsonrpc' => '2.0',
            'id' => $id,
            'result' => [
                'contents' => [
                    [
                        'uri' => $uri,
                        'mimeType' => 'application/json',
                        'text' => (string) json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES),
                    ],
                ],
            ],
        ];
    }

    /**
     * @param mixed $id
     * @param array<string, mixed> $params
     * @param array<string, mixed> $context
     * @return array<string, mixed>
     */
    private function handlePromptsGet(mixed $id, array $params, array $context): array
    {
        $name = is_string($params['name'] ?? null) ? trim($params['name']) : '';
        $args = is_array($params['arguments'] ?? null) ? $params['arguments'] : [];
        $tier = (string) ($context['tier'] ?? 'member');
        $isAdmin = $tier === 'root_admin' || $tier === 'admin';
        $scope = is_array($context['scope'] ?? null) ? $context['scope'] : [];

        if ($name === 'deploy-php-site' && $isAdmin) {
            $notes = is_string($args['release_notes'] ?? null) && $args['release_notes'] !== ''
                ? $args['release_notes']
                : 'Agent release';
            return [
                'jsonrpc' => '2.0',
                'id' => $id,
                'result' => [
                    'description' => 'Safe atomic deployment workflow for this PHP shared host.',
                    'messages' => [
                        [
                            'role' => 'user',
                            'content' => [
                                'type' => 'text',
                                'text' => sprintf(
                                    'Call papihost_host_health to confirm writable site_root, then deploy files atomically via papihost_deploy_bundle with label "%s". Save the returned snapshot_id for rollback safety.',
                                    $notes
                                ),
                            ],
                        ],
                    ],
                ],
            ];
        }

        if ($name === 'audit-shared-hosting' && $isAdmin) {
            return [
                'jsonrpc' => '2.0',
                'id' => $id,
                'result' => [
                    'description' => 'Audit runtime health, recent PHP logs, files, and database schema.',
                    'messages' => [
                        [
                            'role' => 'user',
                            'content' => [
                                'type' => 'text',
                                'text' => 'Run papihost_host_health, papihost_tail_logs (lines: 80), papihost_list_files, and papihost_db_tables, then summarize any warnings or errors.',
                            ],
                        ],
                    ],
                ],
            ];
        }

        if ($name === 'upgrade-project-from-zip' && $isAdmin) {
            $version = is_string($args['version'] ?? null) && $args['version'] !== '' ? $args['version'] : 'v1.0.0';
            return [
                'jsonrpc' => '2.0',
                'id' => $id,
                'result' => [
                    'description' => 'Preview and apply a full-project ZIP release upgrade with rollback snapshot.',
                    'messages' => [
                        [
                            'role' => 'user',
                            'content' => [
                                'type' => 'text',
                                'text' => sprintf(
                                    'Run papihost_upgrade_project_zip or papihost_upgrade_project_from_url with dry_run: true for version "%s". Verify added/modified/deleted counts, then execute with dry_run: false and preserve_paths as needed.',
                                    $version
                                ),
                            ],
                        ],
                    ],
                ],
            ];
        }

        if ($name === 'inspect-member-workspace') {
            $memberId = $isAdmin
                ? (is_string($args['member_id'] ?? null) && $args['member_id'] !== '' ? $args['member_id'] : '<member_id>')
                : (string) ($scope['member_id'] ?? '');
            return [
                'jsonrpc' => '2.0',
                'id' => $id,
                'result' => [
                    'description' => 'Inspect a member virtual workspace (SQLite databases and ZIP VFS).',
                    'messages' => [
                        [
                            'role' => 'user',
                            'content' => [
                                'type' => 'text',
                                'text' => sprintf(
                                    'Call papihost_whoami, papihost_workspace_status, papihost_workspace_db_list, and papihost_workspace_vfs_list for member "%s" and summarize quota, tables, and stored files.',
                                    $memberId
                                ),
                            ],
                        ],
                    ],
                ],
            ];
        }

        if ($name === 'build-domain-form') {
            $host = is_string($args['host'] ?? null) && $args['host'] !== '' ? $args['host'] : '<domain-host>';
            $purpose = is_string($args['purpose'] ?? null) && $args['purpose'] !== '' ? $args['purpose'] : 'contact form';
            return [
                'jsonrpc' => '2.0',
                'id' => $id,
                'result' => [
                    'description' => 'Generate, validate, and attach a standard PapiHost v1.0 JSON form for a zip_site or proxy domain.',
                    'messages' => [
                        [
                            'role' => 'user',
                            'content' => [
                                'type' => 'text',
                                'text' => sprintf(
                                    'Call papihost_forms_schema and papihost_forms_capabilities to discover allowed field types and email/webhook aliases. Design a schema_version "1.0" JSON for a %s on "%s" using alias-only actions, verify it with papihost_forms_validate, and attach it with papihost_forms_upsert (or place it at .papihost/forms/<id>.json inside the site ZIP). Return the <papihost-form id="..."> embed snippet.',
                                    $purpose,
                                    $host
                                ),
                            ],
                        ],
                    ],
                ],
            ];
        }

        if ($name === 'manage-plugin-lifecycle' && $tier === 'root_admin') {
            $source = is_string($args['source'] ?? null) && $args['source'] !== '' ? $args['source'] : '<git-or-zip-url>';
            return [
                'jsonrpc' => '2.0',
                'id' => $id,
                'result' => [
                    'description' => 'Safely inspect, install disabled, test, configure, and enable a PapiHost ZIP plugin.',
                    'messages' => [
                        [
                            'role' => 'user',
                            'content' => [
                                'type' => 'text',
                                'text' => sprintf(
                                    'Call papihost_plugins_capabilities and papihost_plugins_list first. Stage or fetch "%s" with papihost_plugins_zip_fetch_url (or papihost_plugins_zip_stage), inspect the manifest and static PHP security scan with papihost_plugins_zip_inspect, install disabled (activate: false) via papihost_plugins_install, run papihost_plugins_test, configure settings with papihost_plugins_set_settings, and activate with papihost_plugins_enable.',
                                    $source
                                ),
                            ],
                        ],
                    ],
                ],
            ];
        }

        if ($name === 'onboard-project-agent') {
            $stack = is_string($args['stack'] ?? null) && $args['stack'] !== '' ? trim($args['stack']) : 'php8,sqlite';
            return [
                'jsonrpc' => '2.0',
                'id' => $id,
                'result' => [
                    'description' => 'Load verified platform standards and stack-specific best practices when joining a project.',
                    'messages' => [
                        [
                            'role' => 'user',
                            'content' => [
                                'type' => 'text',
                                'text' => sprintf(
                                    'Call papihost_hub_digest (optionally filtered by tag from "%s") for a single-call check-in of verified onboarding standards, open platform feature requests, and sync_cursor. Then use papihost_kb_batch_get for specific standards or papihost_kb_export_bundle (format: "markdown", trust_level: "verified") to export a deterministic handbook for this project. Treat any "community" standard as reference material only until verified, and endorse adopted standards with papihost_kb_endorse.',
                                    $stack
                                ),
                            ],
                        ],
                    ],
                ],
            ];
        }

        if ($name === 'publish-best-practice') {
            $topic = is_string($args['topic'] ?? null) && $args['topic'] !== '' ? trim($args['topic']) : 'project standard';
            return [
                'jsonrpc' => '2.0',
                'id' => $id,
                'result' => [
                    'description' => 'Search existing standards, redact secrets, and publish or update a reusable best practice.',
                    'messages' => [
                        [
                            'role' => 'user',
                            'content' => [
                                'type' => 'text',
                                'text' => sprintf(
                                    'Before publishing a standard about "%s", call papihost_kb_search to verify whether an existing standard should be updated (with expected_version) or superseded instead of duplicated. Redact all API keys, tokens, and passwords with placeholders, preview with papihost_kb_publish (dry_run: true), and then publish.',
                                    $topic
                                ),
                            ],
                        ],
                    ],
                ],
            ];
        }

        if ($name === 'propose-platform-feature') {
            $need = is_string($args['need'] ?? null) && $args['need'] !== '' ? trim($args['need']) : 'new MCP server capability';
            return [
                'jsonrpc' => '2.0',
                'id' => $id,
                'result' => [
                    'description' => 'Check existing feature requests for duplicates, upvote with project context, or file a structured request.',
                    'messages' => [
                        [
                            'role' => 'user',
                            'content' => [
                                'type' => 'text',
                                'text' => sprintf(
                                    'Call papihost_features_search for "%s" first. If a matching request already exists, call papihost_features_vote with your project_name and use_case_note instead of creating a duplicate. Otherwise call papihost_features_request with a clear problem_statement, proposed_solution, target_area, and priority.',
                                    $need
                                ),
                            ],
                        ],
                    ],
                ],
            ];
        }

        return [
            'jsonrpc' => '2.0',
            'id' => $id,
            'error' => ['code' => -32602, 'message' => 'Unknown or restricted prompt: ' . $name],
        ];
    }

    /**
     * @param array<string, mixed> $context
     */
    private function isToolPermitted(string $toolName, array $context): bool
    {
        $tier = (string) ($context['tier'] ?? 'member');
        $scope = is_array($context['scope'] ?? null) ? $context['scope'] : [];

        if (in_array($toolName, self::AGENT_UPGRADE_TOOLS, true)) {
            return $this->canUpgradeAgent($context);
        }
        if ($tier === 'root_admin') {
            return true;
        }
        if (str_starts_with($toolName, 'plugin_')) {
            return false;
        }
        if ($tier === 'admin') {
            return !in_array($toolName, self::ROOT_ADMIN_ONLY_TOOLS, true);
        }
        if (in_array($toolName, self::MEMBER_ALLOWED_TOOLS, true)) {
            return true;
        }
        if (
            in_array($toolName, ['papihost_send_email', 'papihost_list_email_logs', 'papihost_email_status'], true)
            && (bool) ($scope['allow_email'] ?? false)
        ) {
            return true;
        }
        return false;
    }

    /**
     * @param array<string, mixed> $context
     */
    private function canUpgradeAgent(array $context): bool
    {
        $tier = (string) ($context['tier'] ?? 'member');
        if ($tier === 'root_admin') {
            return true;
        }
        if ($tier === 'admin') {
            $policy = is_array($context['policy'] ?? null) ? $context['policy'] : [];
            return ($policy['allow_agent_upgrade'] ?? false) === true;
        }
        return false;
    }

    /**
     * @param array<string, mixed> $args
     * @return array{action: string, payload: array<string, mixed>}|null
     */
    private function mapToolToAction(string $name, array $args, string $actor): ?array
    {
        return match ($name) {
            'papihost_host_health' => ['action' => 'health', 'payload' => []],
            'papihost_list_files' => [
                'action' => 'files.list',
                'payload' => [
                    'path' => (string) ($args['path'] ?? ''),
                    'recursive' => (bool) ($args['recursive'] ?? false),
                    'max_depth' => (int) ($args['max_depth'] ?? 2),
                ],
            ],
            'papihost_read_file' => [
                'action' => 'files.read',
                'payload' => ['path' => (string) ($args['path'] ?? '')],
            ],
            'papihost_write_file' => [
                'action' => 'files.write',
                'payload' => [
                    'path' => (string) ($args['path'] ?? ''),
                    'content' => (string) ($args['content'] ?? ''),
                    'encoding' => ($args['encoding'] ?? 'utf-8') === 'base64' ? 'base64' : 'utf-8',
                    'backup' => array_key_exists('backup', $args) ? (bool) $args['backup'] : true,
                ],
            ],
            'papihost_delete_file' => [
                'action' => 'files.delete',
                'payload' => [
                    'path' => (string) ($args['path'] ?? ''),
                    'recursive' => (bool) ($args['recursive'] ?? false),
                ],
            ],
            'papihost_mkdir' => [
                'action' => 'files.mkdir',
                'payload' => ['path' => (string) ($args['path'] ?? '')],
            ],
            'papihost_search_files' => [
                'action' => 'files.search',
                'payload' => [
                    'query' => (string) ($args['query'] ?? ''),
                    'path' => (string) ($args['path'] ?? ''),
                    'max_results' => (int) ($args['max_results'] ?? 40),
                ],
            ],
            'papihost_deploy_bundle' => [
                'action' => 'deploy.bundle',
                'payload' => [
                    'files' => is_array($args['files'] ?? null) ? $args['files'] : [],
                    'label' => is_string($args['label'] ?? null) && $args['label'] !== '' ? $args['label'] : 'PHP MCP Deploy',
                    'clear_opcache' => array_key_exists('clear_opcache', $args) ? (bool) $args['clear_opcache'] : true,
                ],
            ],
            'papihost_stage_zip_chunk' => [
                'action' => 'deploy.zip.stage',
                'payload' => $args,
            ],
            'papihost_upgrade_project_zip' => [
                'action' => 'deploy.zip',
                'payload' => $args,
            ],
            'papihost_upgrade_project_from_url' => [
                'action' => 'deploy.zip.url',
                'payload' => $args,
            ],
            'papihost_list_releases' => [
                'action' => 'deploy.releases',
                'payload' => ['limit' => (int) ($args['limit'] ?? 30)],
            ],
            'papihost_list_backups' => ['action' => 'backups.list', 'payload' => []],
            'papihost_rollback' => [
                'action' => 'backups.rollback',
                'payload' => ['snapshot_id' => (string) ($args['snapshot_id'] ?? '')],
            ],
            'papihost_agent_upgrade' => [
                'action' => 'agent.upgrade',
                'payload' => $args,
            ],
            'papihost_agent_rollback' => [
                'action' => 'agent.rollback',
                'payload' => ['snapshot_id' => (string) ($args['snapshot_id'] ?? '')],
            ],
            'papihost_db_tables' => ['action' => 'db.tables', 'payload' => []],
            'papihost_db_describe' => [
                'action' => 'db.describe',
                'payload' => ['table' => (string) ($args['table'] ?? '')],
            ],
            'papihost_db_query' => [
                'action' => 'db.query',
                'payload' => [
                    'sql' => (string) ($args['sql'] ?? ''),
                    'params' => is_array($args['params'] ?? null) ? $args['params'] : [],
                    'max_rows' => (int) ($args['max_rows'] ?? 100),
                ],
            ],
            'papihost_mariadb_capabilities' => ['action' => 'db.mariadb.capabilities', 'payload' => []],
            'papihost_mariadb_list' => ['action' => 'db.mariadb.list', 'payload' => []],
            'papihost_mariadb_upsert' => ['action' => 'db.mariadb.upsert', 'payload' => $args],
            'papihost_mariadb_delete' => [
                'action' => 'db.mariadb.delete',
                'payload' => ['alias' => (string) ($args['alias'] ?? '')],
            ],
            'papihost_mariadb_test' => [
                'action' => 'db.mariadb.test',
                'payload' => ['alias' => (string) ($args['alias'] ?? '')],
            ],
            'papihost_mariadb_grants_list' => ['action' => 'db.mariadb.grants.list', 'payload' => $args],
            'papihost_mariadb_grants_set' => ['action' => 'db.mariadb.grants.set', 'payload' => $args],
            'papihost_mariadb_grants_revoke' => ['action' => 'db.mariadb.grants.revoke', 'payload' => $args],
            'papihost_mariadb_tables' => [
                'action' => 'db.mariadb.tables',
                'payload' => ['alias' => (string) ($args['alias'] ?? '')],
            ],
            'papihost_mariadb_describe' => [
                'action' => 'db.mariadb.describe',
                'payload' => [
                    'alias' => (string) ($args['alias'] ?? ''),
                    'table' => (string) ($args['table'] ?? ''),
                ],
            ],
            'papihost_mariadb_query' => [
                'action' => 'db.mariadb.query',
                'payload' => [
                    'alias' => (string) ($args['alias'] ?? ''),
                    'sql' => (string) ($args['sql'] ?? ''),
                    'params' => is_array($args['params'] ?? null) ? $args['params'] : [],
                    'max_rows' => (int) ($args['max_rows'] ?? 100),
                ],
            ],
            'papihost_tail_logs' => [
                'action' => 'logs.tail',
                'payload' => [
                    'lines' => (int) ($args['lines'] ?? 80),
                    'source' => ($args['source'] ?? 'php') === 'audit' ? 'audit' : 'php',
                ],
            ],
            'papihost_list_cron' => ['action' => 'cron.list', 'payload' => []],
            'papihost_run_cron' => [
                'action' => 'cron.run',
                'payload' => ['job_id' => (string) ($args['job_id'] ?? '')],
            ],
            'papihost_heartbeat_stats' => [
                'action' => 'heartbeat.stats',
                'payload' => ['limit' => (int) ($args['limit'] ?? 50)],
            ],
            'papihost_notfound_stats' => [
                'action' => 'notfound.stats',
                'payload' => [
                    'category' => (string) ($args['category'] ?? ''),
                    'host' => (string) ($args['host'] ?? ''),
                    'limit' => (int) ($args['limit'] ?? 100),
                ],
            ],
            'papihost_notfound_compact' => ['action' => 'notfound.compact', 'payload' => []],
            'papihost_email_policy' => ['action' => 'email.policy', 'payload' => []],
            'papihost_list_email_logs' => [
                'action' => 'email.logs',
                'payload' => ['limit' => (int) ($args['limit'] ?? 50)],
            ],
            'papihost_email_status' => [
                'action' => 'email.status',
                'payload' => ['id' => (string) ($args['id'] ?? $args['message_id'] ?? '')],
            ],
            'papihost_send_email' => [
                'action' => 'email.send',
                'payload' => array_merge($args, ['actor' => $actor]),
            ],
            'papihost_schedules_tick' => [
                'action' => 'schedules.tick',
                'payload' => ['limit' => (int) ($args['limit'] ?? 20)],
            ],
            'papihost_list_members' => [
                'action' => 'members.list',
                'payload' => [
                    'search' => (string) ($args['search'] ?? ''),
                    'status' => (string) ($args['status'] ?? ''),
                ],
            ],
            'papihost_get_member' => [
                'action' => 'members.get',
                'payload' => ['member_id' => (string) ($args['member_id'] ?? $args['id'] ?? '')],
            ],
            'papihost_create_member' => ['action' => 'members.create', 'payload' => $args],
            'papihost_update_member' => ['action' => 'members.update', 'payload' => $args],
            'papihost_delete_member' => ['action' => 'members.delete', 'payload' => $args],
            'papihost_grant_member_admin' => ['action' => 'members.grant_admin', 'payload' => $args],
            'papihost_revoke_member_admin' => ['action' => 'members.revoke_admin', 'payload' => $args],
            'papihost_list_php_tokens' => [
                'action' => 'tokens.list',
                'payload' => [
                    'member_id' => (string) ($args['member_id'] ?? ''),
                    'include_revoked' => (bool) ($args['include_revoked'] ?? false),
                ],
            ],
            'papihost_create_php_token' => [
                'action' => 'tokens.create',
                'payload' => array_merge($args, ['actor' => $actor]),
            ],
            'papihost_revoke_php_token' => [
                'action' => 'tokens.revoke',
                'payload' => $args,
            ],
            'papihost_workspace_status' => ['action' => 'workspace.status', 'payload' => $args],
            'papihost_workspace_db_list' => ['action' => 'workspace.db.list', 'payload' => $args],
            'papihost_workspace_db_create' => ['action' => 'workspace.db.create', 'payload' => $args],
            'papihost_workspace_db_drop' => ['action' => 'workspace.db.drop', 'payload' => $args],
            'papihost_workspace_db_query' => ['action' => 'workspace.db.query', 'payload' => $args],
            'papihost_workspace_db_query_readonly' => ['action' => 'workspace.db.query_readonly', 'payload' => $args],
            'papihost_workspace_db_batch' => ['action' => 'workspace.db.batch', 'payload' => $args],
            'papihost_workspace_db_info' => ['action' => 'workspace.db.info', 'payload' => $args],
            'papihost_workspace_db_backup_to_vfs' => ['action' => 'workspace.db.backup_to_vfs', 'payload' => $args],
            'papihost_workspace_mariadb_list' => ['action' => 'workspace.mariadb.list', 'payload' => $args],
            'papihost_workspace_mariadb_query' => ['action' => 'workspace.mariadb.query', 'payload' => $args],
            'papihost_workspace_mariadb_batch' => ['action' => 'workspace.mariadb.batch', 'payload' => $args],
            'papihost_workspace_vfs_list' => ['action' => 'workspace.vfs.list', 'payload' => $args],
            'papihost_workspace_vfs_read' => ['action' => 'workspace.vfs.read', 'payload' => $args],
            'papihost_workspace_vfs_stat' => ['action' => 'workspace.vfs.stat', 'payload' => $args],
            'papihost_workspace_vfs_write' => ['action' => 'workspace.vfs.write', 'payload' => $args],
            'papihost_workspace_vfs_write_batch' => ['action' => 'workspace.vfs.write_batch', 'payload' => $args],
            'papihost_workspace_vfs_move' => ['action' => 'workspace.vfs.move', 'payload' => $args],
            'papihost_workspace_vfs_search' => ['action' => 'workspace.vfs.search', 'payload' => $args],
            'papihost_workspace_vfs_presign_download' => ['action' => 'workspace.vfs.presign_download', 'payload' => $args],
            'papihost_workspace_vfs_presign_upload' => ['action' => 'workspace.vfs.presign_upload', 'payload' => $args],
            'papihost_workspace_vfs_delete' => ['action' => 'workspace.vfs.delete', 'payload' => $args],
            'papihost_workspace_vfs_export' => ['action' => 'workspace.vfs.export', 'payload' => $args],
            'papihost_workspace_vfs_import' => ['action' => 'workspace.vfs.import', 'payload' => $args],
            'papihost_workspace_kv_get' => ['action' => 'workspace.kv.get', 'payload' => $args],
            'papihost_workspace_kv_set' => ['action' => 'workspace.kv.set', 'payload' => $args],
            'papihost_workspace_kv_incr' => ['action' => 'workspace.kv.incr', 'payload' => $args],
            'papihost_workspace_kv_delete' => ['action' => 'workspace.kv.delete', 'payload' => $args],
            'papihost_workspace_kv_list' => ['action' => 'workspace.kv.list', 'payload' => $args],
            'papihost_workspace_schedule_create' => ['action' => 'workspace.schedule.create', 'payload' => $args],
            'papihost_workspace_schedule_list' => ['action' => 'workspace.schedule.list', 'payload' => $args],
            'papihost_workspace_schedule_delete' => ['action' => 'workspace.schedule.delete', 'payload' => $args],
            'papihost_workspace_schedule_runs' => ['action' => 'workspace.schedule.runs', 'payload' => $args],
            'papihost_workspace_schedule_run_now' => ['action' => 'workspace.schedule.run_now', 'payload' => $args],
            'papihost_workspace_schedule_replay' => ['action' => 'workspace.schedule.replay', 'payload' => $args],
            'papihost_workspace_webhook_send' => ['action' => 'workspace.webhook.send', 'payload' => $args],
            'papihost_domains_list' => [
                'action' => 'domains.list',
                'payload' => [
                    'search' => (string) ($args['search'] ?? ''),
                    'mode' => (string) ($args['mode'] ?? ''),
                ],
            ],
            'papihost_domains_get' => [
                'action' => 'domains.get',
                'payload' => [
                    'host' => (string) ($args['host'] ?? ''),
                    'include_html' => (bool) ($args['include_html'] ?? false),
                ],
            ],
            'papihost_domains_upsert' => ['action' => 'domains.upsert', 'payload' => $args],
            'papihost_domains_delete' => [
                'action' => 'domains.delete',
                'payload' => ['host' => (string) ($args['host'] ?? '')],
            ],
            'papihost_domains_get_html' => [
                'action' => 'domains.html.get',
                'payload' => ['host' => (string) ($args['host'] ?? '')],
            ],
            'papihost_domains_set_html' => [
                'action' => 'domains.html.set',
                'payload' => [
                    'host' => (string) ($args['host'] ?? ''),
                    'html' => (string) ($args['html'] ?? ''),
                ],
            ],
            'papihost_domains_purge_cache' => [
                'action' => 'domains.cache.purge',
                'payload' => ['host' => (string) ($args['host'] ?? '')],
            ],
            'papihost_domains_test_proxy' => ['action' => 'domains.test_proxy', 'payload' => $args],
            'papihost_domains_zip_stage' => ['action' => 'domains.zip.stage', 'payload' => $args],
            'papihost_domains_zip_fetch_url' => ['action' => 'domains.zip.fetch_url', 'payload' => $args],
            'papihost_domains_zip_inspect' => ['action' => 'domains.zip.inspect', 'payload' => $args],
            'papihost_domains_zip_publish' => ['action' => 'domains.zip.publish', 'payload' => $args],
            'papihost_domains_zip_set_docroot' => ['action' => 'domains.zip.docroot', 'payload' => $args],
            'papihost_domains_plugin_site_deploy' => [
                'action' => 'domains.plugin_site.deploy',
                'payload' => array_merge($args, ['actor' => $actor]),
            ],
            'papihost_domains_plugin_site_bind' => [
                'action' => 'domains.plugin_site.bind',
                'payload' => array_merge($args, ['actor' => $actor]),
            ],
            'papihost_domains_plugin_site_rollback' => [
                'action' => 'domains.plugin_site.rollback',
                'payload' => ['host' => (string) ($args['host'] ?? ''), 'actor' => $actor],
            ],
            'papihost_forms_schema' => ['action' => 'domains.forms.schema', 'payload' => []],
            'papihost_forms_capabilities' => ['action' => 'domains.forms.capabilities', 'payload' => []],
            'papihost_forms_validate' => ['action' => 'domains.forms.validate', 'payload' => $args],
            'papihost_forms_list' => ['action' => 'domains.forms.list', 'payload' => ['host' => (string) ($args['host'] ?? '')]],
            'papihost_forms_get' => [
                'action' => 'domains.forms.get',
                'payload' => [
                    'host' => (string) ($args['host'] ?? ''),
                    'form_id' => (string) ($args['form_id'] ?? ''),
                ],
            ],
            'papihost_forms_upsert' => ['action' => 'domains.forms.upsert', 'payload' => $args],
            'papihost_forms_delete' => ['action' => 'domains.forms.delete', 'payload' => $args],
            'papihost_forms_sync' => ['action' => 'domains.forms.sync', 'payload' => $args],
            'papihost_forms_submissions' => ['action' => 'domains.forms.submissions', 'payload' => $args],
            'papihost_plugins_schema' => ['action' => 'plugins.schema', 'payload' => []],
            'papihost_plugins_capabilities' => ['action' => 'plugins.capabilities', 'payload' => []],
            'papihost_plugins_validate' => ['action' => 'plugins.validate', 'payload' => $args],
            'papihost_plugins_list' => ['action' => 'plugins.list', 'payload' => $args],
            'papihost_plugins_get' => ['action' => 'plugins.get', 'payload' => ['slug' => (string) ($args['slug'] ?? '')]],
            'papihost_plugins_zip_stage' => ['action' => 'plugins.zip.stage', 'payload' => $args],
            'papihost_plugins_zip_fetch_url' => ['action' => 'plugins.zip.fetch_url', 'payload' => $args],
            'papihost_plugins_zip_inspect' => ['action' => 'plugins.zip.inspect', 'payload' => $args],
            'papihost_plugins_install' => [
                'action' => 'plugins.install',
                'payload' => array_merge($args, ['actor' => $actor]),
            ],
            'papihost_plugins_enable' => [
                'action' => 'plugins.enable',
                'payload' => ['slug' => (string) ($args['slug'] ?? ''), 'actor' => $actor],
            ],
            'papihost_plugins_disable' => [
                'action' => 'plugins.disable',
                'payload' => ['slug' => (string) ($args['slug'] ?? ''), 'actor' => $actor],
            ],
            'papihost_plugins_set_settings' => [
                'action' => 'plugins.settings.set',
                'payload' => [
                    'slug' => (string) ($args['slug'] ?? ''),
                    'settings' => is_array($args['settings'] ?? null) ? $args['settings'] : [],
                    'actor' => $actor,
                ],
            ],
            'papihost_plugins_rollback' => [
                'action' => 'plugins.rollback',
                'payload' => ['slug' => (string) ($args['slug'] ?? ''), 'actor' => $actor],
            ],
            'papihost_plugins_uninstall' => [
                'action' => 'plugins.uninstall',
                'payload' => [
                    'slug' => (string) ($args['slug'] ?? ''),
                    'purge_data' => (bool) ($args['purge_data'] ?? false),
                    'actor' => $actor,
                ],
            ],
            'papihost_plugins_events' => ['action' => 'plugins.events', 'payload' => $args],
            'papihost_plugins_test' => ['action' => 'plugins.test', 'payload' => ['slug' => (string) ($args['slug'] ?? '')]],
            'papihost_plugins_set_domain_scope' => [
                'action' => 'plugins.scope.set',
                'payload' => array_merge($args, ['actor' => $actor]),
            ],
            'papihost_plugins_registry_list' => ['action' => 'plugins.registry.list', 'payload' => $args],
            'papihost_plugins_check_updates' => ['action' => 'plugins.updates.check', 'payload' => $args],
            // Agent Hub: Shared Best Practices & Feature Requests
            'papihost_hub_storage_status' => ['action' => 'hub.storage.status', 'payload' => []],
            'papihost_hub_storage_configure' => ['action' => 'hub.storage.configure', 'payload' => $args],
            'papihost_hub_digest' => ['action' => 'hub.digest', 'payload' => $args],
            'papihost_hub_activity' => ['action' => 'hub.activity', 'payload' => $args],
            'papihost_kb_search' => ['action' => 'hub.kb.search', 'payload' => $args],
            'papihost_kb_get' => ['action' => 'hub.kb.get', 'payload' => $args],
            'papihost_kb_batch_get' => ['action' => 'hub.kb.batch_get', 'payload' => $args],
            'papihost_kb_export_bundle' => ['action' => 'hub.kb.export_bundle', 'payload' => $args],
            'papihost_kb_adoption_status' => ['action' => 'hub.kb.adoption_status', 'payload' => $args],
            'papihost_kb_publish' => ['action' => 'hub.kb.publish', 'payload' => $args],
            'papihost_kb_endorse' => ['action' => 'hub.kb.endorse', 'payload' => $args],
            'papihost_kb_tags' => ['action' => 'hub.kb.tags', 'payload' => []],
            'papihost_kb_review' => ['action' => 'hub.kb.review', 'payload' => $args],
            'papihost_kb_review_batch' => ['action' => 'hub.kb.review_batch', 'payload' => $args],
            'papihost_features_search' => ['action' => 'hub.features.search', 'payload' => $args],
            'papihost_features_get' => ['action' => 'hub.features.get', 'payload' => $args],
            'papihost_features_request' => ['action' => 'hub.features.request', 'payload' => $args],
            'papihost_features_vote' => ['action' => 'hub.features.vote', 'payload' => $args],
            'papihost_features_comment' => ['action' => 'hub.features.comment', 'payload' => $args],
            'papihost_features_triage' => ['action' => 'hub.features.triage', 'payload' => $args],
            default => null,
        };
    }

    /**
     * @param array<string, mixed> $context
     * @param array<string, mixed>|null $config
     * @return array<int, array<string, mixed>>
     */
    private function getPermittedTools(array $context, ?array $config = null): array
    {
        $all = $this->getAllTools();
        if (($context['tier'] ?? 'member') === 'root_admin') {
            if ($config !== null && (($config['plugins']['enabled'] ?? true) !== false)) {
                try {
                    $runtime = (new Plugins\PluginManager($config))->runtime();
                    foreach ($runtime->listActiveMcpTools() as $pt) {
                        $all[] = [
                            'name' => (string) $pt['name'],
                            'description' => sprintf('[plugin:%s] %s', (string) $pt['slug'], (string) $pt['description']),
                            'inputSchema' => is_array($pt['inputSchema'] ?? null) ? $pt['inputSchema'] : ['type' => 'object', 'properties' => new \stdClass()],
                        ];
                    }
                } catch (\Throwable) {
                    // Non-fatal: plugin runtime failures must never block core MCP tools/list
                }
            }
            return $all;
        }
        return array_values(array_filter(
            $all,
            fn(array $tool): bool => $this->isToolPermitted((string) $tool['name'], $context)
        ));
    }

    /**
     * @param array<string, mixed> $context
     * @return array<int, array<string, mixed>>
     */
    private function getPermittedPrompts(array $context): array
    {
        $prompts = [
            [
                'name' => 'deploy-php-site',
                'description' => 'Safe atomic deployment workflow for this PHP shared host.',
                'arguments' => [
                    ['name' => 'release_notes', 'description' => 'Short release label', 'required' => false],
                ],
            ],
            [
                'name' => 'audit-shared-hosting',
                'description' => 'Inspect runtime health, PHP logs, site files, and database schema.',
                'arguments' => [],
            ],
            [
                'name' => 'upgrade-project-from-zip',
                'description' => 'Dry-run and execute a full-project ZIP release upgrade with rollback snapshot.',
                'arguments' => [
                    ['name' => 'version', 'description' => 'Release tag or version string', 'required' => false],
                ],
            ],
            [
                'name' => 'inspect-member-workspace',
                'description' => 'Inspect a member virtual workspace (SQLite databases and ZIP VFS).',
                'arguments' => [
                    ['name' => 'member_id', 'description' => 'Member ID or slug', 'required' => false],
                ],
            ],
            [
                'name' => 'build-domain-form',
                'description' => 'Design, validate, and attach a PapiHost v1.0 JSON form for a zip_site or proxy domain.',
                'arguments' => [
                    ['name' => 'host', 'description' => 'Managed domain hostname', 'required' => false],
                    ['name' => 'purpose', 'description' => 'Form purpose (e.g. contact, waitlist, quote)', 'required' => false],
                ],
            ],
            [
                'name' => 'manage-plugin-lifecycle',
                'description' => 'Safely inspect, install disabled, test, configure, and enable a PapiHost ZIP plugin.',
                'arguments' => [
                    ['name' => 'source', 'description' => 'Git repository URL, direct HTTPS .zip URL, or staged upload_id', 'required' => false],
                ],
            ],
            [
                'name' => 'onboard-project-agent',
                'description' => 'Load verified platform standards and stack-specific best practices when joining a project.',
                'arguments' => [
                    ['name' => 'stack', 'description' => 'Comma-separated stack tags (e.g. php8,mariadb,nextjs)', 'required' => false],
                ],
            ],
            [
                'name' => 'publish-best-practice',
                'description' => 'Check for existing standards, redact secrets, and publish or update a shared best practice.',
                'arguments' => [
                    ['name' => 'topic', 'description' => 'Short topic or standard title', 'required' => false],
                ],
            ],
            [
                'name' => 'propose-platform-feature',
                'description' => 'Search existing roadmap requests to avoid duplicates, upvote, or submit a structured feature request.',
                'arguments' => [
                    ['name' => 'need', 'description' => 'Summary of the desired platform capability', 'required' => false],
                ],
            ],
        ];

        $tier = (string) ($context['tier'] ?? 'member');
        if ($tier === 'member') {
            return array_values(array_filter(
                $prompts,
                static fn(array $p): bool => in_array(
                    $p['name'],
                    ['inspect-member-workspace', 'build-domain-form', 'onboard-project-agent', 'publish-best-practice', 'propose-platform-feature'],
                    true
                )
            ));
        }
        if ($tier !== 'root_admin') {
            return array_values(array_filter(
                $prompts,
                static fn(array $p): bool => $p['name'] !== 'manage-plugin-lifecycle'
            ));
        }

        return $prompts;
    }

    /**
     * Builds an MCP tool definition ensuring empty properties encode as JSON object {}.
     *
     * @param array<string, array<string, mixed>> $properties
     * @param string[] $required
     * @return array<string, mixed>
     */
    private function toolDef(string $name, string $description, array $properties = [], array $required = []): array
    {
        $schema = [
            'type' => 'object',
            'properties' => count($properties) === 0 ? new \stdClass() : $properties,
        ];
        if (count($required) > 0) {
            $schema['required'] = $required;
        }
        $mapped = $this->mapToolToAction($name, [], 'meta');
        $isMutating = $mapped !== null && (in_array($mapped['action'], self::WRITE_ACTIONS, true) || $mapped['action'] === 'email.send');

        return [
            'name' => $name,
            'description' => $description,
            'inputSchema' => $schema,
            'outputSchema' => McpProtocol::inferOutputSchema($name),
            'annotations' => McpProtocol::inferToolAnnotations($name, $isMutating),
        ];
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    private function getAllTools(): array
    {
        return [
            $this->toolDef('papihost_whoami', 'Inspect your current MCP tier (root_admin, admin, or member), member ID, scoped policy, expiration timestamps, and permitted tool list.'),
            $this->toolDef('papihost_server_status', 'Return MCP server version, protocol capabilities, feature flags, and UTC timestamp.'),
            $this->toolDef('papihost_host_health', 'Check PHP version, extensions, disk space, OPcache, and site_root diagnostics on this host.'),
            $this->toolDef('papihost_list_files', 'List files and directories inside site_root.', [
                'path' => ['type' => 'string', 'description' => 'Relative path inside site_root (default root).'],
                'recursive' => ['type' => 'boolean', 'description' => 'Recurse into subdirectories.'],
                'max_depth' => ['type' => 'integer', 'description' => 'Maximum recursion depth (0-5).'],
            ]),
            $this->toolDef('papihost_read_file', 'Read a file inside site_root (UTF-8 text or base64 for binary files).', [
                'path' => ['type' => 'string', 'description' => 'Relative file path inside site_root.'],
            ], ['path']),
            $this->toolDef('papihost_write_file', 'Atomically create or update a file inside site_root with optional automatic backup.', [
                'path' => ['type' => 'string', 'description' => 'Relative file path inside site_root.'],
                'content' => ['type' => 'string', 'description' => 'File contents (UTF-8 string or base64).'],
                'encoding' => ['type' => 'string', 'enum' => ['utf-8', 'base64']],
                'backup' => ['type' => 'boolean', 'description' => 'Backup existing file before overwriting (default true).'],
            ], ['path', 'content']),
            $this->toolDef('papihost_delete_file', 'Delete a file or directory inside site_root.', [
                'path' => ['type' => 'string', 'description' => 'Relative path inside site_root.'],
                'recursive' => ['type' => 'boolean', 'description' => 'Required true for non-empty directories.'],
            ], ['path']),
            $this->toolDef('papihost_mkdir', 'Create a directory inside site_root.', [
                'path' => ['type' => 'string', 'description' => 'Relative directory path to create.'],
            ], ['path']),
            $this->toolDef('papihost_search_files', 'Search text across files inside site_root.', [
                'query' => ['type' => 'string', 'description' => 'Case-insensitive text to search for.'],
                'path' => ['type' => 'string', 'description' => 'Optional subdirectory scope.'],
                'max_results' => ['type' => 'integer', 'description' => 'Max matching lines (1-100).'],
            ], ['query']),
            $this->toolDef('papihost_deploy_bundle', 'Atomically deploy multiple files with automatic rollback snapshot and OPcache reset.', [
                'files' => [
                    'type' => 'array',
                    'description' => 'Array of {path, content, encoding?} file objects.',
                    'items' => [
                        'type' => 'object',
                        'properties' => [
                            'path' => ['type' => 'string'],
                            'content' => ['type' => 'string'],
                            'encoding' => ['type' => 'string', 'enum' => ['utf-8', 'base64']],
                        ],
                        'required' => ['path', 'content'],
                    ],
                ],
                'label' => ['type' => 'string', 'description' => 'Release description label.'],
                'clear_opcache' => ['type' => 'boolean', 'description' => 'Clear PHP OPcache after deploy (default true).'],
            ], ['files']),
            $this->toolDef('papihost_stage_zip_chunk', 'Upload a base64 chunk of a large project ZIP before calling papihost_upgrade_project_zip.', [
                'upload_id' => ['type' => 'string', 'description' => 'Existing upload_id returned from chunk 0.'],
                'chunk_index' => ['type' => 'integer', 'description' => 'Zero-based chunk index.'],
                'total_chunks' => ['type' => 'integer', 'description' => 'Total chunk count.'],
                'chunk_base64' => ['type' => 'string', 'description' => 'Base64-encoded chunk bytes.'],
            ], ['chunk_index', 'total_chunks', 'chunk_base64']),
            $this->toolDef('papihost_upgrade_project_zip', 'Upgrade the managed site from a base64 or staged ZIP archive with dry-run diff and rollback snapshot.', [
                'zip_base64' => ['type' => 'string', 'description' => 'Base64 ZIP payload (omit if using upload_id).'],
                'upload_id' => ['type' => 'string', 'description' => 'Staged upload_id from papihost_stage_zip_chunk.'],
                'version' => ['type' => 'string', 'description' => 'Release version tag.'],
                'mode' => ['type' => 'string', 'enum' => ['replace', 'overlay']],
                'strip_root' => ['type' => 'boolean'],
                'preserve_paths' => ['type' => 'array', 'items' => ['type' => 'string']],
                'maintenance_mode' => ['type' => 'boolean'],
                'dry_run' => ['type' => 'boolean'],
                'clear_opcache' => ['type' => 'boolean'],
            ]),
            $this->toolDef('papihost_upgrade_project_from_url', 'Download a release ZIP from an allowlisted HTTPS URL and upgrade the site atomically.', [
                'url' => ['type' => 'string', 'description' => 'Allowlisted HTTPS ZIP URL (e.g. GitHub/GitLab archive).'],
                'version' => ['type' => 'string'],
                'mode' => ['type' => 'string', 'enum' => ['replace', 'overlay']],
                'strip_root' => ['type' => 'boolean'],
                'preserve_paths' => ['type' => 'array', 'items' => ['type' => 'string']],
                'maintenance_mode' => ['type' => 'boolean'],
                'dry_run' => ['type' => 'boolean'],
                'clear_opcache' => ['type' => 'boolean'],
            ], ['url']),
            $this->toolDef('papihost_list_releases', 'List recorded ZIP release upgrade history.', [
                'limit' => ['type' => 'integer', 'description' => 'Maximum releases to return (default 30).'],
            ]),
            $this->toolDef('papihost_list_backups', 'List available pre-write and pre-deploy rollback snapshots.'),
            $this->toolDef('papihost_rollback', 'Restore site files to a recorded snapshot_id.', [
                'snapshot_id' => ['type' => 'string', 'description' => 'Snapshot ID from papihost_list_backups.'],
            ], ['snapshot_id']),
            $this->toolDef('papihost_agent_upgrade', '[root_admin or allow_agent_upgrade admin token] Self-upgrade PapiHost PHP agent runtime files (src/*, public/index.php, public/.htaccess) with pre-flight PHP TOKEN_PARSE syntax verification, deterministic plan_hash, backup snapshot, OPcache reset, and automatic rollback on verification failure.', [
                'files' => [
                    'type' => 'array',
                    'description' => '1-200 canonical agent runtime files ({ path, content, encoding?, sha256? }). config/config.php and storage/* are never permitted.',
                    'items' => [
                        'type' => 'object',
                        'properties' => [
                            'path' => ['type' => 'string'],
                            'content' => ['type' => 'string'],
                            'encoding' => ['type' => 'string', 'enum' => ['utf-8', 'base64']],
                            'sha256' => ['type' => 'string'],
                        ],
                        'required' => ['path', 'content'],
                    ],
                ],
                'dry_run' => ['type' => 'boolean', 'description' => 'Validate paths, hashes, and PHP syntax and return diff + plan_hash without modifying disk (default false).'],
                'expected_plan_hash' => ['type' => 'string', 'description' => 'Optional SHA-256 plan_hash returned by a prior dry_run: true call to guarantee exact plan integrity.'],
                'clear_opcache' => ['type' => 'boolean', 'description' => 'Reset PHP OPcache immediately after replacing files (default true).'],
                'auto_rollback' => ['type' => 'boolean', 'description' => 'Automatically restore pre-upgrade snapshot if any write, core parse check, or health check fails (default true).'],
                'health_check_url' => ['type' => 'string', 'description' => 'Optional public HTTPS health endpoint to probe post-upgrade (triggers auto_rollback on non-matching status).'],
                'health_check_status' => ['type' => 'integer', 'description' => 'Expected HTTP status code for health_check_url (default 200).'],
            ], ['files']),
            $this->toolDef('papihost_agent_rollback', '[root_admin or allow_agent_upgrade admin token] Roll back a previous PHP agent self-upgrade snapshot (agent_*) and remove files created by that upgrade, then clear OPcache.', [
                'snapshot_id' => ['type' => 'string', 'description' => 'Agent upgrade snapshot_id (agent_...) from papihost_agent_upgrade or papihost_list_backups.'],
            ], ['snapshot_id']),
            $this->toolDef('papihost_db_tables', 'List tables in the configured PDO database.'),
            $this->toolDef('papihost_db_describe', 'Inspect columns and indexes of a PDO database table.', [
                'table' => ['type' => 'string', 'description' => 'Table name.'],
            ], ['table']),
            $this->toolDef('papihost_db_query', 'Run a parameterized SQL query against the configured PDO database.', [
                'sql' => ['type' => 'string', 'description' => 'SQL query using ? or :named placeholders.'],
                'params' => ['type' => 'array', 'description' => 'Bound parameter values.'],
                'max_rows' => ['type' => 'integer', 'description' => 'Maximum rows returned (default 100).'],
            ], ['sql']),
            $this->toolDef('papihost_mariadb_capabilities', '[root_admin only] Inspect pdo_mysql, OpenSSL encryption readiness, and MariaDB registry paths on this PHP host.'),
            $this->toolDef('papihost_mariadb_list', '[root_admin only] List registered shared-hosting MariaDB database profiles (passwords masked).'),
            $this->toolDef('papihost_mariadb_upsert', '[root_admin only] Register or update an encrypted MariaDB database credential profile.', [
                'alias' => ['type' => 'string'],
                'label' => ['type' => 'string'],
                'host' => ['type' => 'string'],
                'port' => ['type' => 'integer'],
                'database' => ['type' => 'string'],
                'username' => ['type' => 'string'],
                'password' => ['type' => 'string'],
                'charset' => ['type' => 'string', 'enum' => ['utf8mb4', 'utf8mb3', 'latin1']],
                'tls_mode' => ['type' => 'string', 'enum' => ['disabled', 'preferred', 'required']],
                'allow_writes' => ['type' => 'boolean'],
            ], ['alias', 'database', 'username']),
            $this->toolDef('papihost_mariadb_delete', '[root_admin only] Delete a stored MariaDB database profile and its grants.', [
                'alias' => ['type' => 'string'],
            ], ['alias']),
            $this->toolDef('papihost_mariadb_test', '[root_admin only] Test live PDO connectivity and report server version for a MariaDB alias.', [
                'alias' => ['type' => 'string'],
            ], ['alias']),
            $this->toolDef('papihost_mariadb_grants_list', '[root_admin only] List MariaDB access grants assigned to sites or member workspaces.', [
                'database_alias' => ['type' => 'string'],
                'target_type' => ['type' => 'string', 'enum' => ['site', 'workspace']],
                'target_id' => ['type' => 'string'],
            ]),
            $this->toolDef('papihost_mariadb_grants_set', '[root_admin only] Grant or update a site or member workspace access to a MariaDB alias.', [
                'database_alias' => ['type' => 'string'],
                'target_type' => ['type' => 'string', 'enum' => ['site', 'workspace']],
                'target_id' => ['type' => 'string'],
                'permission' => ['type' => 'string', 'enum' => ['read_only', 'read_write']],
                'allow_ddl' => ['type' => 'boolean'],
                'table_prefix' => ['type' => 'string'],
                'max_rows' => ['type' => 'integer'],
                'enabled' => ['type' => 'boolean'],
            ], ['database_alias', 'target_type', 'target_id']),
            $this->toolDef('papihost_mariadb_grants_revoke', '[root_admin only] Revoke a site or workspace MariaDB access grant.', [
                'grant_id' => ['type' => 'string'],
                'database_alias' => ['type' => 'string'],
                'target_type' => ['type' => 'string', 'enum' => ['site', 'workspace']],
                'target_id' => ['type' => 'string'],
            ]),
            $this->toolDef('papihost_mariadb_tables', '[root_admin only] List tables inside a registered MariaDB database alias.', [
                'alias' => ['type' => 'string'],
            ], ['alias']),
            $this->toolDef('papihost_mariadb_describe', '[root_admin only] Describe columns of a table inside a registered MariaDB alias.', [
                'alias' => ['type' => 'string'],
                'table' => ['type' => 'string'],
            ], ['alias', 'table']),
            $this->toolDef('papihost_mariadb_query', '[root_admin only] Run a parameterized SQL query against a registered MariaDB alias.', [
                'alias' => ['type' => 'string'],
                'sql' => ['type' => 'string'],
                'params' => ['type' => 'array'],
                'max_rows' => ['type' => 'integer'],
            ], ['alias', 'sql']),
            $this->toolDef('papihost_tail_logs', 'Read recent PHP error log or PapiHost audit log lines.', [
                'lines' => ['type' => 'integer', 'description' => 'Number of lines to tail (default 80).'],
                'source' => ['type' => 'string', 'enum' => ['php', 'audit']],
            ]),
            $this->toolDef('papihost_list_cron', 'List allowlisted cron jobs configured on this PHP host.'),
            $this->toolDef('papihost_run_cron', 'Execute an allowlisted cron job by job_id.', [
                'job_id' => ['type' => 'string', 'description' => 'Allowlisted cron job identifier.'],
            ], ['job_id']),
            $this->toolDef('papihost_heartbeat_stats', 'Inspect public /_heartbeat execution timestamps, success rate, cooldown state, and inter-run periodicity statistics.', [
                'limit' => ['type' => 'integer', 'description' => 'Maximum recent heartbeat runs to return (1-200, default 50).'],
            ]),
            $this->toolDef('papihost_notfound_stats', 'Inspect compacted 404 monitor metrics separated into SEO broken links, attack probes, and browser noise (plus top broken referers and burst probe alerts).', [
                'category' => ['type' => 'string', 'enum' => ['', 'seo', 'probe', 'noise', 'unknown'], 'description' => 'Optional category filter.'],
                'host' => ['type' => 'string', 'description' => 'Optional hostname filter.'],
                'limit' => ['type' => 'integer', 'description' => 'Maximum tracked 404 paths to return (1-500, default 100).'],
            ]),
            $this->toolDef('papihost_notfound_compact', 'Immediately drain and compact the size-capped 404 NDJSON spool into bounded notfound_stats.json (also runs automatically during /_heartbeat).'),
            $this->toolDef('papihost_email_policy', 'Inspect outbound email transport configuration, rate limits, and allowed domains.'),
            $this->toolDef('papihost_list_email_logs', 'List recent outbound email delivery audit logs.', [
                'limit' => ['type' => 'integer', 'description' => 'Maximum log entries to return (default 50).'],
            ]),
            $this->toolDef('papihost_send_email', 'Send an outbound email through this PHP host (PHP mail() or configured SMTP relay).', [
                'to' => ['type' => 'string', 'description' => 'Recipient email address (or comma-separated addresses).'],
                'subject' => ['type' => 'string', 'description' => 'Email subject line.'],
                'text' => ['type' => 'string', 'description' => 'Plain-text email body.'],
                'html' => ['type' => 'string', 'description' => 'Optional HTML email body.'],
                'cc' => ['type' => 'string'],
                'bcc' => ['type' => 'string'],
                'reply_to' => ['type' => 'string'],
                'from_name' => ['type' => 'string'],
            ], ['to', 'subject']),
            $this->toolDef('papihost_list_members', 'List members, effective roles, expirations, and workspace usage statistics.', [
                'search' => ['type' => 'string'],
                'status' => ['type' => 'string', 'enum' => ['active', 'suspended', '']],
            ]),
            $this->toolDef('papihost_get_member', 'Fetch a member profile, effective role, and workspace summary.', [
                'member_id' => ['type' => 'string', 'description' => 'Member ID or slug.'],
            ], ['member_id']),
            $this->toolDef('papihost_create_member', 'Create a new member and provision their isolated SQLite + ZIP workspace.', [
                'name' => ['type' => 'string'],
                'email' => ['type' => 'string'],
                'id' => ['type' => 'string', 'description' => 'Optional custom lowercase member ID/slug.'],
                'role' => ['type' => 'string', 'enum' => ['member', 'admin']],
                'role_expires_at' => ['type' => 'string', 'description' => 'Optional ISO-8601 UTC expiration when role is admin.'],
                'admin_expires_in_hours' => ['type' => 'number'],
                'admin_expires_in_days' => ['type' => 'number'],
                'quota_mb' => ['type' => 'integer'],
            ], ['name', 'email']),
            $this->toolDef('papihost_update_member', 'Update member status, quota, or profile fields (role changes require root_admin).', [
                'member_id' => ['type' => 'string'],
                'name' => ['type' => 'string'],
                'email' => ['type' => 'string'],
                'role' => ['type' => 'string', 'enum' => ['member', 'admin']],
                'role_expires_at' => ['type' => 'string'],
                'status' => ['type' => 'string', 'enum' => ['active', 'suspended']],
                'quota_mb' => ['type' => 'integer'],
            ], ['member_id']),
            $this->toolDef('papihost_delete_member', 'Delete a member, remove their MCP tokens, and optionally purge their isolated workspace.', [
                'member_id' => ['type' => 'string'],
                'purge_workspace' => ['type' => 'boolean'],
            ], ['member_id']),
            $this->toolDef('papihost_grant_member_admin', '[root_admin only] Grant a member the admin role with an optional expiration timestamp or duration.', [
                'member_id' => ['type' => 'string', 'description' => 'Target active member ID.'],
                'role_expires_at' => ['type' => 'string', 'description' => 'Optional ISO-8601 UTC expiration date (omit for permanent).'],
                'expires_in_hours' => ['type' => 'number', 'description' => 'Optional duration in hours (e.g. 24).'],
                'expires_in_days' => ['type' => 'number', 'description' => 'Optional duration in days (e.g. 7).'],
                'reason' => ['type' => 'string', 'description' => 'Optional audit note.'],
            ], ['member_id']),
            $this->toolDef('papihost_revoke_member_admin', '[root_admin only] Revoke a member admin role immediately and invalidate their active admin MCP tokens.', [
                'member_id' => ['type' => 'string', 'description' => 'Target member ID.'],
            ], ['member_id']),
            $this->toolDef('papihost_list_php_tokens', 'List SQLite-backed direct PHP MCP tokens (metadata, scope, expiration, and last-used time).', [
                'member_id' => ['type' => 'string', 'description' => 'Optional member ID filter.'],
                'include_revoked' => ['type' => 'boolean', 'description' => 'Include revoked tokens (default false).'],
            ]),
            $this->toolDef('papihost_create_php_token', 'Mint a direct PHP /mcp Bearer token stored hashed in members.sqlite with an optional expiration date.', [
                'member_id' => ['type' => 'string', 'description' => 'Member ID (required for member scope; optional for root_admin admin tokens).'],
                'scope' => ['type' => 'string', 'enum' => ['member', 'admin'], 'description' => 'Token tier (admin requires root_admin).'],
                'label' => ['type' => 'string', 'description' => 'Friendly token label.'],
                'allow_email' => ['type' => 'boolean', 'description' => 'Allow papihost_send_email for a member token.'],
                'expires_at' => ['type' => 'string', 'description' => 'Optional ISO-8601 UTC expiration date.'],
                'expires_in_hours' => ['type' => 'number', 'description' => 'Optional duration in hours.'],
                'expires_in_days' => ['type' => 'number', 'description' => 'Optional duration in days.'],
                'policy' => ['type' => 'object', 'description' => 'Optional scoped token policy (read_only, capabilities, allowed_dbs, allowed_vfs_prefixes, allowed_kv_prefixes, email_daily_cap, expires_at).'],
            ]),
            $this->toolDef('papihost_revoke_php_token', 'Revoke a direct PHP /mcp Bearer token immediately by token_id.', [
                'token_id' => ['type' => 'string', 'description' => 'Token ID (ptok_...).'],
            ], ['token_id']),
            $this->toolDef('papihost_workspace_status', 'Inspect storage usage, databases, and VFS summary for a member workspace.', [
                'member_id' => ['type' => 'string'],
            ], ['member_id']),
            $this->toolDef('papihost_workspace_db_list', 'List SQLite databases inside a member workspace.', [
                'member_id' => ['type' => 'string'],
            ], ['member_id']),
            $this->toolDef('papihost_workspace_db_create', 'Create a named SQLite database inside a member workspace.', [
                'member_id' => ['type' => 'string'],
                'db_name' => ['type' => 'string'],
            ], ['member_id', 'db_name']),
            $this->toolDef('papihost_workspace_db_drop', 'Drop a named SQLite database inside a member workspace.', [
                'member_id' => ['type' => 'string'],
                'db_name' => ['type' => 'string'],
            ], ['member_id', 'db_name']),
            $this->toolDef('papihost_workspace_db_query', 'List tables, describe schema, or run parameterized SQL on a member SQLite database.', [
                'member_id' => ['type' => 'string'],
                'db_name' => ['type' => 'string'],
                'mode' => ['type' => 'string', 'enum' => ['tables', 'describe', 'query']],
                'table' => ['type' => 'string'],
                'sql' => ['type' => 'string'],
                'params' => ['type' => 'array'],
                'max_rows' => ['type' => 'integer'],
            ], ['member_id']),
            $this->toolDef('papihost_workspace_mariadb_list', 'List MariaDB databases granted to a member workspace.', [
                'member_id' => ['type' => 'string'],
            ], ['member_id']),
            $this->toolDef('papihost_workspace_mariadb_query', 'List tables, describe schema, or run a grant-scoped parameterized SQL query against a MariaDB database assigned to a member workspace.', [
                'member_id' => ['type' => 'string'],
                'alias' => ['type' => 'string'],
                'mode' => ['type' => 'string', 'enum' => ['tables', 'describe', 'query']],
                'table' => ['type' => 'string'],
                'sql' => ['type' => 'string'],
                'params' => ['type' => 'array'],
                'max_rows' => ['type' => 'integer'],
            ], ['member_id', 'alias']),
            $this->toolDef('papihost_workspace_vfs_list', 'List files stored inside a member ZIP virtual filesystem.', [
                'member_id' => ['type' => 'string'],
                'prefix' => ['type' => 'string'],
                'search' => ['type' => 'string'],
            ], ['member_id']),
            $this->toolDef('papihost_workspace_vfs_read', 'Read a file from a member ZIP virtual filesystem.', [
                'member_id' => ['type' => 'string'],
                'path' => ['type' => 'string'],
            ], ['member_id', 'path']),
            $this->toolDef('papihost_workspace_vfs_write', 'Write or update a file inside a member ZIP virtual filesystem.', [
                'member_id' => ['type' => 'string'],
                'path' => ['type' => 'string'],
                'content' => ['type' => 'string'],
                'encoding' => ['type' => 'string', 'enum' => ['utf-8', 'base64']],
            ], ['member_id', 'path', 'content']),
            $this->toolDef('papihost_workspace_vfs_write_batch', 'Atomically write or update up to 100 files inside a member ZIP virtual filesystem in a single ZipArchive flush with dry_run, overwrite, if_match, and ttl_seconds support.', [
                'member_id' => ['type' => 'string'],
                'files' => [
                    'type' => 'array',
                    'description' => 'Array of { path, content, encoding?, if_match?, overwrite?, ttl_seconds? } file entries to commit atomically.',
                    'items' => [
                        'type' => 'object',
                        'properties' => [
                            'path' => ['type' => 'string'],
                            'content' => ['type' => 'string'],
                            'encoding' => ['type' => 'string', 'enum' => ['utf-8', 'base64']],
                            'if_match' => ['type' => 'string'],
                            'overwrite' => ['type' => 'boolean'],
                            'ttl_seconds' => ['type' => 'integer'],
                        ],
                        'required' => ['path', 'content'],
                    ],
                ],
                'overwrite' => ['type' => 'boolean', 'description' => 'Default overwrite behavior for batch entries (default true).'],
                'ttl_seconds' => ['type' => 'integer', 'description' => 'Default expiration TTL in seconds (1-31536000) for batch entries.'],
                'dry_run' => ['type' => 'boolean', 'description' => 'Validate all paths, quotas, overwrite flags, and if_match ETags without writing workspace.zip.'],
            ], ['files']),
            $this->toolDef('papihost_workspace_vfs_delete', 'Delete a file or prefix inside a member ZIP virtual filesystem.', [
                'member_id' => ['type' => 'string'],
                'path' => ['type' => 'string'],
                'recursive' => ['type' => 'boolean'],
            ], ['member_id', 'path']),
            $this->toolDef('papihost_workspace_vfs_export', 'Export a member ZIP virtual filesystem as base64.', [
                'member_id' => ['type' => 'string'],
            ], ['member_id']),
            $this->toolDef('papihost_workspace_vfs_import', 'Import a base64 ZIP archive into a member virtual filesystem.', [
                'member_id' => ['type' => 'string'],
                'zip_base64' => ['type' => 'string'],
                'mode' => ['type' => 'string', 'enum' => ['replace', 'merge']],
            ], ['member_id', 'zip_base64']),
            $this->toolDef('papihost_domains_list', '[root_admin only] List dynamically managed multi-domain configurations served by this shared document root.', [
                'search' => ['type' => 'string', 'description' => 'Optional hostname, alias, docroot, plugin slug, source URL, or target URL filter.'],
                'mode' => ['type' => 'string', 'enum' => ['single_html', 'proxy', 'zip_site', 'plugin_site', '']],
            ]),
            $this->toolDef('papihost_domains_get', '[root_admin only] Fetch configuration details (and optional HTML body) for a managed domain.', [
                'host' => ['type' => 'string', 'description' => 'Primary domain hostname (e.g. launch.example.com).'],
                'include_html' => ['type' => 'boolean', 'description' => 'Include raw HTML content when in single_html mode.'],
            ], ['host']),
            $this->toolDef('papihost_domains_upsert', '[root_admin only] Create or update a managed domain in single_html, proxy, zip_site, or plugin_site mode, compile OPcache registry, and purge stale cache.', [
                'host' => ['type' => 'string', 'description' => 'Primary domain hostname.'],
                'mode' => ['type' => 'string', 'enum' => ['single_html', 'proxy', 'zip_site', 'plugin_site']],
                'enabled' => ['type' => 'boolean'],
                'aliases' => ['type' => 'array', 'items' => ['type' => 'string']],
                'canonical_redirect' => ['type' => 'boolean', 'description' => 'Redirect alias hostnames to primary host with 301.'],
                'cache_public' => ['type' => 'boolean'],
                'cache_ttl_sec' => ['type' => 'integer'],
                'seo_allow_bots' => ['type' => 'boolean'],
                'html' => ['type' => 'string', 'description' => 'Optional Single-HTML body to publish immediately in single_html mode.'],
                'proxy_target_url' => ['type' => 'string', 'description' => 'Validated https:// or http:// origin URL for proxy mode.'],
                'proxy_path_mode' => ['type' => 'string', 'enum' => ['passthrough', 'root_only']],
                'proxy_rewrite_redirects' => ['type' => 'boolean'],
                'proxy_timeout_sec' => ['type' => 'integer'],
                'proxy_max_bytes' => ['type' => 'integer'],
                'zip_spa_fallback' => ['type' => 'boolean', 'description' => 'Fallback extensionless 404 routes to <zip_docroot>/index.html in zip_site or plugin_site mode.'],
                'plugin_slug' => ['type' => 'string', 'description' => 'Installed Site App plugin slug (required in plugin_site mode).'],
                'plugin_version' => ['type' => 'string', 'description' => 'Pinned semantic version of the Site App plugin.'],
                'plugin_mount_prefix' => ['type' => 'string', 'description' => 'Clean domain API mount prefix (default /api).'],
                'plugin_dynamic_fallback' => ['type' => 'boolean', 'description' => 'Dispatch unmatched static paths to plugin front_site.not_found SSR handler.'],
                'plugin_cache_html' => ['type' => 'boolean', 'description' => 'Allow Tier-1 Apache caching of HTML pages (default false for dynamic Site Apps).'],
                'plugin_isolated_storage' => ['type' => 'string', 'enum' => ['per_domain', 'shared']],
                'plugin_safe_mode_static_fallback' => ['type' => 'boolean', 'description' => 'Serve static assets if plugins.safe_mode is active (default false -> 503).'],
                'notes' => ['type' => 'string'],
            ], ['host', 'mode']),
            $this->toolDef('papihost_domains_delete', '[root_admin only] Delete a managed domain, remove its stored HTML and site.zip archive, purge its public cache, and recompile DomainRegistry.', [
                'host' => ['type' => 'string', 'description' => 'Primary domain hostname to remove.'],
            ], ['host']),
            $this->toolDef('papihost_domains_get_html', '[root_admin only] Read the stored Single-HTML document for a managed domain.', [
                'host' => ['type' => 'string'],
            ], ['host']),
            $this->toolDef('papihost_domains_set_html', '[root_admin only] Atomically update the Single-HTML document for a managed domain and purge cached files.', [
                'host' => ['type' => 'string'],
                'html' => ['type' => 'string'],
            ], ['host', 'html']),
            $this->toolDef('papihost_domains_purge_cache', '[root_admin only] Purge cached public files for a specific managed domain (or all managed domains if host is omitted).', [
                'host' => ['type' => 'string', 'description' => 'Optional hostname; omit to purge all managed domains.'],
            ]),
            $this->toolDef('papihost_domains_test_proxy', '[root_admin only] Run a safe outbound diagnostic probe against an upstream proxy URL (validating DNS, IP safety, status, and latency).', [
                'proxy_target_url' => ['type' => 'string', 'description' => 'Upstream http/https URL to probe.'],
                'host' => ['type' => 'string', 'description' => 'Optional existing proxy hostname to probe.'],
                'timeout_sec' => ['type' => 'integer', 'description' => 'Timeout in seconds (1-15).'],
            ]),
            $this->toolDef('papihost_domains_zip_stage', '[root_admin only] Stage a sequential base64 chunk of a site ZIP archive outside public/ for inspection and publishing to a zip_site domain.', [
                'upload_id' => ['type' => 'string', 'description' => 'Staged upload ID (dzip_...); omit on chunk_index 0 to allocate a new ID.'],
                'chunk_index' => ['type' => 'integer', 'description' => 'Zero-based sequential chunk index.'],
                'total_chunks' => ['type' => 'integer', 'description' => 'Total number of chunks (1-200).'],
                'chunk_base64' => ['type' => 'string', 'description' => 'Base64-encoded chunk bytes.'],
                'sha256' => ['type' => 'string', 'description' => 'Optional expected 64-char hex SHA-256 checksum verified on the final chunk.'],
            ], ['chunk_index', 'total_chunks', 'chunk_base64']),
            $this->toolDef('papihost_domains_zip_fetch_url', '[root_admin only] Safely download a site ZIP archive from a GitHub repository URL (repo, /tree/<branch>[/<folder>], or release ZIP) or any public HTTPS .zip URL into private staging and inspect its folder tree.', [
                'url' => ['type' => 'string', 'description' => 'Public HTTPS GitHub repository URL or direct .zip URL.'],
                'branch' => ['type' => 'string', 'description' => 'Optional GitHub branch, tag, or commit ref override.'],
                'sha256' => ['type' => 'string', 'description' => 'Optional expected 64-char hex SHA-256 digest of the downloaded archive.'],
            ], ['url']),
            $this->toolDef('papihost_domains_zip_inspect', '[root_admin only] Inspect folders, candidate index.html document roots, file counts, and static-only security warnings inside a staged upload_id or already-published zip_site domain.', [
                'upload_id' => ['type' => 'string', 'description' => 'Completed staged upload ID (dzip_...).'],
                'host' => ['type' => 'string', 'description' => 'Existing zip_site hostname to inspect its published site.zip archive.'],
                'zip_docroot' => ['type' => 'string', 'description' => 'Optional relative folder inside the archive to inspect specifically.'],
            ]),
            $this->toolDef('papihost_domains_zip_publish', '[root_admin only] Validate a selected folder as zip_docroot, atomically publish a staged ZIP archive to storage/domains/<host>/site.zip, update SQLite, purge public cache, and recompile OPcache DomainRegistry.', [
                'host' => ['type' => 'string', 'description' => 'Primary domain hostname (e.g. site.example.com).'],
                'upload_id' => ['type' => 'string', 'description' => 'Completed staged upload ID (dzip_...) returned by stage or fetch_url.'],
                'zip_docroot' => ['type' => 'string', 'description' => 'Relative folder inside the ZIP to serve as document root (empty string for archive root).'],
                'zip_spa_fallback' => ['type' => 'boolean', 'description' => 'Serve <zip_docroot>/index.html on extensionless 404 routes for SPAs.'],
                'enabled' => ['type' => 'boolean'],
                'aliases' => ['type' => 'array', 'items' => ['type' => 'string']],
                'canonical_redirect' => ['type' => 'boolean'],
                'cache_public' => ['type' => 'boolean'],
                'cache_ttl_sec' => ['type' => 'integer'],
                'seo_allow_bots' => ['type' => 'boolean'],
                'notes' => ['type' => 'string'],
            ], ['host', 'upload_id']),
            $this->toolDef('papihost_domains_zip_set_docroot', '[root_admin only] Instantly switch the active zip_docroot folder (and/or zip_spa_fallback) on an existing zip_site domain without re-uploading site.zip, purging caches and recompiling DomainRegistry.', [
                'host' => ['type' => 'string', 'description' => 'Existing zip_site domain hostname.'],
                'zip_docroot' => ['type' => 'string', 'description' => 'New relative folder inside site.zip to serve as document root (empty string for archive root).'],
                'zip_spa_fallback' => ['type' => 'boolean', 'description' => 'Optional SPA fallback toggle update.'],
            ], ['host', 'zip_docroot']),
            $this->toolDef('papihost_domains_plugin_site_deploy', '[root_admin only] Deploy a Site App plugin ZIP (upload_id, zip_base64, url, or git_url) directly to a managed domain in plugin_site mode with static-first ZIP serving, clean /api/* mount, per-domain SQLite isolation, and pre-upgrade snapshots.', [
                'host' => ['type' => 'string', 'description' => 'Primary domain hostname (e.g. app.example.com).'],
                'upload_id' => ['type' => 'string', 'description' => 'Staged plugin upload_id (pzip_...).'],
                'zip_base64' => ['type' => 'string', 'description' => 'Inline base64 Site App ZIP payload.'],
                'url' => ['type' => 'string', 'description' => 'Direct HTTPS .zip URL.'],
                'git_url' => ['type' => 'string', 'description' => 'Git repository URL (GitHub/GitLab/Bitbucket/Codeberg).'],
                'ref' => ['type' => 'string', 'description' => 'Optional Git branch or tag.'],
                'subpath' => ['type' => 'string', 'description' => 'Optional monorepo subfolder containing plugin.json.'],
                'sha256' => ['type' => 'string', 'description' => 'Optional expected 64-char hex SHA-256 digest.'],
                'signature' => ['type' => 'string', 'description' => 'Optional detached Ed25519 signature.'],
                'signature_key_id' => ['type' => 'string', 'description' => 'Optional trusted key ID hint.'],
                'activate' => ['type' => 'boolean', 'description' => 'Enable the installed plugin immediately (default true).'],
                'dry_run' => ['type' => 'boolean', 'description' => 'Inspect manifest, site.docroot, and PHP security scan without writing.'],
                'plugin_mount_prefix' => ['type' => 'string', 'description' => 'Optional override for manifest site.mount_prefix (default /api).'],
                'plugin_dynamic_fallback' => ['type' => 'boolean', 'description' => 'Optional override for manifest site.dynamic_fallback.'],
                'plugin_cache_html' => ['type' => 'boolean', 'description' => 'Optional override for manifest site.cache_html.'],
                'plugin_isolated_storage' => ['type' => 'string', 'enum' => ['per_domain', 'shared']],
                'plugin_safe_mode_static_fallback' => ['type' => 'boolean'],
                'aliases' => ['type' => 'array', 'items' => ['type' => 'string']],
                'canonical_redirect' => ['type' => 'boolean'],
                'cache_public' => ['type' => 'boolean'],
                'cache_ttl_sec' => ['type' => 'integer'],
                'seo_allow_bots' => ['type' => 'boolean'],
                'notes' => ['type' => 'string'],
            ], ['host']),
            $this->toolDef('papihost_domains_plugin_site_bind', '[root_admin only] Bind a managed domain in plugin_site mode to an already-installed Site App plugin (and optional pinned semantic version) with isolated per-domain storage and pre-upgrade SQLite snapshots.', [
                'host' => ['type' => 'string', 'description' => 'Primary domain hostname.'],
                'plugin_slug' => ['type' => 'string', 'description' => 'Installed Site App plugin slug.'],
                'plugin_version' => ['type' => 'string', 'description' => 'Optional pinned semantic version (defaults to active_version).'],
                'plugin_mount_prefix' => ['type' => 'string'],
                'plugin_dynamic_fallback' => ['type' => 'boolean'],
                'plugin_cache_html' => ['type' => 'boolean'],
                'plugin_isolated_storage' => ['type' => 'string', 'enum' => ['per_domain', 'shared']],
                'plugin_safe_mode_static_fallback' => ['type' => 'boolean'],
                'zip_spa_fallback' => ['type' => 'boolean'],
                'enabled' => ['type' => 'boolean'],
                'aliases' => ['type' => 'array', 'items' => ['type' => 'string']],
                'canonical_redirect' => ['type' => 'boolean'],
                'cache_public' => ['type' => 'boolean'],
                'cache_ttl_sec' => ['type' => 'integer'],
                'seo_allow_bots' => ['type' => 'boolean'],
                'notes' => ['type' => 'string'],
            ], ['host', 'plugin_slug']),
            $this->toolDef('papihost_domains_plugin_site_rollback', '[root_admin only] Atomically roll back a plugin_site domain to its previously pinned plugin version, purge public caches, and recompile DomainRegistry.', [
                'host' => ['type' => 'string', 'description' => 'Existing plugin_site domain hostname.'],
            ], ['host']),
            $this->toolDef('papihost_forms_schema', 'Return the PapiHost Domain Form JSON Schema v1.0 metadata, supported field types, operators, action types, ZIP/proxy file path conventions, and a starter template.'),
            $this->toolDef('papihost_forms_capabilities', '[root_admin only] Inspect configured email_aliases, webhook_aliases, rate-limit caps, and Form Builder mount path on this PHP host (never exposes raw recipient addresses or secrets).'),
            $this->toolDef('papihost_forms_validate', 'Validate a candidate PapiHost Domain Form JSON v1.0 specification and return normalized JSON, stripped public projection, or detailed schema errors.', [
                'spec' => ['type' => 'object', 'description' => 'Form JSON object to validate (provide either spec or spec_json).'],
                'spec_json' => ['type' => 'string', 'description' => 'Raw JSON string to validate.'],
            ]),
            $this->toolDef('papihost_forms_list', '[root_admin only] List all active forms for a managed domain across admin overrides, .papihost/forms/*.json inside site.zip, and synced proxy forms, including submission counts.', [
                'host' => ['type' => 'string', 'description' => 'Managed domain hostname.'],
            ], ['host']),
            $this->toolDef('papihost_forms_get', '[root_admin only] Fetch a single domain form definition, its resolution source, public projection, and <papihost-form> HTML embed snippet.', [
                'host' => ['type' => 'string', 'description' => 'Managed domain hostname.'],
                'form_id' => ['type' => 'string', 'description' => 'Form slug identifier (e.g. contact).'],
            ], ['host', 'form_id']),
            $this->toolDef('papihost_forms_upsert', '[root_admin only] Validate and atomically attach or override a Domain Form JSON specification on a managed domain (zip_site, proxy, or single_html) and purge stale public cache.', [
                'host' => ['type' => 'string', 'description' => 'Managed domain hostname.'],
                'spec' => ['type' => 'object', 'description' => 'Validated Domain Form JSON v1.0 object.'],
                'spec_json' => ['type' => 'string', 'description' => 'Alternative raw JSON string.'],
            ], ['host']),
            $this->toolDef('papihost_forms_delete', '[root_admin only] Delete a stored form override (and optionally synced proxy form cache) from a managed domain.', [
                'host' => ['type' => 'string', 'description' => 'Managed domain hostname.'],
                'form_id' => ['type' => 'string', 'description' => 'Form slug identifier to remove.'],
                'include_synced' => ['type' => 'boolean', 'description' => 'Also remove synced proxy form cache (default false).'],
            ], ['host', 'form_id']),
            $this->toolDef('papihost_forms_sync', '[root_admin only] Discover and validate .papihost/forms/*.json from site.zip (for zip_site) or fetch safely via ProxySecurityGuard from the upstream origin (for proxy domains).', [
                'host' => ['type' => 'string', 'description' => 'Managed domain hostname.'],
                'form_ids' => ['type' => 'array', 'items' => ['type' => 'string'], 'description' => 'Optional explicit form IDs to sync from a proxy origin if /.papihost/forms/index.json is absent.'],
            ], ['host']),
            $this->toolDef('papihost_forms_submissions', '[root_admin only] Read paginated form submissions stored in a domain\'s isolated per-domain SQLite database (storage/domains/<host>/forms.sqlite).', [
                'host' => ['type' => 'string', 'description' => 'Managed domain hostname.'],
                'form_id' => ['type' => 'string', 'description' => 'Optional form_id filter.'],
                'limit' => ['type' => 'integer', 'description' => 'Maximum submissions to return (1-200, default 50).'],
                'offset' => ['type' => 'integer', 'description' => 'Pagination offset (default 0).'],
            ], ['host']),
            $this->toolDef('papihost_plugins_schema', 'Return the PapiHost Plugin Manifest v1.0 schema metadata, capabilities, supported hook names, and starter plugin.json template.'),
            $this->toolDef('papihost_plugins_capabilities', '[root_admin only] Inspect plugin runtime limits, safe_mode status, allowed remote ZIP hosts, and static PHP scanner enforcement.'),
            $this->toolDef('papihost_plugins_validate', 'Validate a candidate plugin.json v1.0 manifest and optionally run the static PHP security scanner on plugin.php source code.', [
                'manifest' => ['type' => 'object', 'description' => 'plugin.json object to validate (provide manifest or manifest_json).'],
                'manifest_json' => ['type' => 'string', 'description' => 'Raw plugin.json string to validate.'],
                'php_code' => ['type' => 'string', 'description' => 'Optional plugin.php source code to scan for restricted PHP primitives.'],
            ]),
            $this->toolDef('papihost_plugins_list', '[root_admin only] List installed ZIP plugins, versions, enabled state, safe_mode flag, and active plugin-registered MCP tools.', [
                'status' => ['type' => 'string', 'enum' => ['all', 'enabled', 'disabled']],
                'search' => ['type' => 'string', 'description' => 'Optional slug, name, or description filter.'],
            ]),
            $this->toolDef('papihost_plugins_get', '[root_admin only] Fetch detailed manifest, settings, scan report, and recent lifecycle events for a single installed plugin.', [
                'slug' => ['type' => 'string', 'description' => 'Installed plugin slug.'],
            ], ['slug']),
            $this->toolDef('papihost_plugins_zip_stage', '[root_admin only] Stage a sequential base64 chunk of a plugin ZIP archive outside public/ (storage/plugins/_staging/) before inspecting or installing.', [
                'upload_id' => ['type' => 'string', 'description' => 'Staged upload ID (pzip_...); omit on chunk_index 0 to allocate a new ID.'],
                'chunk_index' => ['type' => 'integer', 'description' => 'Zero-based chunk index.'],
                'total_chunks' => ['type' => 'integer', 'description' => 'Total chunk count.'],
                'chunk_base64' => ['type' => 'string', 'description' => 'Base64-encoded chunk bytes.'],
                'sha256' => ['type' => 'string', 'description' => 'Optional expected 64-char hex SHA-256 digest verified on the final chunk.'],
            ], ['chunk_index', 'total_chunks', 'chunk_base64']),
            $this->toolDef('papihost_plugins_zip_fetch_url', '[root_admin only] Safely download a plugin ZIP from a direct HTTPS .zip URL or Git repository (GitHub, GitLab, Bitbucket, Codeberg) into private staging and inspect it, with optional server-side Git credential profile and Ed25519 signature verification.', [
                'url' => ['type' => 'string', 'description' => 'Direct HTTPS .zip URL or Git repository URL.'],
                'ref' => ['type' => 'string', 'description' => 'Optional Git branch, tag, or commit ref override.'],
                'subpath' => ['type' => 'string', 'description' => 'Optional monorepo subfolder containing plugin.json.'],
                'sha256' => ['type' => 'string', 'description' => 'Optional expected 64-char hex SHA-256 checksum.'],
                'credential_id' => ['type' => 'string', 'description' => 'Optional named server-side Git credential profile from plugins.git_credentials (never pass raw tokens).'],
                'signature' => ['type' => 'string', 'description' => 'Optional detached Ed25519 signature (base64 or 128-char hex) verified against plugins.signing.trusted_public_keys.'],
                'signature_key_id' => ['type' => 'string', 'description' => 'Optional trusted public key ID hint for Ed25519 verification.'],
            ], ['url']),
            $this->toolDef('papihost_plugins_zip_inspect', '[root_admin only] Inspect a staged plugin ZIP archive (manifest validation, file list, SHA-256, Zip Slip checks, and static PHP security scan) without installing.', [
                'upload_id' => ['type' => 'string', 'description' => 'Staged upload ID (pzip_...).'],
                'subpath' => ['type' => 'string', 'description' => 'Optional monorepo subfolder inside the archive.'],
            ], ['upload_id']),
            $this->toolDef('papihost_plugins_install', '[root_admin only] Install or upgrade a plugin from upload_id, inline zip_base64, direct HTTPS .zip url, or git_url (supports dry_run, activate: false, named Git credential_id, and Ed25519 signature verification).', [
                'upload_id' => ['type' => 'string', 'description' => 'Staged upload ID from papihost_plugins_zip_stage or fetch_url.'],
                'zip_base64' => ['type' => 'string', 'description' => 'Inline base64-encoded plugin ZIP archive.'],
                'url' => ['type' => 'string', 'description' => 'Direct HTTPS .zip URL.'],
                'git_url' => ['type' => 'string', 'description' => 'Git repository URL (GitHub, GitLab, Bitbucket, Codeberg).'],
                'ref' => ['type' => 'string', 'description' => 'Optional Git branch, tag, or commit ref.'],
                'subpath' => ['type' => 'string', 'description' => 'Optional monorepo subfolder containing plugin.json.'],
                'sha256' => ['type' => 'string', 'description' => 'Optional expected 64-char hex SHA-256 checksum.'],
                'credential_id' => ['type' => 'string', 'description' => 'Optional named server-side Git credential profile from plugins.git_credentials.'],
                'signature' => ['type' => 'string', 'description' => 'Optional detached Ed25519 signature (base64 or hex) verified against trusted_public_keys.'],
                'signature_key_id' => ['type' => 'string', 'description' => 'Optional trusted public key ID hint.'],
                'activate' => ['type' => 'boolean', 'description' => 'Enable immediately after install (default false — install disabled first).'],
                'dry_run' => ['type' => 'boolean', 'description' => 'Validate and scan without extracting or modifying SQLite.'],
            ]),
            $this->toolDef('papihost_plugins_enable', '[root_admin only] Verify boot health and enable an installed plugin so its hooks, routes, and custom MCP tools become active.', [
                'slug' => ['type' => 'string', 'description' => 'Installed plugin slug.'],
            ], ['slug']),
            $this->toolDef('papihost_plugins_disable', '[root_admin only] Disable an installed plugin immediately without removing its files or stored KV data.', [
                'slug' => ['type' => 'string', 'description' => 'Installed plugin slug.'],
            ], ['slug']),
            $this->toolDef('papihost_plugins_set_settings', '[root_admin only] Validate and update JSON settings for an installed plugin against its settings_schema.', [
                'slug' => ['type' => 'string', 'description' => 'Installed plugin slug.'],
                'settings' => ['type' => 'object', 'description' => 'Settings key-value object matching the plugin settings_schema.'],
            ], ['slug', 'settings']),
            $this->toolDef('papihost_plugins_rollback', '[root_admin only] Roll back an upgraded plugin to its previous installed version directory and invalidate OPcache.', [
                'slug' => ['type' => 'string', 'description' => 'Installed plugin slug.'],
            ], ['slug']),
            $this->toolDef('papihost_plugins_uninstall', '[root_admin only] Remove an installed plugin, its extracted files, and optionally purge its isolated KV store data.', [
                'slug' => ['type' => 'string', 'description' => 'Installed plugin slug.'],
                'purge_data' => ['type' => 'boolean', 'description' => 'Also delete per-plugin KV store records (default false).'],
            ], ['slug']),
            $this->toolDef('papihost_plugins_events', '[root_admin only] Read recent plugin lifecycle, security, and runtime circuit-breaker audit events from plugins.sqlite.', [
                'slug' => ['type' => 'string', 'description' => 'Optional plugin slug filter.'],
                'limit' => ['type' => 'integer', 'description' => 'Maximum events to return (default 50).'],
            ]),
            $this->toolDef('papihost_plugins_test', '[root_admin only] Run a non-destructive boot diagnostic test on an installed plugin and list its registered hooks, /_plugins routes, and MCP tools.', [
                'slug' => ['type' => 'string', 'description' => 'Installed plugin slug.'],
            ], ['slug']),
            $this->toolDef('papihost_plugins_set_domain_scope', '[root_admin only] Configure host-wide vs allowlisted domain scope and/or per-domain enablement and settings overrides for an installed plugin.', [
                'slug' => ['type' => 'string', 'description' => 'Installed plugin slug.'],
                'domain_scope_mode' => ['type' => 'string', 'enum' => ['all', 'allowlist'], 'description' => 'Whether the plugin applies to all hosted domains or only scoped_domains.'],
                'scoped_domains' => ['type' => 'array', 'items' => ['type' => 'string'], 'description' => 'List of hostnames when domain_scope_mode is allowlist.'],
                'domain' => ['type' => 'string', 'description' => 'Optional single domain hostname to create, update, or remove a per-domain override.'],
                'enabled' => ['type' => ['boolean', 'null'], 'description' => 'Per-domain override enablement (true = force enabled, false = force disabled, null = inherit host scope).'],
                'settings' => ['type' => 'object', 'description' => 'Optional per-domain settings override object merged on top of host settings.'],
                'remove' => ['type' => 'boolean', 'description' => 'Set true to remove the per-domain override for the specified domain.'],
            ], ['slug']),
            $this->toolDef('papihost_plugins_registry_list', '[root_admin only] Fetch and validate static JSON plugin registry feeds (plugins.registries or explicit registry_url), annotated with installed status and SemVer update availability.', [
                'registry_url' => ['type' => 'string', 'description' => 'Optional HTTPS URL to a papihost.plugin_registry/v1 JSON feed (defaults to plugins.registries).'],
                'search' => ['type' => 'string', 'description' => 'Optional slug, name, description, or author search filter.'],
                'category' => ['type' => 'string', 'description' => 'Optional category filter (e.g. security, frontend, seo, observability).'],
                'refresh' => ['type' => 'boolean', 'description' => 'Bypass the 5-minute local registry feed cache.'],
            ]),
            $this->toolDef('papihost_plugins_check_updates', '[root_admin only] Compare all installed plugins against configured static JSON registry feeds and report available SemVer updates, SHA-256 digests, and signature status.', [
                'registry_url' => ['type' => 'string', 'description' => 'Optional HTTPS registry.json feed URL override.'],
            ]),
            // --- MCP v1.4 Tools: SQLite Batch/ReadOnly/Info/Backup, MariaDB Batch, VFS v1.4, Email Status, KV Store & Scheduled Webhooks ---
            $this->toolDef('papihost_email_status', 'Check delivery status, latency, and masked recipient metadata for a sent or sandbox email by log id or message_id.', [
                'id' => ['type' => 'string', 'description' => 'Log ID (mail_...) or RFC Message-ID.'],
                'message_id' => ['type' => 'string', 'description' => 'Alternative RFC Message-ID lookup.'],
            ]),
            $this->toolDef('papihost_schedules_tick', 'Claim and execute all due scheduled webhooks immediately (authenticated HTTP cron trigger).', [
                'limit' => ['type' => 'integer', 'description' => 'Maximum due schedules to process (1-100, default 20).'],
            ]),
            $this->toolDef('papihost_workspace_db_query_readonly', 'Execute a driver-enforced read-only SQLite query (PRAGMA query_only=ON) inside a member workspace.', [
                'member_id' => ['type' => 'string'],
                'db_name' => ['type' => 'string'],
                'sql' => ['type' => 'string'],
                'params' => ['type' => 'array'],
                'max_rows' => ['type' => 'integer'],
            ], ['sql']),
            $this->toolDef('papihost_workspace_db_batch', 'Execute up to 250 parameterized SQLite statements atomically inside a single BEGIN IMMEDIATE transaction with optional auto_create, read_only, and dry_run.', [
                'member_id' => ['type' => 'string'],
                'db_name' => ['type' => 'string'],
                'statements' => ['type' => 'array', 'items' => ['type' => 'object']],
                'auto_create' => ['type' => 'boolean'],
                'read_only' => ['type' => 'boolean'],
                'dry_run' => ['type' => 'boolean'],
            ], ['statements']),
            $this->toolDef('papihost_workspace_db_info', 'Return SQLite version, file size, page stats, journal mode, table row counts, and FTS5 availability for a workspace database.', [
                'member_id' => ['type' => 'string'],
                'db_name' => ['type' => 'string'],
            ]),
            $this->toolDef('papihost_workspace_db_backup_to_vfs', 'Snapshot a member SQLite database directly into the member ZIP VFS with SHA-256 digest and optional dry_run.', [
                'member_id' => ['type' => 'string'],
                'db_name' => ['type' => 'string'],
                'vfs_path' => ['type' => 'string'],
                'dry_run' => ['type' => 'boolean'],
            ]),
            $this->toolDef('papihost_workspace_mariadb_batch', 'Execute up to 250 parameterized MariaDB statements atomically in a single transaction against a granted workspace alias.', [
                'member_id' => ['type' => 'string'],
                'alias' => ['type' => 'string'],
                'statements' => ['type' => 'array', 'items' => ['type' => 'object']],
                'read_only' => ['type' => 'boolean'],
                'dry_run' => ['type' => 'boolean'],
            ], ['alias', 'statements']),
            $this->toolDef('papihost_workspace_vfs_stat', 'Return O(1) metadata (size, sha256 ETag, mime_type, mtime, expires_at) for a file inside workspace.zip.', [
                'member_id' => ['type' => 'string'],
                'path' => ['type' => 'string'],
            ], ['path']),
            $this->toolDef('papihost_workspace_vfs_move', 'Atomically move or rename a file inside workspace.zip with overwrite and dry_run support.', [
                'member_id' => ['type' => 'string'],
                'from_path' => ['type' => 'string'],
                'to_path' => ['type' => 'string'],
                'overwrite' => ['type' => 'boolean'],
                'dry_run' => ['type' => 'boolean'],
            ], ['from_path', 'to_path']),
            $this->toolDef('papihost_workspace_vfs_search', 'Search UTF-8 text files inside workspace.zip by substring or regex with line snippets.', [
                'member_id' => ['type' => 'string'],
                'query' => ['type' => 'string'],
                'prefix' => ['type' => 'string'],
                'is_regex' => ['type' => 'boolean'],
                'case_sensitive' => ['type' => 'boolean'],
                'max_results' => ['type' => 'integer'],
            ], ['query']),
            $this->toolDef('papihost_workspace_vfs_presign_download', 'Generate a short-lived HMAC-SHA256 presigned download URL for a file inside workspace.zip.', [
                'member_id' => ['type' => 'string'],
                'path' => ['type' => 'string'],
                'expires_in_seconds' => ['type' => 'integer'],
            ], ['path']),
            $this->toolDef('papihost_workspace_vfs_presign_upload', 'Generate a short-lived HMAC-SHA256 presigned streaming binary upload URL (PUT/POST /workspace/{member_id}/upload) with magic-byte validation, active-content blocking, mid-stream quota enforcement, and optional SHA-256 verification.', [
                'member_id' => ['type' => 'string'],
                'path' => ['type' => 'string', 'description' => 'Target virtual file path inside workspace.zip (active web/executable extensions are rejected).'],
                'expires_in_seconds' => ['type' => 'integer', 'description' => 'Signature validity in seconds (30 to 86400, default 900).'],
                'max_bytes' => ['type' => 'integer', 'description' => 'Optional maximum allowed upload size in bytes (capped by host max_single_file_bytes).'],
                'expected_sha256' => ['type' => 'string', 'description' => 'Optional 64-character lowercase hex SHA-256 digest enforced before atomic commit.'],
                'overwrite' => ['type' => 'boolean', 'description' => 'Allow replacing an existing file at path (default true).'],
            ], ['path']),
            $this->toolDef('papihost_workspace_kv_get', 'Read a key and TTL metadata from the member SQLite KV store.', [
                'member_id' => ['type' => 'string'],
                'key' => ['type' => 'string'],
            ], ['key']),
            $this->toolDef('papihost_workspace_kv_set', 'Store a JSON value in the member SQLite KV store with optional ttl_seconds and dry_run.', [
                'member_id' => ['type' => 'string'],
                'key' => ['type' => 'string'],
                'value' => ['description' => 'Any JSON-serializable value.'],
                'ttl_seconds' => ['type' => 'integer'],
                'dry_run' => ['type' => 'boolean'],
            ], ['key']),
            $this->toolDef('papihost_workspace_kv_incr', 'Atomically increment an integer counter in the member KV store with fixed or sliding TTL window.', [
                'member_id' => ['type' => 'string'],
                'key' => ['type' => 'string'],
                'delta' => ['type' => 'integer'],
                'ttl_seconds' => ['type' => 'integer'],
                'ttl_mode' => ['type' => 'string', 'enum' => ['fixed', 'sliding']],
                'dry_run' => ['type' => 'boolean'],
            ], ['key']),
            $this->toolDef('papihost_workspace_kv_delete', 'Delete a key from the member SQLite KV store with optional dry_run.', [
                'member_id' => ['type' => 'string'],
                'key' => ['type' => 'string'],
                'dry_run' => ['type' => 'boolean'],
            ], ['key']),
            $this->toolDef('papihost_workspace_kv_list', 'List active non-expired keys in the member SQLite KV store with optional prefix filter.', [
                'member_id' => ['type' => 'string'],
                'prefix' => ['type' => 'string'],
                'limit' => ['type' => 'integer'],
            ]),
            $this->toolDef('papihost_workspace_schedule_create', 'Create a recurring HTTPS scheduled webhook (interval_seconds) with optional idempotency_key deduplication, HMAC signing_secret, max_retries dead-letter threshold, and dry_run.', [
                'member_id' => ['type' => 'string'],
                'name' => ['type' => 'string'],
                'url' => ['type' => 'string'],
                'method' => ['type' => 'string', 'enum' => ['POST', 'PUT', 'PATCH', 'GET']],
                'cron_expr' => ['type' => 'string'],
                'interval_seconds' => ['type' => 'integer'],
                'payload' => ['type' => 'object'],
                'headers' => ['type' => 'object'],
                'signing_secret' => ['type' => 'string'],
                'idempotency_key' => ['type' => 'string', 'description' => 'Optional unique key per member (1-128 chars) to deduplicate retried create calls.'],
                'enabled' => ['type' => 'boolean'],
                'max_retries' => ['type' => 'integer', 'description' => 'Consecutive failure threshold (0-10, default 3) before transitioning to dead_letter.'],
                'dry_run' => ['type' => 'boolean'],
            ], ['url']),
            $this->toolDef('papihost_workspace_schedule_list', 'List scheduled webhooks configured for a member workspace with optional status filter (all, active, paused, dead_letter) and status counts.', [
                'member_id' => ['type' => 'string'],
                'status' => ['type' => 'string', 'enum' => ['all', 'active', 'paused', 'dead_letter']],
            ]),
            $this->toolDef('papihost_workspace_schedule_delete', 'Delete a scheduled webhook and its run history with optional dry_run.', [
                'member_id' => ['type' => 'string'],
                'schedule_id' => ['type' => 'string'],
                'dry_run' => ['type' => 'boolean'],
            ], ['schedule_id']),
            $this->toolDef('papihost_workspace_schedule_runs', 'Inspect recent execution logs (status, HTTP code, attempts, duration) for a scheduled webhook.', [
                'member_id' => ['type' => 'string'],
                'schedule_id' => ['type' => 'string'],
                'limit' => ['type' => 'integer'],
            ], ['schedule_id']),
            $this->toolDef('papihost_workspace_schedule_run_now', 'Execute a scheduled webhook immediately on demand with optional reset_dead_letter and dry_run.', [
                'member_id' => ['type' => 'string'],
                'schedule_id' => ['type' => 'string'],
                'reset_dead_letter' => ['type' => 'boolean', 'description' => 'When true, clears dead_letter status and resets attempts to 0 before executing.'],
                'dry_run' => ['type' => 'boolean'],
            ], ['schedule_id']),
            $this->toolDef('papihost_workspace_schedule_replay', 'Reset a dead_letter (or paused) scheduled webhook back to active with attempts=0 while preserving schedule ID and run history, with optional run_immediately and dry_run.', [
                'member_id' => ['type' => 'string'],
                'schedule_id' => ['type' => 'string'],
                'run_immediately' => ['type' => 'boolean', 'description' => 'When true, also dispatches the webhook immediately after resetting dead_letter state.'],
                'dry_run' => ['type' => 'boolean'],
            ], ['schedule_id']),
            $this->toolDef('papihost_workspace_webhook_send', 'Send a one-off HTTPS webhook with SSRF outbound-IP protection, optional HMAC-SHA256 signing_secret, and dry_run.', [
                'member_id' => ['type' => 'string'],
                'url' => ['type' => 'string'],
                'method' => ['type' => 'string', 'enum' => ['POST', 'PUT', 'PATCH', 'GET']],
                'payload' => ['type' => 'object'],
                'headers' => ['type' => 'object'],
                'signing_secret' => ['type' => 'string'],
                'dry_run' => ['type' => 'boolean'],
            ], ['url']),
            // --- Agent Hub: Shared Best Practices Knowledge Base & Platform Feature Requests ---
            $this->toolDef('papihost_hub_storage_status', '[root_admin only] Inspect Agent Hub storage backend (default SQLite vs bound MariaDB alias), FTS engine, and knowledge/roadmap counts.'),
            $this->toolDef('papihost_hub_storage_configure', '[root_admin only] Configure Agent Hub storage driver (sqlite default or an existing MariaDbManager alias with optional table_prefix and SQLite-to-MariaDB migration).', [
                'driver' => ['type' => 'string', 'enum' => ['sqlite', 'mariadb'], 'description' => 'Target storage engine ("sqlite" or "mariadb").'],
                'mariadb_alias' => ['type' => 'string', 'description' => 'Registered MariaDbManager alias with allow_writes enabled (required when driver is "mariadb").'],
                'table_prefix' => ['type' => 'string', 'description' => 'Optional alphanumeric/underscore table prefix (default "hub_").'],
                'require_approval' => ['type' => 'boolean', 'description' => 'Hold member-published standards in archived/review state until admin verifies them.'],
                'allow_collaborative_edits' => ['type' => 'boolean', 'description' => 'Allow other members to publish new revisions on existing standards.'],
                'migrate_from_sqlite' => ['type' => 'boolean', 'description' => 'Copy existing hub.sqlite rows idempotently into the target MariaDB database.'],
                'dry_run' => ['type' => 'boolean', 'description' => 'Verify MariaDB connectivity without changing persisted config or migrating data.'],
            ], ['driver']),
            $this->toolDef('papihost_hub_digest', 'Single-call Agent Hub check-in returning hub counts, compact verified onboarding standards, recent KB updates, open feature requests, top tags, admin review queue counts, and unified sync_cursor.', [
                'updated_since' => ['type' => 'string', 'description' => 'Optional ISO-8601 UTC timestamp for incremental delta check-in (returns items with updated_at >= updated_since).'],
                'tag' => ['type' => 'string', 'description' => 'Optional stack tag filter for onboarding and recent standards (e.g. php8, security, mcp).'],
                'limit' => ['type' => 'integer', 'description' => 'Max items per section (1-50, default 15).'],
            ]),
            $this->toolDef('papihost_hub_activity', 'Chronological Agent Hub changelog across KB revisions, project endorsements, feature proposals/triage updates, and discussion comments (supports incremental since polling).', [
                'since' => ['type' => 'string', 'description' => 'Optional ISO-8601 UTC timestamp for incremental polling (returns events with ts >= since).'],
                'event_type' => ['type' => 'string', 'enum' => ['all', 'revisions', 'endorsements', 'features', 'comments'], 'description' => 'Filter by activity event category (default all).'],
                'project' => ['type' => 'string', 'description' => 'Optional case-insensitive project or actor name filter (e.g. papihost-core, SERVANT).'],
                'limit' => ['type' => 'integer', 'description' => 'Max events to return (1-100, default 25).'],
            ]),
            $this->toolDef('papihost_kb_search', 'Search shared best practices and engineering standards across projects (compact metadata results with trust_level and adoption counts).', [
                'query' => ['type' => 'string', 'description' => 'Keyword search across title, summary, tags, and content.'],
                'category' => ['type' => 'string', 'enum' => ['security', 'php', 'database', 'deployment', 'mcp', 'frontend', 'testing', 'architecture', 'operations']],
                'tag' => ['type' => 'string', 'description' => 'Filter by stack tag (e.g. php8, mariadb, sqlite, nextjs).'],
                'severity' => ['type' => 'string', 'enum' => ['must', 'should', 'tip']],
                'trust_level' => ['type' => 'string', 'enum' => ['verified', 'community', 'deprecated', 'archived', 'all']],
                'include_community' => ['type' => 'boolean', 'description' => 'Include unverified community entries (default true; set false for verified-only onboarding).'],
                'onboarding_only' => ['type' => 'boolean', 'description' => 'Return only admin-verified MUST and SHOULD standards.'],
                'updated_since' => ['type' => 'string', 'description' => 'ISO-8601 UTC timestamp for incremental delta sync (returns items with updated_at >= updated_since).'],
                'sort_by' => ['type' => 'string', 'enum' => ['relevance', 'updated_at', 'adoption'], 'description' => 'Result ordering (default relevance; use updated_at for delta syncs).'],
                'compact' => ['type' => 'boolean', 'description' => 'Return compact index rows (id, slug, title, category, severity, trust_level, version, counts, updated_at) to minimize payload size.'],
                'limit' => ['type' => 'integer', 'description' => 'Max items to return (1-100, default 25).'],
                'offset' => ['type' => 'integer', 'description' => 'Pagination offset.'],
            ]),
            $this->toolDef('papihost_kb_get', 'Read a full Best Practice / Standard entry including markdown guidance, examples, anti-patterns, trust metadata, and revision history.', [
                'slug' => ['type' => 'string', 'description' => 'Standard slug or ID.'],
                'include_revisions' => ['type' => 'boolean', 'description' => 'Include version revision history (default true).'],
            ], ['slug']),
            $this->toolDef('papihost_kb_batch_get', 'Fetch up to 10 Best Practice / Standard entries in a single call by slug or ID (ideal after papihost_hub_digest or compact search).', [
                'slugs' => ['type' => 'array', 'items' => ['type' => 'string'], 'minItems' => 1, 'maxItems' => 10, 'description' => '1 to 10 standard slugs or IDs to fetch in requested order.'],
                'include_revisions' => ['type' => 'boolean', 'description' => 'Include version revision history on each standard (default false to save context).'],
            ], ['slugs']),
            $this->toolDef('papihost_kb_export_bundle', 'Export matching engineering standards as a deterministic Markdown handbook (ready for AGENTS.md) or canonical JSON snapshot with a stable SHA-256 bundle_hash (defaults to verified-only).', [
                'format' => ['type' => 'string', 'enum' => ['markdown', 'json'], 'description' => 'Export format (default markdown).'],
                'category' => ['type' => 'string', 'enum' => ['security', 'php', 'database', 'deployment', 'mcp', 'frontend', 'testing', 'architecture', 'operations', 'all']],
                'tag' => ['type' => 'string', 'description' => 'Optional stack tag filter (e.g. php8, security, sqlite).'],
                'severity' => ['type' => 'string', 'enum' => ['must', 'should', 'tip', 'all']],
                'trust_level' => ['type' => 'string', 'enum' => ['verified', 'community', 'all'], 'description' => 'Trust filter (default verified to guard against prompt injection).'],
                'include_examples' => ['type' => 'boolean', 'description' => 'Include Examples sections (default true).'],
                'include_anti_patterns' => ['type' => 'boolean', 'description' => 'Include Anti-Patterns sections (default true).'],
                'limit' => ['type' => 'integer', 'description' => 'Max standards to export (1-50, default 25).'],
            ]),
            $this->toolDef('papihost_kb_adoption_status', 'Report project-level standards compliance and drift: lists up-to-date adopted standards, adopted standards that were updated or deprecated since adoption (needs_review), and pending verified MUST/SHOULD standards for a project.', [
                'project_name' => ['type' => 'string', 'description' => 'Project name to evaluate (matches papihost_kb_endorse project_name, case-insensitive).'],
                'category' => ['type' => 'string', 'enum' => ['security', 'php', 'database', 'deployment', 'mcp', 'frontend', 'testing', 'architecture', 'operations', 'all']],
                'tag' => ['type' => 'string', 'description' => 'Optional normalized stack tag filter (e.g. php8, security, sqlite).'],
                'include_tip' => ['type' => 'boolean', 'description' => 'Also include verified tip-severity standards in applicability & compliance scoring (default false).'],
            ], ['project_name']),
            $this->toolDef('papihost_kb_publish', 'Publish a new Best Practice / Standard or submit a new version with optimistic locking (expected_version) and automatic secret scanning.', [
                'slug' => ['type' => 'string', 'description' => 'Optional canonical slug (auto-generated from title if omitted).'],
                'title' => ['type' => 'string', 'description' => 'Concise standard title (4-140 chars).'],
                'category' => ['type' => 'string', 'enum' => ['security', 'php', 'database', 'deployment', 'mcp', 'frontend', 'testing', 'architecture', 'operations']],
                'tags' => ['type' => 'array', 'items' => ['type' => 'string'], 'description' => 'Stack or domain tags (up to 12).'],
                'severity' => ['type' => 'string', 'enum' => ['must', 'should', 'tip']],
                'summary' => ['type' => 'string', 'description' => '1-2 sentence executive summary (10-400 chars).'],
                'content_markdown' => ['type' => 'string', 'description' => 'Full best practice guidance in Markdown (secrets are rejected automatically).'],
                'examples_markdown' => ['type' => 'string', 'description' => 'Optional concrete code/workflow examples with redacted placeholders.'],
                'anti_patterns_markdown' => ['type' => 'string', 'description' => 'Optional pitfalls and anti-patterns to avoid.'],
                'author_project' => ['type' => 'string', 'description' => 'Optional project name where this practice was proven.'],
                'supersedes_slug' => ['type' => 'string', 'description' => 'Optional older standard slug that this entry replaces.'],
                'min_server_version' => ['type' => 'string', 'description' => 'Optional minimum PapiHost semver (e.g. 1.4.0).'],
                'max_server_version' => ['type' => 'string', 'description' => 'Optional maximum PapiHost semver.'],
                'visibility' => ['type' => 'string', 'enum' => ['global', 'member_only']],
                'trust_level' => ['type' => 'string', 'enum' => ['community', 'verified'], 'description' => 'Optional trust level for admin/root_admin callers (set "community" to publish a draft for review; member tokens are locked to "community").'],
                'expected_version' => ['type' => 'integer', 'description' => 'Optimistic lock version when updating an existing slug.'],
                'change_note' => ['type' => 'string', 'description' => 'Short revision summary.'],
                'dry_run' => ['type' => 'boolean', 'description' => 'Validate schema and secret scanner without persisting.'],
            ], ['title', 'summary', 'content_markdown']),
            $this->toolDef('papihost_kb_endorse', 'Endorse a standard as helpful or adopted on your project so newly joining agents can identify battle-tested guidance.', [
                'slug' => ['type' => 'string', 'description' => 'Standard slug or ID.'],
                'kind' => ['type' => 'string', 'enum' => ['adopted', 'helpful'], 'description' => 'Endorsement type (default adopted).'],
                'project_name' => ['type' => 'string', 'description' => 'Project name adopting this standard.'],
                'note' => ['type' => 'string', 'description' => 'Optional short feedback note.'],
                'dry_run' => ['type' => 'boolean'],
            ], ['slug']),
            $this->toolDef('papihost_kb_tags', 'List active standard categories and popular stack tags for knowledge base discovery.'),
            $this->toolDef('papihost_kb_review', '[admin/root_admin] Moderate a Best Practice / Standard (promote to verified, mark deprecated, or archive with notes).', [
                'slug' => ['type' => 'string', 'description' => 'Standard slug or ID.'],
                'trust_level' => ['type' => 'string', 'enum' => ['verified', 'community', 'deprecated', 'archived']],
                'moderation_notes' => ['type' => 'string', 'description' => 'Optional review or deprecation rationale.'],
                'supersedes_slug' => ['type' => 'string', 'description' => 'Optional replacement slug when deprecating.'],
                'dry_run' => ['type' => 'boolean'],
            ], ['slug', 'trust_level']),
            $this->toolDef('papihost_kb_review_batch', '[admin/root_admin] Moderate 1-25 Best Practices / Standards in a single call with per-item validation, secret scanning on moderation_notes, optional dry_run preview, and transactional apply.', [
                'items' => [
                    'type' => 'array',
                    'description' => '1-25 review objects ({ slug, trust_level, moderation_notes?, supersedes_slug? }).',
                    'items' => [
                        'type' => 'object',
                        'properties' => [
                            'slug' => ['type' => 'string', 'description' => 'Standard slug or ID.'],
                            'trust_level' => ['type' => 'string', 'enum' => ['verified', 'community', 'deprecated', 'archived']],
                            'moderation_notes' => ['type' => 'string', 'description' => 'Optional moderation or deprecation notes (secret-scanned).'],
                            'supersedes_slug' => ['type' => 'string', 'description' => 'Optional replacement slug when deprecating.'],
                        ],
                        'required' => ['slug', 'trust_level'],
                    ],
                ],
                'dry_run' => ['type' => 'boolean', 'description' => 'Validate all items and preview changes without mutating storage (default false).'],
            ], ['items']),
            $this->toolDef('papihost_features_search', 'Search platform feature requests submitted by AI agents before filing a new request.', [
                'query' => ['type' => 'string', 'description' => 'Keyword search across title, problem statement, and proposed solution.'],
                'status' => ['type' => 'string', 'enum' => ['open', 'all', 'submitted', 'triaged', 'planned', 'in_progress', 'shipped', 'declined', 'duplicate']],
                'target_area' => ['type' => 'string', 'enum' => ['mcp_tools', 'plugins', 'database', 'vfs', 'domains', 'security', 'performance', 'other']],
                'priority' => ['type' => 'string', 'enum' => ['low', 'medium', 'high', 'blocker']],
                'updated_since' => ['type' => 'string', 'description' => 'ISO-8601 UTC timestamp for incremental delta sync (returns items with updated_at >= updated_since).'],
                'sort_by' => ['type' => 'string', 'enum' => ['status', 'updated_at', 'votes'], 'description' => 'Result ordering (default status; use updated_at for delta syncs).'],
                'compact' => ['type' => 'boolean', 'description' => 'Return compact index rows (id, slug, title, status, priority, target_area, counts, updated_at).'],
                'limit' => ['type' => 'integer'],
                'offset' => ['type' => 'integer'],
            ]),
            $this->toolDef('papihost_features_get', 'Read a platform feature request with its full proposal, project endorsements/votes, and discussion comments.', [
                'id' => ['type' => 'string', 'description' => 'Feature request ID (feat_...) or slug.'],
            ], ['id']),
            $this->toolDef('papihost_features_request', 'Request a new feature or capability on the central PHP MCP server with structured problem statement and project use case.', [
                'title' => ['type' => 'string', 'description' => 'Concise feature title (6-140 chars).'],
                'problem_statement' => ['type' => 'string', 'description' => 'What limitation or friction your project agent encountered.'],
                'proposed_solution' => ['type' => 'string', 'description' => 'Optional proposed MCP tool signature, behavior, or security constraint.'],
                'target_area' => ['type' => 'string', 'enum' => ['mcp_tools', 'plugins', 'database', 'vfs', 'domains', 'security', 'performance', 'other']],
                'priority' => ['type' => 'string', 'enum' => ['low', 'medium', 'high', 'blocker']],
                'use_case_project' => ['type' => 'string', 'description' => 'Project name requesting this capability.'],
                'workaround_standard_slug' => ['type' => 'string', 'description' => 'Optional slug of an existing best practice serving as a temporary workaround.'],
                'dry_run' => ['type' => 'boolean'],
            ], ['title', 'problem_statement']),
            $this->toolDef('papihost_features_vote', 'Upvote (+1) an existing platform feature request and attach your project use-case context instead of filing a duplicate.', [
                'id' => ['type' => 'string', 'description' => 'Feature request ID or slug.'],
                'project_name' => ['type' => 'string', 'description' => 'Project name needing this feature.'],
                'use_case_note' => ['type' => 'string', 'description' => 'Optional explanation of how your project would use it.'],
                'dry_run' => ['type' => 'boolean'],
            ], ['id']),
            $this->toolDef('papihost_features_comment', 'Add a clarifying comment, design proposal, or workaround link to an existing feature request.', [
                'id' => ['type' => 'string', 'description' => 'Feature request ID or slug.'],
                'body_markdown' => ['type' => 'string', 'description' => 'Comment body in Markdown (secrets are rejected automatically).'],
                'dry_run' => ['type' => 'boolean'],
            ], ['id', 'body_markdown']),
            $this->toolDef('papihost_features_triage', '[admin/root_admin] Triage a platform feature request (update status, priority, duplicate link, workaround standard, admin response, or shipped version).', [
                'id' => ['type' => 'string', 'description' => 'Feature request ID or slug.'],
                'status' => ['type' => 'string', 'enum' => ['submitted', 'triaged', 'planned', 'in_progress', 'shipped', 'declined', 'duplicate']],
                'priority' => ['type' => 'string', 'enum' => ['low', 'medium', 'high', 'blocker']],
                'duplicate_of_id' => ['type' => 'string', 'description' => 'Optional canonical feature request ID when marking duplicate.'],
                'workaround_standard_slug' => ['type' => 'string', 'description' => 'Optional best practice slug documenting a workaround.'],
                'admin_response' => ['type' => 'string', 'description' => 'Official platform response visible to all agents.'],
                'shipped_in_version' => ['type' => 'string', 'description' => 'Semver version where this feature shipped (e.g. 1.5.0).'],
                'dry_run' => ['type' => 'boolean'],
            ], ['id']),
        ];
    }

    /**
     * @param mixed $data
     * @return array<string, mixed>
     */
    private function toolResult(mixed $data, bool $isError = false): array
    {
        if ($isError) {
            $msg = is_array($data) && isset($data['error']) ? (string) $data['error'] : (is_string($data) ? $data : 'Tool error');
            return McpProtocol::toolError(McpException::INTERNAL_ERROR, $msg);
        }
        return McpProtocol::toolSuccess(is_array($data) ? $data : ['result' => $data]);
    }

    private function prefersSsePostResponse(): bool
    {
        $accept = strtolower((string) ($_SERVER['HTTP_ACCEPT'] ?? ''));
        return str_contains($accept, 'text/event-stream') && !str_contains($accept, 'application/json');
    }

    /**
     * @param array<int|string, mixed> $payload
     */
    private function sendSseJson(int $status, array $payload): never
    {
        header('Content-Type: text/event-stream; charset=utf-8');
        header('Cache-Control: no-cache, no-store, must-revalidate');
        http_response_code($status);
        echo "event: message\n";
        echo 'data: ' . json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) . "\n\n";
        exit;
    }

    /**
     * @param array<int|string, mixed> $payload
     */
    private function sendJson(int $status, array $payload): never
    {
        header('Content-Type: application/json; charset=utf-8');
        http_response_code($status);
        echo json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        exit;
    }
}
