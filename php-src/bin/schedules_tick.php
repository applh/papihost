#!/usr/bin/env php
<?php
declare(strict_types=1);

/**
 * CLI cron job: claims and executes all due PapiHost workspace scheduled webhooks.
 * Example crontab (every minute):
 *   * * * * * /usr/bin/php /path/to/papihost/bin/schedules_tick.php >/dev/null 2>&1
 */

require_once dirname(__DIR__) . '/src/bootstrap.php';

if (!PapiHost\isConfigured()) {
    fwrite(STDERR, "PapiHost is not configured yet.\n");
    exit(1);
}

$config = PapiHost\loadConfig();
$security = new PapiHost\Security($config);
$manager = new PapiHost\ScheduleManager($security, $config);

$limit = isset($argv[1]) && is_numeric($argv[1]) ? (int) $argv[1] : 25;
$result = $manager->tickDueSchedules($limit);

echo json_encode($result, JSON_UNESCAPED_SLASHES) . "\n";
exit(0);
