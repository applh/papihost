<?php
declare(strict_types=1);

/**
 * PapiHost Plugin Scheduled Cron Tick Job.
 *
 * Allowlisted via config.php `cron_jobs['plugin_cron']` (and built-in fallback
 * in SystemInspector). Dispatches `cron.tick` to all enabled plugins with
 * circuit-breaker fault isolation.
 */

require_once dirname(__DIR__) . '/bootstrap.php';

use PapiHost\Plugins\PluginManager;

$config = PapiHost\loadConfig();
if (($config['plugins']['enabled'] ?? true) === false) {
    return [
        'ok' => true,
        'skipped' => true,
        'reason' => 'Plugins system is disabled in config.php.',
    ];
}

$manager = new PluginManager($config);
$result = $manager->runtime()->runCronTick([
    'source' => PHP_SAPI === 'cli' ? 'cli_cron' : 'http_cron',
]);

return [
    'ok' => true,
    'cron' => $result,
];
