<?php
declare(strict_types=1);

namespace PapiHost;

/**
 * Central HTTP request kernel for the PapiHost PHP agent.
 * Invoked via public/index.php -> FrontController for /api and /api/<action>.
 */
final class Application
{
    public function handleHttpRequest(?string $overrideAction = null): never
    {
        header('Content-Type: application/json; charset=utf-8');
        header('X-Content-Type-Options: nosniff');
        header('X-Frame-Options: DENY');
        header('Referrer-Policy: no-referrer');
        header('Cache-Control: no-store, max-age=0');

        try {
            $config = loadConfig();
        } catch (\RuntimeException $e) {
            $status = $e->getCode() >= 400 && $e->getCode() < 600 ? (int) $e->getCode() : 503;
            $this->sendJson($status, ['ok' => false, 'error' => $e->getMessage()]);
        }

        $method = strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET'));
        $action = trim(
            $overrideAction !== null && $overrideAction !== ''
                ? $overrideAction
                : (string) ($_GET['action'] ?? 'health')
        );
        if (!preg_match('/^[a-zA-Z0-9._-]{1,64}$/', $action)) {
            $this->sendJson(400, ['ok' => false, 'error' => 'Invalid action identifier.']);
        }

        $rawBody = (string) file_get_contents('php://input');
        $security = new Security($config);
        $auth = $security->authenticateRequest($method, $action, $rawBody);

        if (!$auth['ok']) {
            $security->writeAuditLog($action, 'denied', ['status' => $auth['status']]);
            $this->sendJson($auth['status'], [
                'ok' => false,
                'error' => $auth['error'] ?? 'Authentication failed.',
            ]);
        }

        $body = [];
        if ($rawBody !== '') {
            $decoded = json_decode($rawBody, true);
            if (!is_array($decoded)) {
                $this->sendJson(400, ['ok' => false, 'error' => 'Request body must be valid JSON.']);
            }
            $body = $decoded;
        }

        try {
            $data = $this->dispatchAction($action, $body, $security, $config);
            $security->writeAuditLog($action, 'ok');
            $this->sendJson(200, ['ok' => true, 'action' => $action, 'data' => $data]);
        } catch (\InvalidArgumentException $e) {
            $security->writeAuditLog($action, 'bad_request', ['message' => $e->getMessage()]);
            $this->sendJson(400, ['ok' => false, 'error' => $e->getMessage()]);
        } catch (\Throwable $e) {
            $security->writeAuditLog($action, 'error', ['message' => $e->getMessage()]);
            $this->sendJson(422, ['ok' => false, 'error' => $e->getMessage()]);
        }
    }

    /**
     * Executes any supported PapiHost action directly against local PHP services.
     * Shared by both the HMAC REST controller (/api, /api/<action>) and the native MCP server (/mcp).
     *
     * @param array<string, mixed> $body
     * @param array<string, mixed> $config
     * @return array<string, mixed>
     */
    public function dispatchAction(
        string $action,
        array $body,
        Security $security,
        array $config
    ): array {
        $services = new Core\ServiceContainer($security, $config);
        return $this->dispatch($action, $body, $services);
    }

    /**
     * @param array<string, mixed> $body
     * @return array<string, mixed>
     */
    private function dispatch(
        string $action,
        array $body,
        Core\ServiceContainer $services
    ): array {
        return match ($action) {
            'health' => $services->system()->getHealth(),

            'cache.stats' => (static function (array $cfg): array {
                $papihostCacheStatsConfig = $cfg;
                /** @var mixed $stats */
                $stats = include PAPIHOST_BIN_DIR . '/jobs/cache_stats.php';
                return is_array($stats) ? $stats : ['ok' => false, 'error' => 'Unable to collect cache stats.'];
            })($services->config()),

            'files.list' => [
                'path' => (string) ($body['path'] ?? $_GET['path'] ?? ''),
                'entries' => $services->files()->listDirectory(
                    (string) ($body['path'] ?? $_GET['path'] ?? ''),
                    (bool) ($body['recursive'] ?? false),
                    max(0, min(5, (int) ($body['max_depth'] ?? 2)))
                ),
            ],

            'files.read' => $services->files()->readFile((string) ($body['path'] ?? $_GET['path'] ?? '')),

            'files.write' => $services->files()->writeFile(
                (string) ($body['path'] ?? ''),
                (string) ($body['content'] ?? ''),
                (($body['encoding'] ?? 'utf-8') === 'base64'),
                (bool) ($body['backup'] ?? true)
            ),

            'files.delete' => $services->files()->deletePath(
                (string) ($body['path'] ?? ''),
                (bool) ($body['recursive'] ?? false)
            ),

            'files.mkdir' => $services->files()->makeDirectory((string) ($body['path'] ?? '')),

            'files.search' => [
                'query' => (string) ($body['query'] ?? ''),
                'matches' => $services->files()->searchFiles(
                    (string) ($body['query'] ?? ''),
                    (string) ($body['path'] ?? ''),
                    max(1, min(100, (int) ($body['max_results'] ?? 40)))
                ),
            ],

            'deploy.bundle' => $services->deployer()->deployBundle(
                is_array($body['files'] ?? null) ? $body['files'] : [],
                (string) ($body['label'] ?? ''),
                (bool) ($body['clear_opcache'] ?? true)
            ),

            'deploy.zip.stage' => $services->deployer()->stageZipChunk($body),

            'deploy.zip' => $services->deployer()->deployZip($body),

            'deploy.zip.url' => $services->deployer()->deployZipFromUrl($body),

            'deploy.releases' => $services->deployer()->listReleases((int) ($body['limit'] ?? $_GET['limit'] ?? 30)),

            'agent.upgrade' => $services->deployer()->upgradeAgent($body),

            'agent.rollback' => $services->deployer()->rollbackAgent((string) ($body['snapshot_id'] ?? '')),

            'backups.list' => ['backups' => $services->deployer()->listBackups()],

            'backups.rollback' => $services->deployer()->rollback(
                (string) ($body['snapshot_id'] ?? ''),
                true,
                array_key_exists('allow_agent_snapshots', $body) ? (bool) $body['allow_agent_snapshots'] : true
            ),

            'db.tables' => $services->database()->listTables(),

            'db.describe' => $services->database()->describeTable((string) ($body['table'] ?? $_GET['table'] ?? '')),

            'db.query' => $services->database()->executeQuery(
                (string) ($body['sql'] ?? ''),
                is_array($body['params'] ?? null) ? $body['params'] : [],
                (int) ($body['max_rows'] ?? 100)
            ),

            // --- MariaDB Multi-Database Registry & Site/Workspace Access Governance ---
            'db.mariadb.capabilities' => $services->mariadb()->getCapabilities(),

            'db.mariadb.list' => $services->mariadb()->listDatabases(),

            'db.mariadb.upsert' => $services->mariadb()->upsertDatabase($body),

            'db.mariadb.delete' => $services->mariadb()->deleteDatabase(
                (string) ($body['alias'] ?? '')
            ),

            'db.mariadb.test' => $services->mariadb()->testConnection(
                (string) ($body['alias'] ?? $_GET['alias'] ?? '')
            ),

            'db.mariadb.grants.list' => $services->mariadb()->listGrants(
                isset($body['database_alias']) ? (string) $body['database_alias'] : (isset($_GET['database_alias']) ? (string) $_GET['database_alias'] : null),
                isset($body['target_type']) ? (string) $body['target_type'] : (isset($_GET['target_type']) ? (string) $_GET['target_type'] : null),
                isset($body['target_id']) ? (string) $body['target_id'] : (isset($_GET['target_id']) ? (string) $_GET['target_id'] : null)
            ),

            'db.mariadb.grants.set' => $services->mariadb()->setGrant($body),

            'db.mariadb.grants.revoke' => $services->mariadb()->revokeGrant($body),

            'db.mariadb.tables' => $services->mariadb()->listTables(
                (string) ($body['alias'] ?? $_GET['alias'] ?? '')
            ),

            'db.mariadb.describe' => $services->mariadb()->describeTable(
                (string) ($body['alias'] ?? $_GET['alias'] ?? ''),
                (string) ($body['table'] ?? $_GET['table'] ?? '')
            ),

            'db.mariadb.query' => $services->mariadb()->executeQuery(
                (string) ($body['alias'] ?? ''),
                (string) ($body['sql'] ?? ''),
                is_array($body['params'] ?? null) ? $body['params'] : [],
                (int) ($body['max_rows'] ?? 100)
            ),

            'logs.tail' => $services->system()->tailLogs(
                (int) ($body['lines'] ?? $_GET['lines'] ?? 80),
                (string) ($body['source'] ?? $_GET['source'] ?? 'php')
            ),

            'cron.list' => ['jobs' => $services->system()->listCronJobs()],

            'cron.run' => $services->system()->runCronJob((string) ($body['job_id'] ?? '')),

            'heartbeat.stats' => $services->heartbeat()->getStats(
                (int) ($body['limit'] ?? $_GET['limit'] ?? 50)
            ),

            'notfound.stats' => $services->notFound()->getStats(
                (string) ($body['category'] ?? $_GET['category'] ?? ''),
                (string) ($body['host'] ?? $_GET['host'] ?? ''),
                (int) ($body['limit'] ?? $_GET['limit'] ?? 100)
            ),

            'notfound.compact' => $services->notFound()->compactSpool(),

            // --- Outbound Email ---
            'email.policy' => $services->mail()->getPolicy(),

            'email.logs' => $services->mail()->listLogs((int) ($body['limit'] ?? $_GET['limit'] ?? 50)),

            'email.status' => $services->mail()->getDeliveryStatus(
                (string) ($body['id'] ?? $body['message_id'] ?? $_GET['id'] ?? '')
            ),

            'email.send' => $services->mail()->sendEmail(
                $body,
                (string) ($body['actor'] ?? 'mcp'),
                $services->workspaces(),
                isset($body['member_id']) && is_string($body['member_id']) ? trim($body['member_id']) : null
            ),

            // --- Scheduled Webhooks HTTP Tick ---
            'schedules.tick' => $services->schedules()->tickDueSchedules(
                (int) ($body['limit'] ?? 20)
            ),

            // --- Members Management ---
            'members.list' => $services->members()->listMembers(
                (string) ($body['search'] ?? $_GET['search'] ?? ''),
                (string) ($body['status'] ?? $_GET['status'] ?? ''),
                $services->workspaces()
            ),

            'members.get' => $services->members()->getMember(
                (string) ($body['member_id'] ?? $body['id'] ?? ''),
                $services->workspaces()
            ),

            'members.create' => $services->members()->createMember($body, $services->workspaces()),

            'members.update' => $services->members()->updateMember(
                (string) ($body['member_id'] ?? $body['id'] ?? ''),
                $body,
                $services->workspaces()
            ),

            'members.delete' => $services->members()->deleteMember(
                (string) ($body['member_id'] ?? $body['id'] ?? ''),
                (bool) ($body['purge_workspace'] ?? true),
                $services->workspaces()
            ),

            'members.grant_admin' => $services->members()->grantAdminRole(
                (string) ($body['member_id'] ?? $body['id'] ?? ''),
                $body,
                $services->workspaces()
            ),

            'members.revoke_admin' => $services->members()->revokeAdminRole(
                (string) ($body['member_id'] ?? $body['id'] ?? ''),
                $services->workspaces()
            ),

            // --- Direct PHP MCP Token Registry ---
            'tokens.list' => $services->members()->listTokens(
                (string) ($body['member_id'] ?? $_GET['member_id'] ?? ''),
                (bool) ($body['include_revoked'] ?? false)
            ),

            'tokens.create' => $services->members()->createToken(
                $body,
                (string) ($body['actor'] ?? 'root_admin')
            ),

            'tokens.revoke' => $services->members()->revokeToken(
                (string) ($body['token_id'] ?? $body['id'] ?? ''),
                is_string($body['required_scope'] ?? null) && $body['required_scope'] !== ''
                    ? (string) $body['required_scope']
                    : null
            ),

            // --- Virtual Workspaces (SQLite Databases + ZIP VFS) ---
            'workspace.status' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->getWorkspaceStatus($memberId, $quota)
            ),

            'workspace.db.list' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->listDatabases($memberId, $quota)
            ),

            'workspace.db.create' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->createDatabase(
                    $memberId,
                    (string) ($body['db_name'] ?? ''),
                    $quota
                )
            ),

            'workspace.db.drop' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->dropDatabase(
                    $memberId,
                    (string) ($body['db_name'] ?? ''),
                    $quota
                )
            ),

            'workspace.db.query' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->queryDatabase(
                    $memberId,
                    (string) ($body['db_name'] ?? 'main'),
                    (string) ($body['mode'] ?? 'tables'),
                    $body,
                    $quota
                )
            ),

            'workspace.db.query_readonly' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->queryDatabaseReadOnly(
                    $memberId,
                    (string) ($body['db_name'] ?? 'main'),
                    (string) ($body['sql'] ?? ''),
                    is_array($body['params'] ?? null) ? $body['params'] : [],
                    (int) ($body['max_rows'] ?? 500),
                    $quota
                )
            ),

            'workspace.db.batch' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->batchDatabase(
                    $memberId,
                    (string) ($body['db_name'] ?? 'main'),
                    is_array($body['statements'] ?? null) ? $body['statements'] : [],
                    (bool) ($body['auto_create'] ?? false),
                    (bool) ($body['dry_run'] ?? false),
                    (bool) ($body['read_only'] ?? false),
                    $quota
                )
            ),

            'workspace.db.info' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->getDatabaseInfo(
                    $memberId,
                    (string) ($body['db_name'] ?? 'main')
                )
            ),

            'workspace.db.backup_to_vfs' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->backupDatabaseToVfs(
                    $memberId,
                    (string) ($body['db_name'] ?? 'main'),
                    (string) ($body['vfs_path'] ?? ''),
                    (bool) ($body['dry_run'] ?? false),
                    $quota
                )
            ),

            'workspace.mariadb.list' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->mariadb()->listWorkspaceDatabases($memberId)
            ),

            'workspace.mariadb.query' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->mariadb()->executeWorkspaceQuery(
                    $memberId,
                    (string) ($body['alias'] ?? ''),
                    (string) ($body['mode'] ?? 'tables'),
                    $body
                )
            ),

            'workspace.mariadb.batch' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->mariadb()->executeWorkspaceBatch(
                    $memberId,
                    (string) ($body['alias'] ?? ''),
                    is_array($body['statements'] ?? null) ? $body['statements'] : [],
                    (bool) ($body['dry_run'] ?? false),
                    (bool) ($body['read_only'] ?? false)
                )
            ),

            'workspace.vfs.list' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->listVfs(
                    $memberId,
                    (string) ($body['prefix'] ?? ''),
                    (string) ($body['search'] ?? ''),
                    $quota
                )
            ),

            'workspace.vfs.read' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->readVfsFile(
                    $memberId,
                    (string) ($body['path'] ?? '')
                )
            ),

            'workspace.vfs.stat' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->statVfsFile(
                    $memberId,
                    (string) ($body['path'] ?? '')
                )
            ),

            'workspace.vfs.write' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->writeVfsFile(
                    $memberId,
                    (string) ($body['path'] ?? ''),
                    (string) ($body['content'] ?? ''),
                    (($body['encoding'] ?? 'utf-8') === 'base64'),
                    $quota,
                    $body
                )
            ),

            'workspace.vfs.write_batch' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->writeVfsFilesBatch(
                    $memberId,
                    is_array($body['files'] ?? null)
                        ? $body['files']
                        : (is_array($body['items'] ?? null) ? $body['items'] : []),
                    $quota,
                    $body
                )
            ),

            'workspace.vfs.move' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->moveVfsFile(
                    $memberId,
                    (string) ($body['from_path'] ?? $body['from'] ?? ''),
                    (string) ($body['to_path'] ?? $body['to'] ?? ''),
                    array_key_exists('overwrite', $body) ? (bool) $body['overwrite'] : true,
                    (bool) ($body['dry_run'] ?? false)
                )
            ),

            'workspace.vfs.search' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->searchVfsFiles(
                    $memberId,
                    (string) ($body['query'] ?? ''),
                    (string) ($body['prefix'] ?? ''),
                    (bool) ($body['is_regex'] ?? false),
                    (bool) ($body['case_sensitive'] ?? false),
                    (int) ($body['max_results'] ?? 40)
                )
            ),

            'workspace.vfs.presign_download' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->presignVfsDownload(
                    $memberId,
                    (string) ($body['path'] ?? ''),
                    (int) ($body['expires_in_seconds'] ?? $body['ttl_seconds'] ?? 900)
                )
            ),

            'workspace.vfs.presign_upload' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->presignVfsUpload(
                    $memberId,
                    (string) ($body['path'] ?? ''),
                    [
                        'expires_in_seconds' => (int) ($body['expires_in_seconds'] ?? $body['ttl_seconds'] ?? 900),
                        'max_bytes' => $body['max_bytes'] ?? null,
                        'expected_sha256' => $body['expected_sha256'] ?? $body['sha256'] ?? '',
                        'overwrite' => array_key_exists('overwrite', $body) ? (bool) $body['overwrite'] : true,
                    ]
                )
            ),

            'workspace.vfs.delete' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->deleteVfsPath(
                    $memberId,
                    (string) ($body['path'] ?? ''),
                    (bool) ($body['recursive'] ?? false),
                    $quota,
                    (bool) ($body['dry_run'] ?? false)
                )
            ),

            'workspace.vfs.export' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->exportVfsZip($memberId, $quota)
            ),

            'workspace.vfs.import' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->importVfsZip(
                    $memberId,
                    (string) ($body['zip_base64'] ?? ''),
                    (string) ($body['mode'] ?? 'replace'),
                    $quota
                )
            ),

            // --- Workspace KV / TTL Store ---
            'workspace.kv.get' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->kv()->get($memberId, (string) ($body['key'] ?? ''))
            ),

            'workspace.kv.set' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->kv()->set(
                    $memberId,
                    (string) ($body['key'] ?? ''),
                    $body['value'] ?? null,
                    isset($body['ttl_seconds']) && is_numeric($body['ttl_seconds']) ? (int) $body['ttl_seconds'] : null,
                    (bool) ($body['dry_run'] ?? false)
                )
            ),

            'workspace.kv.incr' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->kv()->incr(
                    $memberId,
                    (string) ($body['key'] ?? ''),
                    (int) ($body['delta'] ?? 1),
                    isset($body['ttl_seconds']) && is_numeric($body['ttl_seconds']) ? (int) $body['ttl_seconds'] : null,
                    (string) ($body['ttl_mode'] ?? 'fixed'),
                    (bool) ($body['dry_run'] ?? false)
                )
            ),

            'workspace.kv.delete' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->kv()->delete(
                    $memberId,
                    (string) ($body['key'] ?? ''),
                    (bool) ($body['dry_run'] ?? false)
                )
            ),

            'workspace.kv.list' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->kv()->list(
                    $memberId,
                    (string) ($body['prefix'] ?? ''),
                    (int) ($body['limit'] ?? 100)
                )
            ),

            // --- Workspace Scheduled Webhooks & Signed Webhook ---
            'workspace.schedule.create' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->schedules()->createSchedule(
                    $memberId,
                    $body,
                    (bool) ($body['dry_run'] ?? false)
                )
            ),

            'workspace.schedule.list' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->schedules()->listSchedules(
                    $memberId,
                    (string) ($body['status'] ?? '')
                )
            ),

            'workspace.schedule.delete' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->schedules()->deleteSchedule(
                    $memberId,
                    (string) ($body['schedule_id'] ?? $body['id'] ?? ''),
                    (bool) ($body['dry_run'] ?? false)
                )
            ),

            'workspace.schedule.runs' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->schedules()->listRuns(
                    $memberId,
                    (string) ($body['schedule_id'] ?? $body['id'] ?? ''),
                    (int) ($body['limit'] ?? 30)
                )
            ),

            'workspace.schedule.run_now' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->schedules()->runNow(
                    $memberId,
                    (string) ($body['schedule_id'] ?? $body['id'] ?? ''),
                    (bool) ($body['dry_run'] ?? false),
                    (bool) ($body['reset_dead_letter'] ?? false)
                )
            ),

            'workspace.schedule.replay' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->schedules()->replaySchedule(
                    $memberId,
                    (string) ($body['schedule_id'] ?? $body['id'] ?? ''),
                    (bool) ($body['run_immediately'] ?? false),
                    (bool) ($body['dry_run'] ?? false)
                )
            ),

            'workspace.webhook.send' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->schedules()->sendWebhook(
                    $memberId,
                    $body,
                    (bool) ($body['dry_run'] ?? false)
                )
            ),

            // --- Multi-Domain Management (Root Admin) ---
            'domains.list' => $services->domains()->listDomains(
                (string) ($body['search'] ?? $_GET['search'] ?? ''),
                (string) ($body['mode'] ?? $_GET['mode'] ?? '')
            ),

            'domains.get' => $services->domains()->getDomain(
                (string) ($body['host'] ?? $_GET['host'] ?? ''),
                (bool) ($body['include_html'] ?? false)
            ),

            'domains.upsert' => $services->domains()->upsertDomain($body),

            'domains.delete' => $services->domains()->deleteDomain(
                (string) ($body['host'] ?? '')
            ),

            'domains.html.get' => $services->domains()->getHtml(
                (string) ($body['host'] ?? $_GET['host'] ?? '')
            ),

            'domains.html.set' => $services->domains()->setHtml(
                (string) ($body['host'] ?? ''),
                (string) ($body['html'] ?? '')
            ),

            'domains.cache.purge' => $services->domains()->purgeCache(
                (string) ($body['host'] ?? '')
            ),

            'domains.test_proxy' => $this->handleTestProxy($body, $services),

            'domains.zip.stage' => $services->domains()->stageZip($body),

            'domains.zip.fetch_url' => $services->domains()->fetchZipFromUrl(
                (string) ($body['url'] ?? ''),
                isset($body['branch']) && is_string($body['branch']) ? (string) $body['branch'] : null,
                isset($body['sha256']) && is_string($body['sha256']) ? (string) $body['sha256'] : null
            ),

            'domains.zip.inspect' => $services->domains()->inspectZip(
                isset($body['upload_id']) && is_string($body['upload_id'])
                    ? (string) $body['upload_id']
                    : (isset($_GET['upload_id']) && is_string($_GET['upload_id']) ? (string) $_GET['upload_id'] : null),
                isset($body['host']) && is_string($body['host'])
                    ? (string) $body['host']
                    : (isset($_GET['host']) && is_string($_GET['host']) ? (string) $_GET['host'] : null),
                isset($body['zip_docroot']) && is_string($body['zip_docroot'])
                    ? (string) $body['zip_docroot']
                    : null
            ),

            'domains.zip.publish' => $services->domains()->publishZip($body),

            'domains.zip.docroot' => $services->domains()->setZipDocroot(
                (string) ($body['host'] ?? ''),
                (string) ($body['zip_docroot'] ?? ''),
                array_key_exists('zip_spa_fallback', $body) ? (bool) $body['zip_spa_fallback'] : null
            ),

            'domains.plugin_site.deploy' => $services->plugins()->deploySiteAppToDomain(
                $body,
                $services->domains(),
                (string) ($body['actor'] ?? 'admin')
            ),

            'domains.plugin_site.bind' => $services->domains()->bindPluginSite(
                $body,
                $services->plugins(),
                (string) ($body['actor'] ?? 'admin')
            ),

            'domains.plugin_site.rollback' => $services->domains()->rollbackPluginSite(
                (string) ($body['host'] ?? ''),
                $services->plugins(),
                (string) ($body['actor'] ?? 'admin')
            ),

            // --- Domain Forms (JSON Schema v1, ZIP/Proxy Sync, Overrides & Submissions) ---
            'domains.forms.schema' => Forms\FormSchemaValidator::getSchemaMetadata(),

            'domains.forms.capabilities' => $services->forms()->getCapabilities(),

            'domains.forms.validate' => Forms\FormSchemaValidator::validate(
                is_array($body['spec'] ?? null)
                    ? $body['spec']
                    : (string) ($body['spec_json'] ?? $body['json'] ?? '')
            ),

            'domains.forms.list' => $services->forms()->listDomainForms(
                (string) ($body['host'] ?? $_GET['host'] ?? '')
            ),

            'domains.forms.get' => $services->forms()->getDomainForm(
                (string) ($body['host'] ?? $_GET['host'] ?? ''),
                (string) ($body['form_id'] ?? $_GET['form_id'] ?? '')
            ),

            'domains.forms.upsert' => $services->forms()->upsertDomainForm(
                (string) ($body['host'] ?? ''),
                is_array($body['spec'] ?? null)
                    ? $body['spec']
                    : (string) ($body['spec_json'] ?? $body['json'] ?? '')
            ),

            'domains.forms.delete' => $services->forms()->deleteDomainForm(
                (string) ($body['host'] ?? ''),
                (string) ($body['form_id'] ?? ''),
                (bool) ($body['include_synced'] ?? false)
            ),

            'domains.forms.sync' => $services->forms()->syncDomainForms(
                (string) ($body['host'] ?? ''),
                is_array($body['form_ids'] ?? null) ? array_values(array_map('strval', $body['form_ids'])) : []
            ),

            'domains.forms.submissions' => $services->forms()->listSubmissions(
                (string) ($body['host'] ?? $_GET['host'] ?? ''),
                (string) ($body['form_id'] ?? $_GET['form_id'] ?? ''),
                (int) ($body['limit'] ?? $_GET['limit'] ?? 50),
                (int) ($body['offset'] ?? $_GET['offset'] ?? 0)
            ),

            // --- ZIP Plugin Ecosystem ---
            'plugins.schema' => $services->plugins()->getSchema(),

            'plugins.capabilities' => $services->plugins()->getCapabilities(),

            'plugins.validate' => $services->plugins()->validateManifest($body),

            'plugins.list' => $services->plugins()->listPlugins([
                'status' => (string) ($body['status'] ?? $_GET['status'] ?? 'all'),
                'search' => (string) ($body['search'] ?? $_GET['search'] ?? ''),
            ]),

            'plugins.get' => $services->plugins()->getPlugin(
                (string) ($body['slug'] ?? $_GET['slug'] ?? '')
            ),

            'plugins.zip.stage' => $services->plugins()->stageZipChunk($body),

            'plugins.zip.fetch_url' => $services->plugins()->fetchZipFromUrl($body),

            'plugins.zip.inspect' => $services->plugins()->inspectZip($body),

            'plugins.install' => $services->plugins()->installPlugin(
                $body,
                (string) ($body['actor'] ?? 'admin')
            ),

            'plugins.enable' => $services->plugins()->enablePlugin(
                (string) ($body['slug'] ?? ''),
                (string) ($body['actor'] ?? 'admin')
            ),

            'plugins.disable' => $services->plugins()->disablePlugin(
                (string) ($body['slug'] ?? ''),
                (string) ($body['actor'] ?? 'admin')
            ),

            'plugins.settings.set' => $services->plugins()->updateSettings(
                (string) ($body['slug'] ?? ''),
                is_array($body['settings'] ?? null) ? $body['settings'] : [],
                (string) ($body['actor'] ?? 'admin')
            ),

            'plugins.rollback' => $services->plugins()->rollbackPlugin(
                (string) ($body['slug'] ?? ''),
                (string) ($body['actor'] ?? 'admin')
            ),

            'plugins.uninstall' => $services->plugins()->uninstallPlugin(
                (string) ($body['slug'] ?? ''),
                (bool) ($body['purge_data'] ?? false),
                (string) ($body['actor'] ?? 'admin')
            ),

            'plugins.events' => $services->plugins()->listEvents([
                'slug' => isset($body['slug']) && is_string($body['slug'])
                    ? (string) $body['slug']
                    : (isset($_GET['slug']) && is_string($_GET['slug']) ? (string) $_GET['slug'] : null),
                'limit' => (int) ($body['limit'] ?? $_GET['limit'] ?? 50),
            ]),

            'plugins.test' => $services->plugins()->testPlugin(
                (string) ($body['slug'] ?? $_GET['slug'] ?? '')
            ),

            'plugins.scope.set' => $services->plugins()->setDomainScope(
                $body,
                (string) ($body['actor'] ?? 'admin')
            ),

            'plugins.registry.list' => $services->plugins()->listRegistry([
                'registry_url' => (string) ($body['registry_url'] ?? $_GET['registry_url'] ?? ''),
                'search' => (string) ($body['search'] ?? $_GET['search'] ?? ''),
                'category' => (string) ($body['category'] ?? $_GET['category'] ?? ''),
                'refresh' => (bool) ($body['refresh'] ?? false),
            ]),

            'plugins.updates.check' => $services->plugins()->checkUpdates([
                'registry_url' => (string) ($body['registry_url'] ?? $_GET['registry_url'] ?? ''),
            ]),

            'plugins.mcp.tools' => [
                'ok' => true,
                'tools' => $services->pluginRuntime()->listActiveMcpTools(),
            ],

            'plugins.mcp.call' => $services->pluginRuntime()->callMcpTool(
                (string) ($body['tool_name'] ?? $body['name'] ?? ''),
                is_array($body['arguments'] ?? null) ? $body['arguments'] : [],
                $services->security()->isReadOnly()
            ),

            // --- Agent Hub: Shared Best Practices & Feature Requests (SQLite default + optional MariaDB binding) ---
            'hub.storage.status' => $services->hub()->getStorageStatus(),

            'hub.storage.configure' => $services->hub()->configureStorage(
                $body,
                (string) (is_array($body['_actor_context'] ?? null) ? ($body['_actor_context']['actor'] ?? 'root_admin') : ($body['actor'] ?? 'root_admin'))
            ),

            'hub.digest' => $services->hub()->getHubDigest(
                $body,
                is_array($body['_actor_context'] ?? null) ? $body['_actor_context'] : ['tier' => 'root_admin', 'actor' => 'hmac_admin']
            ),

            'hub.activity' => $services->hub()->getHubActivity(
                $body,
                is_array($body['_actor_context'] ?? null) ? $body['_actor_context'] : ['tier' => 'root_admin', 'actor' => 'hmac_admin']
            ),

            'hub.kb.onboarding' => $services->hub()->getOnboardingBundle(
                is_array($body['_actor_context'] ?? null) ? $body['_actor_context'] : ['tier' => 'root_admin', 'actor' => 'hmac_admin']
            ),

            'hub.kb.search' => $services->hub()->searchStandards(
                $body,
                is_array($body['_actor_context'] ?? null) ? $body['_actor_context'] : ['tier' => 'root_admin', 'actor' => 'hmac_admin']
            ),

            'hub.kb.get' => $services->hub()->getStandard(
                (string) ($body['slug'] ?? $body['id'] ?? $_GET['slug'] ?? ''),
                array_key_exists('include_revisions', $body) ? (bool) $body['include_revisions'] : true,
                is_array($body['_actor_context'] ?? null) ? $body['_actor_context'] : ['tier' => 'root_admin', 'actor' => 'hmac_admin']
            ),

            'hub.kb.batch_get' => $services->hub()->getStandardsBatch(
                is_array($body['slugs'] ?? null) ? $body['slugs'] : [],
                array_key_exists('include_revisions', $body) ? (bool) $body['include_revisions'] : false,
                is_array($body['_actor_context'] ?? null) ? $body['_actor_context'] : ['tier' => 'root_admin', 'actor' => 'hmac_admin']
            ),

            'hub.kb.export_bundle' => $services->hub()->exportStandardsBundle(
                $body,
                is_array($body['_actor_context'] ?? null) ? $body['_actor_context'] : ['tier' => 'root_admin', 'actor' => 'hmac_admin']
            ),

            'hub.kb.adoption_status' => $services->hub()->getProjectAdoptionStatus(
                $body,
                is_array($body['_actor_context'] ?? null) ? $body['_actor_context'] : ['tier' => 'root_admin', 'actor' => 'hmac_admin']
            ),

            'hub.kb.publish' => $services->hub()->publishStandard(
                $body,
                is_array($body['_actor_context'] ?? null) ? $body['_actor_context'] : ['tier' => 'root_admin', 'actor' => 'hmac_admin']
            ),

            'hub.kb.endorse' => $services->hub()->endorseStandard(
                $body,
                is_array($body['_actor_context'] ?? null) ? $body['_actor_context'] : ['tier' => 'root_admin', 'actor' => 'hmac_admin']
            ),

            'hub.kb.tags' => $services->hub()->listStandardTags(
                is_array($body['_actor_context'] ?? null) ? $body['_actor_context'] : ['tier' => 'root_admin', 'actor' => 'hmac_admin']
            ),

            'hub.kb.review' => $services->hub()->reviewStandard(
                $body,
                is_array($body['_actor_context'] ?? null) ? $body['_actor_context'] : ['tier' => 'root_admin', 'actor' => 'hmac_admin']
            ),

            'hub.kb.review_batch' => $services->hub()->reviewStandardsBatch(
                $body,
                is_array($body['_actor_context'] ?? null) ? $body['_actor_context'] : ['tier' => 'root_admin', 'actor' => 'hmac_admin']
            ),

            'hub.features.search' => $services->hub()->searchFeatureRequests($body),

            'hub.features.get' => $services->hub()->getFeatureRequest(
                (string) ($body['id'] ?? $body['feature_id'] ?? $body['slug'] ?? $_GET['id'] ?? '')
            ),

            'hub.features.request' => $services->hub()->createFeatureRequest(
                $body,
                is_array($body['_actor_context'] ?? null) ? $body['_actor_context'] : ['tier' => 'root_admin', 'actor' => 'hmac_admin']
            ),

            'hub.features.vote' => $services->hub()->voteFeatureRequest(
                $body,
                is_array($body['_actor_context'] ?? null) ? $body['_actor_context'] : ['tier' => 'root_admin', 'actor' => 'hmac_admin']
            ),

            'hub.features.comment' => $services->hub()->commentOnFeatureRequest(
                $body,
                is_array($body['_actor_context'] ?? null) ? $body['_actor_context'] : ['tier' => 'root_admin', 'actor' => 'hmac_admin']
            ),

            'hub.features.triage' => $services->hub()->triageFeatureRequest(
                $body,
                is_array($body['_actor_context'] ?? null) ? $body['_actor_context'] : ['tier' => 'root_admin', 'actor' => 'hmac_admin']
            ),

            default => throw new \InvalidArgumentException('Unknown API action: ' . $action),
        };
    }

    /**
     * Verifies an active member and invokes a workspace operation with resolved member ID and quota.
     *
     * @param array<string, mixed> $body
     * @param callable(string, int, WorkspaceManager): array<string, mixed> $handler
     * @return array<string, mixed>
     */
    private function withActiveMember(array $body, Core\ServiceContainer $services, callable $handler): array
    {
        $member = $services->members()->assertActiveMember((string) ($body['member_id'] ?? ''));
        return $handler((string) $member['id'], (int) $member['quota_bytes'], $services->workspaces());
    }

    /**
     * @param array<string, mixed> $body
     * @return array<string, mixed>
     */
    private function handleTestProxy(array $body, Core\ServiceContainer $services): array
    {
        $dm = $services->domains();
        $targetUrl = trim((string) ($body['proxy_target_url'] ?? $body['url'] ?? ''));
        $host = trim((string) ($body['host'] ?? ''));
        if ($targetUrl === '' && $host !== '') {
            $existing = $dm->getDomain($host, false);
            $targetUrl = trim((string) ($existing['domain']['proxy_target_url'] ?? ''));
        }
        if ($targetUrl === '') {
            throw new \InvalidArgumentException('proxy_target_url (or a registered proxy host) is required.');
        }

        $blocked = array_keys($dm->registry()->all());
        if ($host !== '') {
            $blocked[] = strtolower($host);
        }
        $timeout = max(1, min(15, (int) ($body['timeout_sec'] ?? 8)));
        return $services->reverseProxy()->probeUpstream($targetUrl, $blocked, $timeout);
    }

    /**
     * @param array<string, mixed> $payload
     */
    private function sendJson(int $status, array $payload): never
    {
        http_response_code($status);
        echo json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        exit;
    }
}
