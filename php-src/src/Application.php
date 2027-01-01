<?php
declare(strict_types=1);

namespace PapiHost;

/**
 * Central HTTP request kernel for the PapiHost PHP agent.
 * Invoked via public/index.php -> FrontController for /api and /api/<action>.
 */
final class Application
{
    private ?Actions\ActionRegistry $actionRegistry = null;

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
        // Delegate domain-prefixed actions (domains.*, plugins.*, hub.*, db.mariadb.*, workspace.*)
        // to their lazy PSR-4 autoloaded ActionGroupInterface module.
        $domainResult = $this->actionRegistry()->dispatchRest($action, $body, $services);
        if ($domainResult !== null) {
            return $domainResult;
        }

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

            default => throw new \InvalidArgumentException('Unknown API action: ' . $action),
        };
    }

    private function actionRegistry(): Actions\ActionRegistry
    {
        return $this->actionRegistry ??= new Actions\ActionRegistry();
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
