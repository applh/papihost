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
        $files = new FileManager($security, $config);
        $deployer = new Deployer($security, $files, $config);
        $database = new DatabaseManager($config);
        $system = new SystemInspector($security, $config);
        $mail = new MailService($config);
        $cacheStore = null;
        if (
            $action !== 'cache.stats'
            && extension_loaded('pdo_sqlite')
            && (($config['cache']['enabled'] ?? true) !== false)
        ) {
            try {
                $cacheStore = new Cache\CacheStore(Cache\CacheConfig::fromArray($config));
            } catch (\Throwable) {
                // Non-fatal: versioned sourceHash keys still prevent stale reads if cache store is unavailable
                $cacheStore = null;
            }
        }
        $workspaces = new WorkspaceManager($security, $config, $cacheStore);
        $members = new MemberManager($security, $config);

        return $this->dispatch($action, $body, $files, $deployer, $database, $system, $mail, $members, $workspaces, $security, $config);
    }

    /**
     * @param array<string, mixed> $body
     * @param array<string, mixed> $config
     * @return array<string, mixed>
     */
    private function dispatch(
        string $action,
        array $body,
        FileManager $files,
        Deployer $deployer,
        DatabaseManager $database,
        SystemInspector $system,
        MailService $mail,
        MemberManager $members,
        WorkspaceManager $workspaces,
        Security $security,
        array $config
    ): array {
        return match ($action) {
            'health' => $system->getHealth(),

            'cache.stats' => (static function (array $cfg): array {
                $papihostCacheStatsConfig = $cfg;
                /** @var mixed $stats */
                $stats = include PAPIHOST_BIN_DIR . '/jobs/cache_stats.php';
                return is_array($stats) ? $stats : ['ok' => false, 'error' => 'Unable to collect cache stats.'];
            })($config),

            'files.list' => [
                'path' => (string) ($body['path'] ?? $_GET['path'] ?? ''),
                'entries' => $files->listDirectory(
                    (string) ($body['path'] ?? $_GET['path'] ?? ''),
                    (bool) ($body['recursive'] ?? false),
                    max(0, min(5, (int) ($body['max_depth'] ?? 2)))
                ),
            ],

            'files.read' => $files->readFile((string) ($body['path'] ?? $_GET['path'] ?? '')),

            'files.write' => $files->writeFile(
                (string) ($body['path'] ?? ''),
                (string) ($body['content'] ?? ''),
                (($body['encoding'] ?? 'utf-8') === 'base64'),
                (bool) ($body['backup'] ?? true)
            ),

            'files.delete' => $files->deletePath(
                (string) ($body['path'] ?? ''),
                (bool) ($body['recursive'] ?? false)
            ),

            'files.mkdir' => $files->makeDirectory((string) ($body['path'] ?? '')),

            'files.search' => [
                'query' => (string) ($body['query'] ?? ''),
                'matches' => $files->searchFiles(
                    (string) ($body['query'] ?? ''),
                    (string) ($body['path'] ?? ''),
                    max(1, min(100, (int) ($body['max_results'] ?? 40)))
                ),
            ],

            'deploy.bundle' => $deployer->deployBundle(
                is_array($body['files'] ?? null) ? $body['files'] : [],
                (string) ($body['label'] ?? ''),
                (bool) ($body['clear_opcache'] ?? true)
            ),

            'deploy.zip.stage' => $deployer->stageZipChunk($body),

            'deploy.zip' => $deployer->deployZip($body),

            'deploy.zip.url' => $deployer->deployZipFromUrl($body),

            'deploy.releases' => $deployer->listReleases((int) ($body['limit'] ?? $_GET['limit'] ?? 30)),

            'agent.upgrade' => $deployer->upgradeAgent($body),

            'backups.list' => ['backups' => $deployer->listBackups()],

            'backups.rollback' => $deployer->rollback((string) ($body['snapshot_id'] ?? '')),

            'db.tables' => $database->listTables(),

            'db.describe' => $database->describeTable((string) ($body['table'] ?? $_GET['table'] ?? '')),

            'db.query' => $database->executeQuery(
                (string) ($body['sql'] ?? ''),
                is_array($body['params'] ?? null) ? $body['params'] : [],
                (int) ($body['max_rows'] ?? 100)
            ),

            'logs.tail' => $system->tailLogs(
                (int) ($body['lines'] ?? $_GET['lines'] ?? 80),
                (string) ($body['source'] ?? $_GET['source'] ?? 'php')
            ),

            'cron.list' => ['jobs' => $system->listCronJobs()],

            'cron.run' => $system->runCronJob((string) ($body['job_id'] ?? '')),

            // --- Outbound Email ---
            'email.policy' => $mail->getPolicy(),

            'email.logs' => $mail->listLogs((int) ($body['limit'] ?? $_GET['limit'] ?? 50)),

            'email.send' => $mail->sendEmail($body, (string) ($body['actor'] ?? 'mcp')),

            // --- Members Management ---
            'members.list' => $members->listMembers(
                (string) ($body['search'] ?? $_GET['search'] ?? ''),
                (string) ($body['status'] ?? $_GET['status'] ?? ''),
                $workspaces
            ),

            'members.get' => $members->getMember(
                (string) ($body['member_id'] ?? $body['id'] ?? ''),
                $workspaces
            ),

            'members.create' => $members->createMember($body, $workspaces),

            'members.update' => $members->updateMember(
                (string) ($body['member_id'] ?? $body['id'] ?? ''),
                $body,
                $workspaces
            ),

            'members.delete' => $members->deleteMember(
                (string) ($body['member_id'] ?? $body['id'] ?? ''),
                (bool) ($body['purge_workspace'] ?? true),
                $workspaces
            ),

            'members.grant_admin' => $members->grantAdminRole(
                (string) ($body['member_id'] ?? $body['id'] ?? ''),
                $body,
                $workspaces
            ),

            'members.revoke_admin' => $members->revokeAdminRole(
                (string) ($body['member_id'] ?? $body['id'] ?? ''),
                $workspaces
            ),

            // --- Direct PHP MCP Token Registry ---
            'tokens.list' => $members->listTokens(
                (string) ($body['member_id'] ?? $_GET['member_id'] ?? ''),
                (bool) ($body['include_revoked'] ?? false)
            ),

            'tokens.create' => $members->createToken(
                $body,
                (string) ($body['actor'] ?? 'root_admin')
            ),

            'tokens.revoke' => $members->revokeToken(
                (string) ($body['token_id'] ?? $body['id'] ?? ''),
                is_string($body['required_scope'] ?? null) && $body['required_scope'] !== ''
                    ? (string) $body['required_scope']
                    : null
            ),

            // --- Virtual Workspaces (SQLite Databases + ZIP VFS) ---
            'workspace.status' => (function () use ($body, $members, $workspaces): array {
                $member = $members->assertActiveMember((string) ($body['member_id'] ?? ''));
                return $workspaces->getWorkspaceStatus((string) $member['id'], (int) $member['quota_bytes']);
            })(),

            'workspace.db.list' => (function () use ($body, $members, $workspaces): array {
                $member = $members->assertActiveMember((string) ($body['member_id'] ?? ''));
                return $workspaces->listDatabases((string) $member['id'], (int) $member['quota_bytes']);
            })(),

            'workspace.db.create' => (function () use ($body, $members, $workspaces): array {
                $member = $members->assertActiveMember((string) ($body['member_id'] ?? ''));
                return $workspaces->createDatabase(
                    (string) $member['id'],
                    (string) ($body['db_name'] ?? ''),
                    (int) $member['quota_bytes']
                );
            })(),

            'workspace.db.drop' => (function () use ($body, $members, $workspaces): array {
                $member = $members->assertActiveMember((string) ($body['member_id'] ?? ''));
                return $workspaces->dropDatabase(
                    (string) $member['id'],
                    (string) ($body['db_name'] ?? ''),
                    (int) $member['quota_bytes']
                );
            })(),

            'workspace.db.query' => (function () use ($body, $members, $workspaces): array {
                $member = $members->assertActiveMember((string) ($body['member_id'] ?? ''));
                return $workspaces->queryDatabase(
                    (string) $member['id'],
                    (string) ($body['db_name'] ?? 'main'),
                    (string) ($body['mode'] ?? 'tables'),
                    $body,
                    (int) $member['quota_bytes']
                );
            })(),

            'workspace.vfs.list' => (function () use ($body, $members, $workspaces): array {
                $member = $members->assertActiveMember((string) ($body['member_id'] ?? ''));
                return $workspaces->listVfs(
                    (string) $member['id'],
                    (string) ($body['prefix'] ?? ''),
                    (string) ($body['search'] ?? ''),
                    (int) $member['quota_bytes']
                );
            })(),

            'workspace.vfs.read' => (function () use ($body, $members, $workspaces): array {
                $member = $members->assertActiveMember((string) ($body['member_id'] ?? ''));
                return $workspaces->readVfsFile(
                    (string) $member['id'],
                    (string) ($body['path'] ?? '')
                );
            })(),

            'workspace.vfs.write' => (function () use ($body, $members, $workspaces): array {
                $member = $members->assertActiveMember((string) ($body['member_id'] ?? ''));
                return $workspaces->writeVfsFile(
                    (string) $member['id'],
                    (string) ($body['path'] ?? ''),
                    (string) ($body['content'] ?? ''),
                    (($body['encoding'] ?? 'utf-8') === 'base64'),
                    (int) $member['quota_bytes']
                );
            })(),

            'workspace.vfs.delete' => (function () use ($body, $members, $workspaces): array {
                $member = $members->assertActiveMember((string) ($body['member_id'] ?? ''));
                return $workspaces->deleteVfsPath(
                    (string) $member['id'],
                    (string) ($body['path'] ?? ''),
                    (bool) ($body['recursive'] ?? false),
                    (int) $member['quota_bytes']
                );
            })(),

            'workspace.vfs.export' => (function () use ($body, $members, $workspaces): array {
                $member = $members->assertActiveMember((string) ($body['member_id'] ?? ''));
                return $workspaces->exportVfsZip(
                    (string) $member['id'],
                    (int) $member['quota_bytes']
                );
            })(),

            'workspace.vfs.import' => (function () use ($body, $members, $workspaces): array {
                $member = $members->assertActiveMember((string) ($body['member_id'] ?? ''));
                return $workspaces->importVfsZip(
                    (string) $member['id'],
                    (string) ($body['zip_base64'] ?? ''),
                    (string) ($body['mode'] ?? 'replace'),
                    (int) $member['quota_bytes']
                );
            })(),

            // --- Multi-Domain Management (Root Admin) ---
            'domains.list' => (new Domains\DomainManager($security, $config))->listDomains(
                (string) ($body['search'] ?? $_GET['search'] ?? ''),
                (string) ($body['mode'] ?? $_GET['mode'] ?? '')
            ),

            'domains.get' => (new Domains\DomainManager($security, $config))->getDomain(
                (string) ($body['host'] ?? $_GET['host'] ?? ''),
                (bool) ($body['include_html'] ?? false)
            ),

            'domains.upsert' => (new Domains\DomainManager($security, $config))->upsertDomain($body),

            'domains.delete' => (new Domains\DomainManager($security, $config))->deleteDomain(
                (string) ($body['host'] ?? '')
            ),

            'domains.html.get' => (new Domains\DomainManager($security, $config))->getHtml(
                (string) ($body['host'] ?? $_GET['host'] ?? '')
            ),

            'domains.html.set' => (new Domains\DomainManager($security, $config))->setHtml(
                (string) ($body['host'] ?? ''),
                (string) ($body['html'] ?? '')
            ),

            'domains.cache.purge' => (new Domains\DomainManager($security, $config))->purgeCache(
                (string) ($body['host'] ?? '')
            ),

            'domains.test_proxy' => (function () use ($body, $security, $config): array {
                $dm = new Domains\DomainManager($security, $config);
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
                return (new Domains\ReverseProxyHandler($config))->probeUpstream($targetUrl, $blocked, $timeout);
            })(),

            'domains.zip.stage' => (new Domains\DomainManager($security, $config))->stageZip($body),

            'domains.zip.fetch_url' => (new Domains\DomainManager($security, $config))->fetchZipFromUrl(
                (string) ($body['url'] ?? ''),
                isset($body['branch']) && is_string($body['branch']) ? (string) $body['branch'] : null,
                isset($body['sha256']) && is_string($body['sha256']) ? (string) $body['sha256'] : null
            ),

            'domains.zip.inspect' => (new Domains\DomainManager($security, $config))->inspectZip(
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

            'domains.zip.publish' => (new Domains\DomainManager($security, $config))->publishZip($body),

            'domains.zip.docroot' => (new Domains\DomainManager($security, $config))->setZipDocroot(
                (string) ($body['host'] ?? ''),
                (string) ($body['zip_docroot'] ?? ''),
                array_key_exists('zip_spa_fallback', $body) ? (bool) $body['zip_spa_fallback'] : null
            ),

            // --- Domain Forms (JSON Schema v1, ZIP/Proxy Sync, Overrides & Submissions) ---
            'domains.forms.schema' => Forms\FormSchemaValidator::getSchemaMetadata(),

            'domains.forms.capabilities' => (new Forms\FormManager($security, $config))->getCapabilities(),

            'domains.forms.validate' => Forms\FormSchemaValidator::validate(
                is_array($body['spec'] ?? null)
                    ? $body['spec']
                    : (string) ($body['spec_json'] ?? $body['json'] ?? '')
            ),

            'domains.forms.list' => (new Forms\FormManager($security, $config))->listDomainForms(
                (string) ($body['host'] ?? $_GET['host'] ?? '')
            ),

            'domains.forms.get' => (new Forms\FormManager($security, $config))->getDomainForm(
                (string) ($body['host'] ?? $_GET['host'] ?? ''),
                (string) ($body['form_id'] ?? $_GET['form_id'] ?? '')
            ),

            'domains.forms.upsert' => (new Forms\FormManager($security, $config))->upsertDomainForm(
                (string) ($body['host'] ?? ''),
                is_array($body['spec'] ?? null)
                    ? $body['spec']
                    : (string) ($body['spec_json'] ?? $body['json'] ?? '')
            ),

            'domains.forms.delete' => (new Forms\FormManager($security, $config))->deleteDomainForm(
                (string) ($body['host'] ?? ''),
                (string) ($body['form_id'] ?? ''),
                (bool) ($body['include_synced'] ?? false)
            ),

            'domains.forms.sync' => (new Forms\FormManager($security, $config))->syncDomainForms(
                (string) ($body['host'] ?? ''),
                is_array($body['form_ids'] ?? null) ? array_values(array_map('strval', $body['form_ids'])) : []
            ),

            'domains.forms.submissions' => (new Forms\FormManager($security, $config))->listSubmissions(
                (string) ($body['host'] ?? $_GET['host'] ?? ''),
                (string) ($body['form_id'] ?? $_GET['form_id'] ?? ''),
                (int) ($body['limit'] ?? $_GET['limit'] ?? 50),
                (int) ($body['offset'] ?? $_GET['offset'] ?? 0)
            ),

            default => throw new \InvalidArgumentException('Unknown API action: ' . $action),
        };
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
