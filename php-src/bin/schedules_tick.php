#!/usr/bin/env php
<?php
declare(strict_types=1);

/**
 * CLI & internal cron job: claims and executes all due PapiHost workspace scheduled webhooks.
 *
 * Compatible with:
 * - Hosting crontab:
 *     * * * * * /usr/bin/php /path/to/papihost/bin/schedules_tick.php >/dev/null 2>&1
 * - Internal cron runner (`bin/cron.php schedules_tick`, `/api/cron.run`, or `papihost_run_cron`)
 */

$scriptFilename = isset($_SERVER['SCRIPT_FILENAME']) && is_string($_SERVER['SCRIPT_FILENAME'])
    ? realpath($_SERVER['SCRIPT_FILENAME'])
    : false;
$thisFile = realpath(__FILE__);
$isDirectEntry = ($scriptFilename !== false && $thisFile !== false && $scriptFilename === $thisFile);

if ($isDirectEntry && PHP_SAPI !== 'cli') {
    http_response_code(403);
    header('Content-Type: text/plain; charset=utf-8');
    header('Cache-Control: no-store, max-age=0');
    echo "CLI or internal cron runner access only.\n";
    exit(1);
}

require_once dirname(__DIR__) . '/bootstrap.php';

$runJob = static function (int $limit = 25): array {
    if (!PapiHost\isConfigured()) {
        throw new \RuntimeException('PapiHost is not configured yet.');
    }

    $config = PapiHost\loadConfig();
    $security = new PapiHost\Security($config);
    $manager = new PapiHost\ScheduleManager($security, $config);

    return $manager->tickDueSchedules($limit);
};

if ($isDirectEntry) {
    $limit = isset($argv[1]) && is_numeric($argv[1]) ? (int) $argv[1] : 25;
    try {
        $result = $runJob($limit);
        echo json_encode($result, JSON_UNESCAPED_SLASHES) . "\n";
        exit(0);
    } catch (\Throwable $e) {
        fwrite(STDERR, json_encode(['ok' => false, 'error' => $e->getMessage()], JSON_UNESCAPED_SLASHES) . "\n");
        exit(1);
    }
}

return $runJob(25);

