<?php
declare(strict_types=1);

/**
 * PapiHost Scheduled Cron Runner
 *
 * Usage (CLI crontab):
 *   php /path/to/papihost/cron.php <job_id>
 *
 * Usage (HTTP webhook with HMAC-SHA256 headers):
 *   POST /cron.php?job_id=<job_id>
 */

require_once __DIR__ . '/src/Security.php';
require_once __DIR__ . '/src/SystemInspector.php';

use PapiHost\Security;
use PapiHost\SystemInspector;

$configPath = __DIR__ . '/config.php';
if (!is_file($configPath)) {
    fwrite(STDERR, "Missing config.php\n");
    exit(1);
}

/** @var array<string, mixed> $config */
$config = require $configPath;
$security = new Security($config);
$inspector = new SystemInspector($security, $config);

if (PHP_SAPI === 'cli') {
    $jobId = (string) ($argv[1] ?? '');
    if ($jobId === '') {
        echo json_encode(['ok' => true, 'jobs' => $inspector->listCronJobs()], JSON_PRETTY_PRINT) . "\n";
        exit(0);
    }
    try {
        $result = $inspector->runCronJob($jobId);
        $security->writeAuditLog('cron.cli.' . $jobId, 'ok');
        echo json_encode(['ok' => true, 'data' => $result], JSON_PRETTY_PRINT) . "\n";
        exit(0);
    } catch (\Throwable $e) {
        $security->writeAuditLog('cron.cli.' . $jobId, 'error', ['message' => $e->getMessage()]);
        fwrite(STDERR, $e->getMessage() . "\n");
        exit(1);
    }
}

header('Content-Type: application/json; charset=utf-8');
$rawBody = (string) file_get_contents('php://input');
$auth = $security->authenticateRequest((string) ($_SERVER['REQUEST_METHOD'] ?? 'POST'), 'cron.run', $rawBody);
if (!$auth['ok']) {
    http_response_code($auth['status']);
    echo json_encode(['ok' => false, 'error' => $auth['error'] ?? 'Unauthorized']);
    exit;
}

$jobId = trim((string) ($_GET['job_id'] ?? ''));
if ($jobId === '' && $rawBody !== '') {
    $decoded = json_decode($rawBody, true);
    if (is_array($decoded)) {
        $jobId = trim((string) ($decoded['job_id'] ?? ''));
    }
}

try {
    $result = $inspector->runCronJob($jobId);
    $security->writeAuditLog('cron.http.' . $jobId, 'ok');
    echo json_encode(['ok' => true, 'data' => $result]);
} catch (\Throwable $e) {
    $security->writeAuditLog('cron.http.' . $jobId, 'error', ['message' => $e->getMessage()]);
    http_response_code(422);
    echo json_encode(['ok' => false, 'error' => $e->getMessage()]);
}
