#!/usr/bin/env php
<?php
declare(strict_types=1);

/**
 * PapiHost MCP v1.4 Scheduled Webhooks CLI cron runner.
 *
 * Shared-hosting crontab example (every minute):
 *   * * * * * /usr/bin/php /path/to/papihost/bin/schedules_tick.php >/dev/null 2>&1
 */

$root = dirname(__DIR__);
require_once $root . '/bootstrap.php';

$configFile = $root . '/config/config.php';
if (!is_file($configFile)) {
    fwrite(STDERR, "PapiHost config/config.php not found.\n");
    exit(1);
}

$config = require $configFile;
if (!is_array($config)) {
    fwrite(STDERR, "Invalid PapiHost config/config.php.\n");
    exit(1);
}

$security = new PapiHost\Security($config);
$schedules = new PapiHost\ScheduleManager($security, $config);

$result = $schedules->tickDueSchedules('cron', 25);
if (PHP_SAPI === 'cli') {
    echo json_encode($result, JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT) . "\n";
}

return $result;
