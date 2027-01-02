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
    private const CORE_WRITE_ACTIONS = [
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
        'schedules.tick',
        'notfound.compact',
    ];

    /** @var string[] */
    private const CORE_ROOT_ADMIN_ONLY_TOOLS = [
        'papihost_grant_member_admin',
        'papihost_revoke_member_admin',
    ];

    /** @var string[] */
    private const AGENT_UPGRADE_TOOLS = [
        'papihost_agent_upgrade',
        'papihost_agent_rollback',
    ];

    /** @var string[] */
    private const CORE_MEMBER_ALLOWED_TOOLS = [
        'papihost_whoami',
        'papihost_server_status',
        'papihost_get_member',
    ];

    private ?Actions\ActionRegistry $actionRegistry = null;

    /** @var array<string, true>|null */
    private ?array $writeActionsLookup = null;

    /** @var array<string, true>|null */
    private ?array $rootAdminOnlyLookup = null;

    /** @var array<string, true>|null */
    private ?array $memberAllowedLookup = null;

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

        $permittedTools = $this->getPermittedTools($context, $config);
        $matchedToolDef = null;
        foreach ($permittedTools as $pt) {
            if (($pt['name'] ?? '') === $toolName) {
                $matchedToolDef = $pt;
                break;
            }
        }

        if ($matchedToolDef !== null) {
            $previewMapped = !str_starts_with($toolName, 'plugin_')
                ? $this->mapToolToAction($toolName, [], 'meta')
                : null;
            $previewMutating = $previewMapped !== null
                && ($this->isWriteAction($previewMapped['action']) || $previewMapped['action'] === 'email.send');
            $argValidationError = McpProtocol::validateToolArguments($toolName, $rawArgs, $matchedToolDef, $previewMutating);
            if ($argValidationError !== null) {
                $security->writeAuditLog('mcp:' . $toolName, 'invalid_params', [
                    'actor' => $actor,
                    'tier' => $tier,
                    'unexpected_keys' => $argValidationError['unexpected_keys'],
                ]);
                return [
                    'jsonrpc' => '2.0',
                    'id' => $id,
                    'error' => [
                        'code' => -32602,
                        'message' => $argValidationError['message'],
                        'data' => [
                            'code' => McpException::VALIDATION_ERROR,
                            'tool' => $toolName,
                            'unexpected_keys' => $argValidationError['unexpected_keys'],
                            'allowed_keys' => $argValidationError['allowed_keys'],
                        ],
                    ],
                ];
            }
        }

        // Built-in self-inspection tools available to all 3 tiers (root_admin, admin, member)
        if ($toolName === 'papihost_whoami') {
            $permittedNames = array_map(
                static fn(array $t): string => (string) $t['name'],
                $permittedTools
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
                    'tools_count' => count($permittedTools),
                    'tools_schema_hash' => McpProtocol::computeToolsSchemaHash($permittedTools),
                    'latest_breaking_change_version' => McpProtocol::LATEST_BREAKING_CHANGE_VERSION,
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
                        'modular_action_registry' => true,
                        'strict_arg_validation' => true,
                        'vfs_incremental_sync' => extension_loaded('pdo_sqlite') && class_exists(\ZipArchive::class),
                        'vfs_batch_ops' => class_exists(\ZipArchive::class),
                        'vfs_revocable_shares' => extension_loaded('pdo_sqlite'),
                        'vfs_safe_inline_preview' => true,
                        'hub_project_profiles' => true,
                        'hub_handoffs' => true,
                        'hub_project_inbox' => true,
                        'tool_schema_changelog' => true,
                        'github_public_reader' => (bool) ($config['hub']['github_reader_enabled'] ?? true),
                        'project_doc_index' => true,
                        'ci_status_ingest' => true,
                        'per_project_attribution' => true,
                        'sync_capabilities_quotas' => true,
                    ],
                    'action_groups' => $this->actionRegistry()->groupSummary(),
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
                            ['error' => 'Access denied: only root_admin may create admin-scoped, ci_ingest-scoped, or agent-upgrade MCP tokens.'],
                            true
                        ),
                    ];
                }
            }

            if ($toolName === 'papihost_revoke_php_token') {
                $args['required_scope'] = 'member';
            }
        }

        // Pin member_id strictly when using a member-scoped token.
        // Only fall back to $args['id'] for papihost_get_member so entity IDs on
        // other tools (e.g. papihost_features_get(id: "feat_...")) are never treated as member_id.
        if ($tier === 'member') {
            $scopedMember = strtolower(trim((string) ($scope['member_id'] ?? '')));
            $rawRequestedMember = $args['member_id'] ?? ($toolName === 'papihost_get_member' ? ($args['id'] ?? '') : '');
            $requestedMember = strtolower(trim((string) $rawRequestedMember));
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
        $isMutating = $this->isWriteAction($action) || $action === 'email.send';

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

        if ($security->isReadOnly() && $this->isWriteAction($action) && !((bool) ($args['dry_run'] ?? false))) {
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
                        'policy' => $policy,
                    ];
                }
                if ($action === 'hub.schema.changelog') {
                    $payload['_tools_count'] = count($permittedTools);
                    $payload['_tools_schema_hash'] = McpProtocol::computeToolsSchemaHash($permittedTools);
                }
                $data = $app->dispatchAction($action, $payload, $security, $config);
                if ($action === 'hub.digest' && is_array($data)) {
                    $data['tools_count'] = count($permittedTools);
                    $data['tools_schema_hash'] = McpProtocol::computeToolsSchemaHash($permittedTools);
                    $data['latest_breaking_change_version'] = McpProtocol::LATEST_BREAKING_CHANGE_VERSION;
                }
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
                $permittedTools = $this->getPermittedTools($context, $config);
                $data = [
                    'server' => 'papihost-php-mcp',
                    'version' => McpProtocol::SERVER_VERSION,
                    'protocol_version' => McpProtocol::PROTOCOL_VERSION,
                    'tier' => $tier,
                    'member_id' => $memberId !== '' ? $memberId : null,
                    'tools_count' => count($permittedTools),
                    'tools_schema_hash' => McpProtocol::computeToolsSchemaHash($permittedTools),
                    'latest_breaking_change_version' => McpProtocol::LATEST_BREAKING_CHANGE_VERSION,
                    'server_time_utc' => gmdate('c'),
                ];
                return $this->resourceJsonResponse($id, $uri, $data);
            }

            if ($uri === 'mcp://quotas' || $uri === 'papihost://quotas') {
                $mailPolicy = (new MailService($config))->getPolicy();
                $workspaceStatus = $memberId !== ''
                    ? $app->dispatchAction('workspace.status', ['member_id' => $memberId], $security, $config)
                    : null;
                $quota = is_array($workspaceStatus) && is_array($workspaceStatus['quota'] ?? null)
                    ? $workspaceStatus['quota']
                    : null;
                $hostLimits = (new WorkspaceManager($security, $config))->getUploadLimits();

                $maxSingleFileBytes = (int) ($quota['max_single_file_bytes'] ?? $hostLimits['max_single_file_bytes']);
                $workspaceQuotaBytes = (int) ($quota['workspace_quota_bytes'] ?? $quota['quota_bytes'] ?? $hostLimits['workspace_quota_bytes']);
                $usedBytes = $quota !== null ? (int) ($quota['used_bytes'] ?? $quota['total_bytes'] ?? 0) : null;
                $freeBytes = $quota !== null
                    ? (int) ($quota['free_bytes'] ?? max(0, $workspaceQuotaBytes - (int) $usedBytes))
                    : null;
                $activeFileCount = $quota !== null
                    ? (int) ($quota['active_file_count'] ?? $quota['vfs_entries'] ?? 0)
                    : null;
                $disallowedExtensions = is_array($quota['disallowed_extensions'] ?? null)
                    ? $quota['disallowed_extensions']
                    : $hostLimits['disallowed_extensions'];

                return $this->resourceJsonResponse($id, $uri, [
                    'tier' => $tier,
                    'member_id' => $memberId !== '' ? $memberId : null,
                    'max_single_file_bytes' => $maxSingleFileBytes,
                    'workspace_quota_bytes' => $workspaceQuotaBytes,
                    'used_bytes' => $usedBytes,
                    'free_bytes' => $freeBytes,
                    'active_file_count' => $activeFileCount,
                    'disallowed_extensions' => $disallowedExtensions,
                    'upload_limits' => [
                        'max_single_file_bytes' => $maxSingleFileBytes,
                        'max_import_zip_bytes' => (int) ($quota['max_import_zip_bytes'] ?? $hostLimits['max_import_zip_bytes']),
                        'max_vfs_entries' => (int) ($quota['max_vfs_entries'] ?? $hostLimits['max_vfs_entries']),
                        'workspace_quota_bytes' => $workspaceQuotaBytes,
                        'used_bytes' => $usedBytes,
                        'free_bytes' => $freeBytes,
                        'active_file_count' => $activeFileCount,
                        'disallowed_extensions' => $disallowedExtensions,
                    ],
                    'sync_capabilities' => [
                        'storage_engine' => 'zip_vfs',
                        'delta_changes' => true,
                        'batch_stat' => true,
                        'batch_presign_upload' => true,
                        'batch_presign_download' => true,
                        'revocable_shares' => true,
                        'range_206' => true,
                        'expected_sha256_upload' => true,
                        'content_addressed_dedup' => false,
                    ],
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
                'policy' => $policy,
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
                $permittedTools = $this->getPermittedTools($context, $config);
                $data = $app->dispatchAction('health', [], $security, $config);
                $data['tools_count'] = count($permittedTools);
                $data['tools_schema_hash'] = McpProtocol::computeToolsSchemaHash($permittedTools);
                $data['latest_breaking_change_version'] = McpProtocol::LATEST_BREAKING_CHANGE_VERSION;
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
            return !$this->isRootAdminOnlyTool($toolName);
        }
        if ($this->isMemberAllowedTool($toolName)) {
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
        $domainMapped = $this->actionRegistry()->mapMcpTool($name, $args, $actor);
        if ($domainMapped !== null) {
            return $domainMapped;
        }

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
        $tier = (string) ($context['tier'] ?? 'member');
        $all = $this->getAllTools();
        if ($tier === 'root_admin') {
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
            return $this->applyTierSchemaRequirements($all, $tier);
        }
        $filtered = array_values(array_filter(
            $all,
            fn(array $tool): bool => $this->isToolPermitted((string) $tool['name'], $context)
        ));
        return $this->applyTierSchemaRequirements($filtered, $tier);
    }

    /**
     * Keeps `member_id` optional in WorkspaceActionGroup schemas for member-scoped tokens
     * (auto-pinned by McpServer) while marking `member_id` required for admin/root_admin tokens.
     *
     * @param array<int, array<string, mixed>> $tools
     * @return array<int, array<string, mixed>>
     */
    private function applyTierSchemaRequirements(array $tools, string $tier): array
    {
        if ($tier === 'member') {
            return $tools;
        }
        foreach ($tools as &$tool) {
            $name = (string) ($tool['name'] ?? '');
            if (!str_starts_with($name, 'papihost_workspace_')) {
                continue;
            }
            $schema = $tool['inputSchema'] ?? null;
            if (!is_array($schema)) {
                continue;
            }
            $props = $schema['properties'] ?? null;
            if (!is_array($props) || !array_key_exists('member_id', $props)) {
                continue;
            }
            $required = is_array($schema['required'] ?? null) ? $schema['required'] : [];
            if (!in_array('member_id', $required, true)) {
                array_unshift($required, 'member_id');
                $tool['inputSchema']['required'] = array_values($required);
            }
        }
        unset($tool);
        return $tools;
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
    private function toolDef(
        string $name,
        string $description,
        array $properties = [],
        array $required = [],
        bool $additionalProperties = false
    ): array {
        return $this->compileToolSpec(Actions\ToolSpec::def($name, $description, $properties, $required, $additionalProperties));
    }

    /**
     * @param array{name: string, description: string, properties: array<string, array<string, mixed>>, required: string[], additionalProperties?: bool} $spec
     * @return array<string, mixed>
     */
    private function compileToolSpec(array $spec): array
    {
        $mapped = $this->mapToolToAction($spec['name'], [], 'meta');
        $isMutating = $mapped !== null && ($this->isWriteAction($mapped['action']) || $mapped['action'] === 'email.send');
        return Actions\ToolSpec::toMcpTool($spec, $isMutating);
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    private function getAllTools(): array
    {
        $tools = [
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
            $this->toolDef('papihost_email_status', 'Check delivery status, latency, and masked recipient metadata for a sent or sandbox email by log id or message_id.', [
                'id' => ['type' => 'string', 'description' => 'Log ID (mail_...) or RFC Message-ID.'],
                'message_id' => ['type' => 'string', 'description' => 'Alternative RFC Message-ID lookup.'],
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
                'idempotency_key' => ['type' => 'string'],
                'vfs_attachments' => ['type' => 'array', 'items' => ['type' => 'string']],
                'dry_run' => ['type' => 'boolean'],
                'sandbox' => ['type' => 'boolean'],
            ], ['to', 'subject']),
            $this->toolDef('papihost_schedules_tick', 'Claim and execute all due scheduled webhooks immediately (authenticated HTTP cron trigger).', [
                'limit' => ['type' => 'integer', 'description' => 'Maximum due schedules to process (1-100, default 20).'],
            ]),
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
                'status' => ['type' => 'string', 'enum' => ['active', 'suspended']],
                'quota_mb' => ['type' => 'integer'],
                'quota_bytes' => ['type' => 'integer'],
                'metadata' => ['type' => 'object'],
            ], ['name', 'email']),
            $this->toolDef('papihost_update_member', 'Update member status, quota, or profile fields (role changes require root_admin).', [
                'member_id' => ['type' => 'string'],
                'name' => ['type' => 'string'],
                'email' => ['type' => 'string'],
                'role' => ['type' => 'string', 'enum' => ['member', 'admin']],
                'role_expires_at' => ['type' => 'string'],
                'admin_expires_in_hours' => ['type' => 'number'],
                'admin_expires_in_days' => ['type' => 'number'],
                'status' => ['type' => 'string', 'enum' => ['active', 'suspended']],
                'quota_mb' => ['type' => 'integer'],
                'quota_bytes' => ['type' => 'integer'],
                'metadata' => ['type' => 'object'],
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
            $this->toolDef('papihost_create_php_token', 'Mint a direct PHP /mcp (or /ci/ingest) Bearer token stored hashed in members.sqlite with an optional expiration date.', [
                'member_id' => ['type' => 'string', 'description' => 'Member ID (required for member scope; optional for root_admin admin/ci_ingest tokens).'],
                'scope' => ['type' => 'string', 'enum' => ['member', 'admin', 'ci_ingest'], 'description' => 'Token tier (admin and ci_ingest require root_admin; ci_ingest is restricted to POST /ci/ingest and blocked from /mcp).'],
                'label' => ['type' => 'string', 'description' => 'Friendly token label.'],
                'allow_email' => ['type' => 'boolean', 'description' => 'Allow papihost_send_email for a member token.'],
                'expires_at' => ['type' => 'string', 'description' => 'Optional ISO-8601 UTC expiration date.'],
                'expires_in_hours' => ['type' => 'number', 'description' => 'Optional duration in hours.'],
                'expires_in_days' => ['type' => 'number', 'description' => 'Optional duration in days.'],
                'policy' => ['type' => 'object', 'description' => 'Optional scoped token policy (read_only, capabilities including github_read, allowed_dbs, allowed_vfs_prefixes, allowed_kv_prefixes, allowed_projects, email_daily_cap, expires_at).'],
            ]),
            $this->toolDef('papihost_revoke_php_token', 'Revoke a direct PHP /mcp Bearer token immediately by token_id.', [
                'token_id' => ['type' => 'string', 'description' => 'Token ID (ptok_...).'],
            ], ['token_id']),
        ];

        foreach ($this->actionRegistry()->mcpToolSpecs() as $spec) {
            $tools[] = $this->compileToolSpec($spec);
        }

        return $tools;
    }

    private function actionRegistry(): Actions\ActionRegistry
    {
        return $this->actionRegistry ??= new Actions\ActionRegistry();
    }

    private function isWriteAction(string $action): bool
    {
        if ($this->writeActionsLookup === null) {
            $this->writeActionsLookup = array_fill_keys(
                array_merge(self::CORE_WRITE_ACTIONS, $this->actionRegistry()->writeActions()),
                true
            );
        }
        return isset($this->writeActionsLookup[$action]);
    }

    private function isRootAdminOnlyTool(string $toolName): bool
    {
        if ($this->rootAdminOnlyLookup === null) {
            $this->rootAdminOnlyLookup = array_fill_keys(
                array_merge(self::CORE_ROOT_ADMIN_ONLY_TOOLS, $this->actionRegistry()->rootAdminOnlyTools()),
                true
            );
        }
        return isset($this->rootAdminOnlyLookup[$toolName]);
    }

    private function isMemberAllowedTool(string $toolName): bool
    {
        if ($this->memberAllowedLookup === null) {
            $this->memberAllowedLookup = array_fill_keys(
                array_merge(self::CORE_MEMBER_ALLOWED_TOOLS, $this->actionRegistry()->memberAllowedTools()),
                true
            );
        }
        return isset($this->memberAllowedLookup[$toolName]);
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
