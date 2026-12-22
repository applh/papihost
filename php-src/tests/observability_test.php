<?php
declare(strict_types=1);

/**
 * Post-Deployment Observability & Load-Testing Verification Suite — PapiHost PHP Cache
 *
 * Verifies:
 * 1. bin/jobs/cache_stats.php is strictly read-only on an uninitialized storage directory
 *    (does not create index.sqlite or cache directories).
 * 2. bin/jobs/cache_stats.php returns accurate hit-tier breakdown (BLOB vs disk count/bytes),
 *    dual-quota inode utilization %, oldest/newest last_accessed_at, orphan/lock counts,
 *    and per-domain public static file counts (ignoring dotfiles & symlinks).
 * 3. Application::dispatchAction('cache.stats') returns read-only observability metrics
 *    even when config['read_only'] === true.
 * 4. config.example.php registers cron_jobs.cache_stats.
 * 5. tests/load_benchmark.php --scale=quick --json completes cleanly with ok=true.
 *
 * Usage:
 *   php php-src/tests/observability_test.php
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit("CLI only.\n");
}

require_once dirname(__DIR__) . '/bootstrap.php';

use PapiHost\Application;
use PapiHost\Cache\CacheConfig;
use PapiHost\Cache\CacheEntry;
use PapiHost\Cache\CacheStore;
use PapiHost\Cache\PublicPageCache;
use PapiHost\Security;

$passed = 0;
$failed = 0;

/**
 * @param callable(): void $fn
 */
function runObsTest(string $name, callable $fn): void
{
    global $passed, $failed;
    try {
        $fn();
        $passed++;
        fwrite(STDOUT, "[PASS] {$name}\n");
    } catch (\Throwable $e) {
        $failed++;
        fwrite(STDERR, "[FAIL] {$name}: {$e->getMessage()}\n");
    }
}

function obsAssertSame(mixed $expected, mixed $actual, string $message = ''): void
{
    if ($expected !== $actual) {
        $prefix = $message !== '' ? ($message . ' — ') : '';
        throw new \RuntimeException(
            sprintf('%sExpected %s, got %s.', $prefix, var_export($expected, true), var_export($actual, true))
        );
    }
}

function obsAssertTrue(bool $condition, string $message): void
{
    if (!$condition) {
        throw new \RuntimeException($message);
    }
}

function obsMakeTempDir(string $prefix): string
{
    $dir = sys_get_temp_dir() . DIRECTORY_SEPARATOR . $prefix . '_' . bin2hex(random_bytes(6));
    if (!mkdir($dir, 0750, true) && !is_dir($dir)) {
        throw new \RuntimeException("Failed to create temp directory: {$dir}");
    }
    return $dir;
}

function obsRemoveTempDir(string $dir): void
{
    if (!is_dir($dir) || is_link($dir)) {
        return;
    }
    $items = scandir($dir);
    if (!is_array($items)) {
        return;
    }
    foreach ($items as $item) {
        if ($item === '.' || $item === '..') {
            continue;
        }
        $path = $dir . DIRECTORY_SEPARATOR . $item;
        if (is_dir($path) && !is_link($path)) {
            obsRemoveTempDir($path);
        } else {
            @unlink($path);
        }
    }
    @rmdir($dir);
}

function obsPutEntry(
    CacheStore $store,
    string $cacheKey,
    string $content,
    string $entryPath,
    ?int $expiresAt = null,
    string $sourceId = 'workspace:obs-member'
): CacheEntry {
    $stream = fopen('php://temp', 'w+b');
    if ($stream === false) {
        throw new \RuntimeException('Failed to open php://temp stream.');
    }
    fwrite($stream, $content);
    rewind($stream);
    try {
        return $store->putFromStream(
            $cacheKey,
            [
                'tier' => CacheEntry::TIER_PRIVATE_ZIP,
                'source_id' => $sourceId,
                'source_hash' => 'hash_v1',
                'entry_path' => $entryPath,
                'mime_type' => 'application/octet-stream',
                'expires_at' => $expiresAt,
            ],
            $stream,
            max(1024, strlen($content) + 1024)
        );
    } finally {
        fclose($stream);
    }
}

// ---------------------------------------------------------------------------
// 1. Strictly Read-Only Behavior on Uninitialized Cache Storage
// ---------------------------------------------------------------------------
runObsTest('bin/jobs/cache_stats.php stays strictly read-only when storage & SQLite DB do not exist yet', static function (): void {
    $tmpDir = obsMakeTempDir('papihost_obs_empty');

    try {
        $storageDir = $tmpDir . DIRECTORY_SEPARATOR . 'nonexistent_cache';
        $publicCacheDir = $tmpDir . DIRECTORY_SEPARATOR . 'nonexistent_public';
        $domainsCacheFile = $tmpDir . DIRECTORY_SEPARATOR . 'domains.cache.php';

        $papihostCacheStatsConfig = [
            'cache' => [
                'enabled' => true,
                'storage_dir' => $storageDir,
                'public_cache_dir' => $publicCacheDir,
                'domains_cache_file' => $domainsCacheFile,
                'max_disk_files' => 10000,
                'max_disk_bytes' => 524288000,
            ],
            'domains' => [
                'alpha.example.com' => ['app' => 'landing', 'cache_public' => true],
            ],
        ];

        $stats = (static function (array $cfg): array {
            $papihostCacheStatsConfig = $cfg;
            /** @var mixed $res */
            $res = include dirname(__DIR__) . '/bin/jobs/cache_stats.php';
            return is_array($res) ? $res : [];
        })($papihostCacheStatsConfig);

        obsAssertSame(true, $stats['ok'] ?? null, 'ok=true');
        obsAssertSame('cache_stats', $stats['job'] ?? null, 'job=cache_stats');
        obsAssertSame(true, $stats['read_only'] ?? null, 'read_only=true');
        obsAssertSame(false, $stats['database']['exists'] ?? null, 'database.exists=false');
        obsAssertSame(0, $stats['hit_tiers']['total_entries'] ?? null, '0 total entries');
        obsAssertSame(0.0, $stats['quotas']['inode_utilization_pct'] ?? null, '0% inode utilization');
        obsAssertSame(null, $stats['access_window']['oldest_last_accessed_at'] ?? 'not-null', 'oldest access null');
        obsAssertSame(null, $stats['access_window']['newest_last_accessed_at'] ?? 'not-null', 'newest access null');
        obsAssertSame(0, $stats['public_static']['per_domain']['alpha.example.com']['file_count'] ?? null, 'Configured cold domain listed with 0 files');

        // Confirm zero filesystem mutations occurred
        obsAssertSame(false, is_dir($storageDir), 'storage_dir was NOT created');
        obsAssertSame(false, is_dir($publicCacheDir), 'public_cache_dir was NOT created');
        obsAssertSame(false, is_file($domainsCacheFile), 'domains.cache.php was NOT created');
    } finally {
        obsRemoveTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 2. Populated Hit-Tier, Inode Utilization %, LRU Window & Public Per-Domain Breakdown
// ---------------------------------------------------------------------------
runObsTest('bin/jobs/cache_stats.php accurately reports BLOB vs disk counts, inode %, LRU timestamps, and public static files per domain', static function (): void {
    if (!extension_loaded('pdo_sqlite')) {
        return;
    }

    $tmpDir = obsMakeTempDir('papihost_obs_populated');

    try {
        $storageDir = $tmpDir . DIRECTORY_SEPARATOR . 'cache';
        $publicCacheDir = $tmpDir . DIRECTORY_SEPARATOR . 'pub_cache';
        $domainsCacheFile = $tmpDir . DIRECTORY_SEPARATOR . 'domains.cache.php';

        $now = 1735000000;
        $clock = static function () use (&$now): int {
            return $now;
        };

        $rawConfig = [
            'cache' => [
                'enabled' => true,
                'storage_dir' => $storageDir,
                'public_cache_dir' => $publicCacheDir,
                'domains_cache_file' => $domainsCacheFile,
                'blob_threshold_bytes' => 512,
                'max_disk_bytes' => 100000,
                'max_disk_files' => 20,
            ],
            'domains' => [
                'site-a.example.com' => ['app' => 'landing', 'cache_public' => true],
                'site-b.example.com' => ['app' => 'landing', 'cache_public' => true],
            ],
        ];

        $cfg = CacheConfig::fromArray($rawConfig);
        $store = new CacheStore($cfg, $clock);

        // 2 BLOB entries (100B + 300B = 400B)
        $now = 1735000100;
        obsPutEntry($store, hash('sha256', 'blob1'), str_repeat('a', 100), 'a.txt');
        $now = 1735000200;
        obsPutEntry($store, hash('sha256', 'blob2'), str_repeat('b', 300), 'b.txt');

        // 3 Disk entries (1000B each = 3000B) -> 3/20 = 15.0% inode utilization
        $now = 1735000300;
        obsPutEntry($store, hash('sha256', 'disk1'), str_repeat('1', 1000), 'd1.bin');
        $now = 1735000400;
        obsPutEntry($store, hash('sha256', 'disk2'), str_repeat('2', 1000), 'd2.bin');
        $now = 1735000500;
        obsPutEntry($store, hash('sha256', 'disk3'), str_repeat('3', 1000), 'd3.bin', 1700000000); // expired

        // Populate public static cache for site-a (2 files) and an extra unconfigured host (1 file); site-b stays 0
        $pubCache = new PublicPageCache($cfg);
        $pubCache->put('site-a.example.com', '/', '<html>Home A</html>');
        $pubCache->put('site-a.example.com', '/about.html', '<html>About A</html>');
        $pubCache->put('legacy.example.org', '/index.html', '<html>Legacy</html>');
        // Plant hidden dotfiles that MUST be ignored
        file_put_contents($publicCacheDir . DIRECTORY_SEPARATOR . '.htaccess', 'Header set X-PapiHost-Cache "HIT"');
        file_put_contents($publicCacheDir . DIRECTORY_SEPARATOR . 'site-a.example.com' . DIRECTORY_SEPARATOR . '.tmp.inflight', 'tmp');

        $stats = (static function (array $configArr): array {
            $papihostCacheStatsConfig = $configArr;
            /** @var mixed $res */
            $res = include dirname(__DIR__) . '/bin/jobs/cache_stats.php';
            return is_array($res) ? $res : [];
        })($rawConfig);

        obsAssertSame(true, $stats['ok']);
        obsAssertSame(true, $stats['database']['exists']);
        obsAssertSame(true, $stats['database']['table_initialized']);
        obsAssertSame('DELETE', $stats['database']['journal_mode_actual']);

        obsAssertSame(5, $stats['hit_tiers']['total_entries'], '5 total entries');
        obsAssertSame(3400, $stats['hit_tiers']['total_bytes'], '3400 total bytes');
        obsAssertSame(2, $stats['hit_tiers']['blob']['count'], '2 BLOB entries');
        obsAssertSame(400, $stats['hit_tiers']['blob']['bytes'], '400 BLOB bytes');
        obsAssertSame(3, $stats['hit_tiers']['disk']['count'], '3 disk entries');
        obsAssertSame(3000, $stats['hit_tiers']['disk']['bytes'], '3000 disk bytes');
        obsAssertSame(1, $stats['hit_tiers']['expired_entries'], '1 expired entry');

        obsAssertSame(3, $stats['quotas']['disk_inodes_tracked']);
        obsAssertSame(3, $stats['quotas']['disk_inodes_actual']);
        obsAssertSame(15.0, $stats['quotas']['inode_utilization_pct'], '3/20 = 15.0% inode utilization');
        obsAssertSame(3.4, $stats['quotas']['bytes_utilization_pct'], '3400/100000 = 3.4% byte utilization');

        obsAssertSame(1735000100, $stats['access_window']['oldest_last_accessed_at'], 'Oldest last_accessed_at');
        obsAssertSame(1735000500, $stats['access_window']['newest_last_accessed_at'], 'Newest last_accessed_at');

        obsAssertSame(3, $stats['public_static']['total_files'], '3 total public static files (excluding dotfiles)');
        obsAssertSame(2, $stats['public_static']['per_domain']['site-a.example.com']['file_count'], 'site-a has 2 files');
        obsAssertSame(0, $stats['public_static']['per_domain']['site-b.example.com']['file_count'], 'site-b has 0 files');
        obsAssertSame(1, $stats['public_static']['per_domain']['legacy.example.org']['file_count'], 'legacy host discovered with 1 file');
        obsAssertSame(false, $stats['public_static']['per_domain']['legacy.example.org']['configured'], 'legacy host marked unconfigured');
    } finally {
        obsRemoveTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 3. Application::dispatchAction('cache.stats') in Read-Only Mode & config.example.php Wiring
// ---------------------------------------------------------------------------
runObsTest('Application cache.stats works when read_only=true and config.example.php registers cache_stats cron job', static function (): void {
    $exampleCfg = require dirname(__DIR__) . '/config/config.example.php';
    obsAssertTrue(
        isset($exampleCfg['cron_jobs']['cache_stats'])
        && is_string($exampleCfg['cron_jobs']['cache_stats'])
        && str_ends_with(str_replace('\\', '/', $exampleCfg['cron_jobs']['cache_stats']), '/bin/jobs/cache_stats.php'),
        'config.example.php defines cron_jobs.cache_stats'
    );

    $tmpDir = obsMakeTempDir('papihost_obs_app');
    try {
        $siteDir = $tmpDir . DIRECTORY_SEPARATOR . 'site';
        $dataDir = $tmpDir . DIRECTORY_SEPARATOR . 'data';
        $backupDir = $tmpDir . DIRECTORY_SEPARATOR . 'backups';
        mkdir($siteDir, 0750, true);
        mkdir($dataDir, 0750, true);
        mkdir($backupDir, 0750, true);

        $appConfig = [
            'api_key' => 'test_key',
            'hmac_secret' => str_repeat('a', 64),
            'site_root' => $siteDir,
            'data_dir' => $dataDir,
            'backup_dir' => $backupDir,
            'workspaces_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'workspaces',
            'read_only' => true,
            'cache' => [
                'enabled' => true,
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache_readonly',
                'public_cache_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'public_cache_readonly',
                'domains_cache_file' => $tmpDir . DIRECTORY_SEPARATOR . 'domains.cache.php',
            ],
        ];

        $app = new Application();
        $sec = new Security($appConfig);
        $res = $app->dispatchAction('cache.stats', [], $sec, $appConfig);

        obsAssertSame(true, $res['ok'] ?? null, 'API cache.stats succeeded in read_only=true mode');
        obsAssertSame('cache_stats', $res['job'] ?? null);
        obsAssertSame(false, is_dir($tmpDir . DIRECTORY_SEPARATOR . 'cache_readonly'), 'API cache.stats did not create cache directory');
    } finally {
        obsRemoveTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 4. Standalone Load Benchmark Smoke Check (--scale=quick --json)
// ---------------------------------------------------------------------------
runObsTest('tests/load_benchmark.php --scale=quick --json runs end-to-end and passes all invariants', static function (): void {
    if (!extension_loaded('pdo_sqlite') || !extension_loaded('zip')) {
        return;
    }

    $benchFile = __DIR__ . '/load_benchmark.php';
    obsAssertTrue(is_file($benchFile), 'load_benchmark.php exists');

    $phpBin = PHP_BINARY !== '' ? PHP_BINARY : 'php';
    $cmd = [$phpBin, $benchFile, '--scale=quick', '--workers=2', '--inodes=60', '--max-inodes=40', '--range-mb=2', '--json'];
    $descriptors = [
        0 => ['pipe', 'r'],
        1 => ['pipe', 'w'],
        2 => ['pipe', 'w'],
    ];

    $proc = @proc_open($cmd, $descriptors, $pipes);
    if (!is_resource($proc)) {
        return; // Skip subprocess smoke check when proc_open is disabled
    }

    fclose($pipes[0]);
    $stdout = (string) stream_get_contents($pipes[1]);
    $stderr = (string) stream_get_contents($pipes[2]);
    fclose($pipes[1]);
    fclose($pipes[2]);
    $exitCode = proc_close($proc);

    obsAssertSame(0, $exitCode, 'load_benchmark.php exited cleanly (stderr: ' . trim($stderr) . ')');
    $decoded = json_decode($stdout, true);
    obsAssertTrue(is_array($decoded), 'load_benchmark.php emitted valid JSON');
    obsAssertSame(true, $decoded['ok'] ?? null, 'load_benchmark.php ok=true');
    obsAssertTrue(isset($decoded['scenarios']['zip']['stampede_coalesced']['p95_ms']), 'ZIP p95 reported');
    obsAssertTrue(isset($decoded['scenarios']['sqlite']['production_touch_300s']['reads']['p95_ms']), 'SQLite p95 reported');
    obsAssertTrue(isset($decoded['scenarios']['range']['aggregate_throughput_mb_sec']), 'Range throughput reported');
    obsAssertSame(true, $decoded['scenarios']['gc']['invariants_passed'] ?? null, 'GC invariants passed');
    obsAssertSame(true, $decoded['summary']['within_256mb_ram_ceiling'] ?? null, 'Peak RAM within 256 MB IONOS ceiling');
});

fwrite(STDOUT, sprintf("\nObservability & Benchmark Verification Complete: %d passed, %d failed.\n", $passed, $failed));
exit($failed === 0 ? 0 : 1);
