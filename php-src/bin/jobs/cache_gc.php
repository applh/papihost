#!/usr/bin/env php
<?php
declare(strict_types=1);

/**
 * PapiHost Cache LRU Garbage Collection Job (Private — Outside Document Root)
 *
 * Compatible with:
 * - IONOS crontab via PapiHost cron runner:
 *     php /path/to/php-src/bin/cron.php cache_gc
 * - Direct CLI invocation:
 *     php /path/to/php-src/bin/jobs/cache_gc.php
 * - Authenticated REST API / MCP (`POST /api/cron.run` or `papihost_run_cron`)
 *
 * Uses a non-blocking exclusive lockfile (`storage/cache/locks/cache_gc.lock`)
 * to prevent overlapping runs across cron schedules or concurrent API triggers.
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

require_once dirname(__DIR__, 2) . '/bootstrap.php';

use PapiHost\Cache\CacheConfig;
use PapiHost\Cache\CacheGarbageCollector;
use PapiHost\Cache\CacheStore;

$runJob = static function (): array {
    $config = PapiHost\loadConfig();
    $cacheConfig = CacheConfig::fromArray($config);

    if (!$cacheConfig->enabled) {
        return [
            'ok' => true,
            'job' => 'cache_gc',
            'skipped' => true,
            'reason' => 'cache_disabled',
        ];
    }

    $locksDir = $cacheConfig->locksDir();
    if (!is_dir($locksDir) && !@mkdir($locksDir, 0750, true) && !is_dir($locksDir)) {
        throw new \RuntimeException(sprintf("Failed to create cache locks directory '%s'.", $locksDir));
    }

    $lockPath = $locksDir . DIRECTORY_SEPARATOR . CacheGarbageCollector::GC_LOCK_NAME;
    $lockHandle = @fopen($lockPath, 'c+');
    if ($lockHandle === false) {
        throw new \RuntimeException(sprintf("Failed to open cache GC lockfile '%s'.", $lockPath));
    }

    @chmod($lockPath, 0640);

    if (!@flock($lockHandle, LOCK_EX | LOCK_NB)) {
        @fclose($lockHandle);
        return [
            'ok' => true,
            'job' => 'cache_gc',
            'skipped' => true,
            'reason' => 'gc_already_running',
            'ran_at' => time(),
        ];
    }

    @touch($lockPath);

    try {
        $store = new CacheStore($cacheConfig);
        $gc = new CacheGarbageCollector($store, $cacheConfig);
        // Caller already holds the exclusive lock on cache_gc.lock
        $stats = $gc->run(false);

        return array_merge(
            [
                'ok' => true,
                'job' => 'cache_gc',
            ],
            $stats
        );
    } finally {
        @flock($lockHandle, LOCK_UN);
        @fclose($lockHandle);
    }
};

if ($isDirectEntry) {
    try {
        $result = $runJob();
        echo json_encode($result, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES) . "\n";
        exit(0);
    } catch (\Throwable $e) {
        fwrite(STDERR, json_encode([
            'ok' => false,
            'job' => 'cache_gc',
            'error' => $e->getMessage(),
        ], JSON_UNESCAPED_SLASHES) . "\n");
        exit(1);
    }
}

return $runJob();
