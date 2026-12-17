#!/usr/bin/env php
<?php
declare(strict_types=1);

/**
 * PapiHost Scheduled CLI Cron Runner (Private — Outside Document Root)
 *
 * Usage (CLI crontab):
 *   php /path/to/papihost/bin/cron.php <job_id>
 *
 * For authenticated HTTP cron execution, send a signed POST request to:
 *   /api.php?action=cron.run
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    header('Content-Type: text/plain; charset=utf-8');
    echo "CLI access only.\n";
    exit(1);
}

require_once dirname(__DIR__) . '/bootstrap.php';

use PapiHost\Security;
use PapiHost\SystemInspector;

try {
    $config = PapiHost\loadConfig();
} catch (\RuntimeException $e) {
    fwrite(STDERR, $e->getMessage() . "\n");
    exit(1);
}

$security = new Security($config);
$inspector = new SystemInspector($security, $config);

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
