<?php
declare(strict_types=1);

namespace PapiHost;

/**
 * Central HTTP request kernel for the PapiHost PHP agent.
 * Keeps public/api.php minimal while handling authentication, routing, and JSON responses.
 */
final class Application
{
    public function handleHttpRequest(): never
    {
        header('Content-Type: application/json; charset=utf-8');
        header('X-Content-Type-Options: nosniff');
        header('Cache-Control: no-store, max-age=0');

        try {
            $config = loadConfig();
        } catch (\RuntimeException $e) {
            $status = $e->getCode() >= 400 && $e->getCode() < 600 ? (int) $e->getCode() : 503;
            $this->sendJson($status, ['ok' => false, 'error' => $e->getMessage()]);
        }

        $method = strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET'));
        $action = trim((string) ($_GET['action'] ?? 'health'));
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

        $files = new FileManager($security, $config);
        $deployer = new Deployer($security, $files, $config);
        $database = new DatabaseManager($config);
        $system = new SystemInspector($security, $config);

        try {
            $data = $this->dispatch($action, $body, $files, $deployer, $database, $system);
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
     * @param array<string, mixed> $body
     * @return array<string, mixed>
     */
    private function dispatch(
        string $action,
        array $body,
        FileManager $files,
        Deployer $deployer,
        DatabaseManager $database,
        SystemInspector $system
    ): array {
        return match ($action) {
            'health' => $system->getHealth(),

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
