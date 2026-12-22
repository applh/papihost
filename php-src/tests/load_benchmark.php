#!/usr/bin/env php
<?php
declare(strict_types=1);

/**
 * PapiHost PHP Cache Subsystem — Standalone IONOS Load & Contention Benchmark Suite
 *
 * Simulates IONOS shared-hosting production constraints (PHP 8.1+, 256 MB RAM ceiling,
 * SQLite DELETE journal mode, 10,000 disk inode dual-quota cap) and reports p50/p95/p99
 * latencies, throughput (ops/s & MB/s), error counts, and peak memory footprint across:
 *
 *   1. Concurrent Workspace ZIP Extractions (cold stampede flock() coalescing + warm hits)
 *   2. SQLite DELETE-Mode busy_timeout Contention (unthrottled vs touch_throttle_sec=300)
 *   3. HTTP 206 Partial Content Byte-Range Streaming Throughput (disk & BLOB, 64 KB chunks)
 *   4. Dual-Quota LRU Garbage Collection Latency (maxDiskBytes + maxDiskFiles inode cap)
 *
 * Usage:
 *   php php-src/tests/load_benchmark.php [OPTIONS]
 *
 * Options:
 *   --scale=quick|standard|ionos   Preset workload profile (default: standard)
 *   --workers=N                    Override concurrent PHP worker process count
 *   --inodes=N                     Override seeded physical disk .bin count for GC benchmark
 *   --max-inodes=N                 Override max_disk_files GC quota (ionos preset: 10000)
 *   --range-mb=N                   Override disk asset size in MB for 206 Range benchmark
 *   --only=LIST                    Comma-separated subset: zip,sqlite,range,gc
 *   --json                         Output machine-readable JSON report only
 *   --no-memory-cap                Skip ini_set('memory_limit', '256M') enforcement
 *   --keep-temp                    Preserve temporary benchmark workspace on exit
 *   -h, --help                     Show this help message
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    header('Content-Type: text/plain; charset=utf-8');
    header('Cache-Control: no-store, max-age=0');
    echo "CLI access only.\n";
    exit(1);
}

require_once dirname(__DIR__) . '/bootstrap.php';

use PapiHost\Cache\CacheConfig;
use PapiHost\Cache\CacheEntry;
use PapiHost\Cache\CacheGarbageCollector;
use PapiHost\Cache\CacheStore;
use PapiHost\Cache\HttpFileResponder;
use PapiHost\Cache\SafePath;
use PapiHost\Cache\ZipCacheExtractor;

// ============================================================================
// Shared Math, Memory & Filesystem Helpers
// ============================================================================

/**
 * Computes percentile statistics (in milliseconds) from raw float latency samples.
 *
 * @param float[] $samplesMs
 * @return array{
 *     count: int,
 *     min_ms: float,
 *     mean_ms: float,
 *     p50_ms: float,
 *     p95_ms: float,
 *     p99_ms: float,
 *     max_ms: float
 * }
 */
function computePercentiles(array $samplesMs): array
{
    $count = count($samplesMs);
    if ($count === 0) {
        return [
            'count' => 0,
            'min_ms' => 0.0,
            'mean_ms' => 0.0,
            'p50_ms' => 0.0,
            'p95_ms' => 0.0,
            'p99_ms' => 0.0,
            'max_ms' => 0.0,
        ];
    }

    sort($samplesMs, SORT_NUMERIC);
    $sum = array_sum($samplesMs);

    $pick = static function (array $sorted, float $percentile): float {
        $n = count($sorted);
        if ($n === 1) {
            return (float) $sorted[0];
        }
        $rank = ($percentile / 100.0) * ($n - 1);
        $lower = (int) floor($rank);
        $upper = (int) ceil($rank);
        if ($lower === $upper) {
            return (float) $sorted[$lower];
        }
        $weight = $rank - $lower;
        return ((float) $sorted[$lower] * (1.0 - $weight)) + ((float) $sorted[$upper] * $weight);
    };

    return [
        'count' => $count,
        'min_ms' => round((float) $samplesMs[0], 3),
        'mean_ms' => round($sum / $count, 3),
        'p50_ms' => round($pick($samplesMs, 50.0), 3),
        'p95_ms' => round($pick($samplesMs, 95.0), 3),
        'p99_ms' => round($pick($samplesMs, 99.0), 3),
        'max_ms' => round((float) $samplesMs[$count - 1], 3),
    ];
}

function makeBenchTempDir(string $prefix): string
{
    $dir = sys_get_temp_dir() . DIRECTORY_SEPARATOR . $prefix . '_' . bin2hex(random_bytes(6));
    if (!@mkdir($dir, 0750, true) && !is_dir($dir)) {
        throw new \RuntimeException("Unable to create benchmark temp directory: {$dir}");
    }
    return $dir;
}

function removeBenchDir(string $dir): void
{
    if (!is_dir($dir) || is_link($dir)) {
        return;
    }

    $stack = [$dir];
    $dirsToRemove = [];

    while ($stack !== []) {
        $current = array_pop($stack);
        if (!is_string($current)) {
            continue;
        }
        $dirsToRemove[] = $current;
        $entries = @scandir($current);
        if (!is_array($entries)) {
            continue;
        }
        foreach ($entries as $entry) {
            if ($entry === '.' || $entry === '..') {
                continue;
            }
            $path = $current . DIRECTORY_SEPARATOR . $entry;
            if (is_dir($path) && !is_link($path)) {
                $stack[] = $path;
            } else {
                @unlink($path);
            }
        }
    }

    for ($i = count($dirsToRemove) - 1; $i >= 0; $i--) {
        @rmdir($dirsToRemove[$i]);
    }
}

function canUseProcOpen(): bool
{
    if (!function_exists('proc_open')) {
        return false;
    }
    $disabled = (string) ini_get('disable_functions');
    if ($disabled === '') {
        return true;
    }
    $list = array_map('trim', explode(',', strtolower($disabled)));
    return !in_array('proc_open', $list, true);
}

function waitUntilBarrier(float $startAtEpochSec): void
{
    $remainingUs = (int) round(($startAtEpochSec - microtime(true)) * 1_000_000.0);
    if ($remainingUs > 0 && $remainingUs <= 10_000_000) {
        usleep($remainingUs);
    }
}

/**
 * Inserts a string payload into CacheStore via php://temp stream.
 */
function benchPutString(
    CacheStore $store,
    string $cacheKey,
    string $payload,
    string $entryPath,
    string $sourceId = 'workspace:bench',
    string $sourceHash = 'bench_v1',
    ?int $expiresAt = null
): CacheEntry {
    $stream = fopen('php://temp', 'w+b');
    if ($stream === false) {
        throw new \RuntimeException('Unable to open php://temp stream.');
    }
    fwrite($stream, $payload);
    rewind($stream);

    try {
        return $store->putFromStream(
            $cacheKey,
            [
                'tier' => CacheEntry::TIER_PRIVATE_ZIP,
                'source_id' => $sourceId,
                'source_hash' => $sourceHash,
                'entry_path' => $entryPath,
                'mime_type' => 'application/octet-stream',
                'expires_at' => $expiresAt,
            ],
            $stream,
            max(1024, strlen($payload) + 1024)
        );
    } finally {
        fclose($stream);
    }
}

/**
 * Spawns N concurrent child processes of this script in `--worker=<mode>` mode
 * and aggregates their JSON results. Falls back to in-process execution if
 * `proc_open()` is disabled.
 *
 * @param array<int, array<string, mixed>> $workerPayloads
 * @return array{concurrency_mode: string, results: array<int, array<string, mixed>>, spawn_errors: string[]}
 */
function runConcurrentWorkers(string $mode, array $workerPayloads, string $workDir): array
{
    $scriptPath = __FILE__;
    $phpBin = PHP_BINARY !== '' ? PHP_BINARY : 'php';

    if (!canUseProcOpen()) {
        $results = [];
        foreach ($workerPayloads as $payload) {
            $results[] = executeWorkerTask($mode, $payload);
        }
        return [
            'concurrency_mode' => 'sequential_fallback',
            'results' => $results,
            'spawn_errors' => ['proc_open() is unavailable; executed workers sequentially.'],
        ];
    }

    $processes = [];
    $payloadFiles = [];
    $spawnErrors = [];

    foreach ($workerPayloads as $idx => $payload) {
        $payloadFile = $workDir . DIRECTORY_SEPARATOR . sprintf('worker_%s_%d_%s.json', $mode, $idx, bin2hex(random_bytes(4)));
        file_put_contents($payloadFile, json_encode($payload, JSON_UNESCAPED_SLASHES));
        $payloadFiles[$idx] = $payloadFile;

        $cmd = [$phpBin, $scriptPath, '--worker=' . $mode, '--payload=' . $payloadFile];
        $descriptors = [
            0 => ['pipe', 'r'],
            1 => ['pipe', 'w'],
            2 => ['pipe', 'w'],
        ];

        $proc = @proc_open($cmd, $descriptors, $pipes);
        if (!is_resource($proc)) {
            $spawnErrors[] = sprintf('Failed to spawn worker #%d for mode %s.', $idx, $mode);
            continue;
        }

        fclose($pipes[0]);
        stream_set_blocking($pipes[1], false);
        stream_set_blocking($pipes[2], false);

        $processes[$idx] = [
            'proc' => $proc,
            'stdout' => $pipes[1],
            'stderr' => $pipes[2],
            'out_buf' => '',
            'err_buf' => '',
        ];
    }

    $results = [];
    while ($processes !== []) {
        foreach ($processes as $idx => &$p) {
            $outChunk = stream_get_contents($p['stdout']);
            if (is_string($outChunk) && $outChunk !== '') {
                $p['out_buf'] .= $outChunk;
            }
            $errChunk = stream_get_contents($p['stderr']);
            if (is_string($errChunk) && $errChunk !== '') {
                $p['err_buf'] .= $errChunk;
            }

            $status = proc_get_status($p['proc']);
            if (!$status['running']) {
                // Drain remaining buffers after exit
                stream_set_blocking($p['stdout'], true);
                stream_set_blocking($p['stderr'], true);
                $p['out_buf'] .= (string) stream_get_contents($p['stdout']);
                $p['err_buf'] .= (string) stream_get_contents($p['stderr']);
                fclose($p['stdout']);
                fclose($p['stderr']);
                $exitCode = proc_close($p['proc']);

                $decoded = json_decode(trim($p['out_buf']), true);
                if (is_array($decoded)) {
                    $results[$idx] = $decoded;
                } else {
                    $spawnErrors[] = sprintf(
                        'Worker #%d exited with code %d (invalid JSON): %s',
                        $idx,
                        $exitCode,
                        trim($p['err_buf'] !== '' ? $p['err_buf'] : $p['out_buf'])
                    );
                }
                unset($processes[$idx]);
            }
        }
        unset($p);

        if ($processes !== []) {
            usleep(5000);
        }
    }

    foreach ($payloadFiles as $pf) {
        @unlink($pf);
    }

    ksort($results);
    return [
        'concurrency_mode' => 'proc_open',
        'results' => array_values($results),
        'spawn_errors' => $spawnErrors,
    ];
}

// ============================================================================
// Worker Task Dispatcher (Invoked by Child PHP Processes)
// ============================================================================

/**
 * @param array<string, mixed> $payload
 * @return array<string, mixed>
 */
function executeWorkerTask(string $mode, array $payload): array
{
    $workerId = (int) ($payload['worker_id'] ?? 0);
    $startAt = (float) ($payload['start_at'] ?? 0.0);

    if ($mode === 'zip_stampede' || $mode === 'zip_mixed' || $mode === 'zip_warm') {
        $config = new CacheConfig($payload['cache_config']);
        $store = new CacheStore($config);
        $extractor = new ZipCacheExtractor($store, $config);
        $memberId = (string) $payload['member_id'];
        /** @var string[] $entries */
        $entries = $payload['entries'];

        $latenciesMs = [];
        $blobLatenciesMs = [];
        $diskLatenciesMs = [];
        $etags = [];
        $errors = [];

        waitUntilBarrier($startAt);

        foreach ($entries as $entryPath) {
            $t0 = hrtime(true);
            try {
                $entry = $extractor->fetchWorkspaceEntry($memberId, $entryPath);
                $elapsedMs = (hrtime(true) - $t0) / 1_000_000.0;
                $latenciesMs[] = $elapsedMs;
                if ($entry->isBlob()) {
                    $blobLatenciesMs[] = $elapsedMs;
                } else {
                    $diskLatenciesMs[] = $elapsedMs;
                }
                $etags[$entryPath] = $entry->etag;
            } catch (\Throwable $e) {
                $errors[] = sprintf('%s: %s', $entryPath, $e->getMessage());
            }
        }

        return [
            'worker_id' => $workerId,
            'latencies_ms' => $latenciesMs,
            'blob_latencies_ms' => $blobLatenciesMs,
            'disk_latencies_ms' => $diskLatenciesMs,
            'etags' => $etags,
            'errors' => $errors,
            'peak_memory_bytes' => memory_get_peak_usage(true),
        ];
    }

    if ($mode === 'sqlite_contention') {
        $config = new CacheConfig($payload['cache_config']);
        $touchThrottle = (int) ($payload['touch_throttle_sec'] ?? 300);
        $opsPerWorker = (int) ($payload['ops_per_worker'] ?? 40);
        /** @var string[] $sharedKeys */
        $sharedKeys = $payload['shared_keys'];
        $baseClock = (int) ($payload['base_clock'] ?? time());

        // In unthrottled mode (touch_throttle_sec=0), advance the clock on every op so
        // every hot read satisfies ($now > $entry->lastAccessedAt) and triggers a real SQLite LRU UPDATE.
        // In production mode (touch_throttle_sec=300), stay within the 300s throttle window so reads stay pure SELECTs.
        $tick = 0;
        $clock = static function () use ($baseClock, $touchThrottle, $workerId, &$tick): int {
            $tick++;
            if ($touchThrottle === 0) {
                return $baseClock + 1000 + ($tick * 32) + $workerId;
            }
            return $baseClock + 10;
        };

        $store = new CacheStore($config, $clock);

        $readLatMs = [];
        $writeLatMs = [];
        $invalidateLatMs = [];
        $busyErrors = 0;
        $otherErrors = [];

        waitUntilBarrier($startAt);

        for ($i = 0; $i < $opsPerWorker; $i++) {
            $opType = $i % 10;

            try {
                if ($opType === 0 || $opType === 5) {
                    // Write path: 20% writes (alternating BLOB 2 KB and Disk 72 KB)
                    $isDisk = ($opType === 5);
                    $key = hash('sha256', sprintf('worker_%d_op_%d', $workerId, $i));
                    $size = $isDisk ? 73728 : 2048;
                    $data = str_repeat(chr(65 + ($workerId % 26)), $size);
                    $t0 = hrtime(true);
                    benchPutString($store, $key, $data, "w{$workerId}/item_{$i}.bin", "workspace:worker_{$workerId}", 'v1');
                    $writeLatMs[] = (hrtime(true) - $t0) / 1_000_000.0;
                } elseif ($opType === 9 && $i > 0) {
                    // Periodic BEGIN IMMEDIATE source invalidation (10%)
                    $t0 = hrtime(true);
                    $store->invalidateBySource("workspace:worker_{$workerId}", 'v_keep_none_' . $i);
                    $invalidateLatMs[] = (hrtime(true) - $t0) / 1_000_000.0;
                } else {
                    // Hot read path: 70% reads across shared keys
                    $targetKey = $sharedKeys[($workerId + $i) % count($sharedKeys)];
                    $t0 = hrtime(true);
                    $store->get($targetKey);
                    $readLatMs[] = (hrtime(true) - $t0) / 1_000_000.0;
                }
            } catch (\Throwable $e) {
                $msg = $e->getMessage();
                if (stripos($msg, 'locked') !== false || stripos($msg, 'busy') !== false) {
                    $busyErrors++;
                } else {
                    $otherErrors[] = $msg;
                }
            }
        }

        return [
            'worker_id' => $workerId,
            'read_latencies_ms' => $readLatMs,
            'write_latencies_ms' => $writeLatMs,
            'invalidate_latencies_ms' => $invalidateLatMs,
            'busy_errors' => $busyErrors,
            'other_errors' => $otherErrors,
            'peak_memory_bytes' => memory_get_peak_usage(true),
        ];
    }

    throw new \InvalidArgumentException("Unknown worker mode '{$mode}'.");
}

// Handle child worker invocation immediately before main benchmark flow
foreach (array_slice($argv, 1) as $arg) {
    if (str_starts_with($arg, '--worker=')) {
        $workerMode = substr($arg, strlen('--worker='));
        $payloadFile = '';
        foreach (array_slice($argv, 1) as $subArg) {
            if (str_starts_with($subArg, '--payload=')) {
                $payloadFile = substr($subArg, strlen('--payload='));
            }
        }
        if ($payloadFile === '' || !is_file($payloadFile)) {
            fwrite(STDERR, "Missing worker payload file.\n");
            exit(2);
        }
        $payload = json_decode((string) file_get_contents($payloadFile), true);
        if (!is_array($payload)) {
            fwrite(STDERR, "Invalid worker payload JSON.\n");
            exit(2);
        }
        $result = executeWorkerTask($workerMode, $payload);
        echo json_encode($result, JSON_UNESCAPED_SLASHES) . "\n";
        exit(0);
    }
}

// ============================================================================
// CLI Argument Parsing & Preset Profiles
// ============================================================================

$scale = 'standard';
$overrideWorkers = null;
$overrideInodes = null;
$overrideMaxInodes = null;
$overrideRangeMb = null;
$onlyFilter = null;
$jsonOnly = false;
$enforceMemoryCap = true;
$keepTemp = false;

foreach (array_slice($argv, 1) as $arg) {
    if ($arg === '--help' || $arg === '-h') {
        echo "PapiHost PHP Cache Load & Contention Benchmark (IONOS Shared Hosting Profile)\n\n"
            . "Usage: php php-src/tests/load_benchmark.php [OPTIONS]\n\n"
            . "Options:\n"
            . "  --scale=quick|standard|ionos   Preset workload profile (default: standard)\n"
            . "  --workers=N                    Concurrent PHP worker count\n"
            . "  --inodes=N                     Seeded disk .bin files for GC benchmark\n"
            . "  --max-inodes=N                 max_disk_files quota (ionos preset: 10000)\n"
            . "  --range-mb=N                   Disk asset size (MB) for 206 Range benchmark\n"
            . "  --only=zip,sqlite,range,gc     Run only selected benchmark scenarios\n"
            . "  --json                         Print JSON report only\n"
            . "  --no-memory-cap                Do not apply ini_set('memory_limit', '256M')\n"
            . "  --keep-temp                    Keep temp directory after benchmark\n"
            . "  -h, --help                     Show this help\n";
        exit(0);
    } elseif (str_starts_with($arg, '--scale=')) {
        $scale = strtolower(trim(substr($arg, strlen('--scale='))));
    } elseif (str_starts_with($arg, '--workers=')) {
        $overrideWorkers = max(1, (int) substr($arg, strlen('--workers=')));
    } elseif (str_starts_with($arg, '--inodes=')) {
        $overrideInodes = max(20, (int) substr($arg, strlen('--inodes=')));
    } elseif (str_starts_with($arg, '--max-inodes=')) {
        $overrideMaxInodes = max(10, (int) substr($arg, strlen('--max-inodes=')));
    } elseif (str_starts_with($arg, '--range-mb=')) {
        $overrideRangeMb = max(1, (int) substr($arg, strlen('--range-mb=')));
    } elseif (str_starts_with($arg, '--only=')) {
        $parts = array_filter(array_map('trim', explode(',', strtolower(substr($arg, strlen('--only='))))));
        $onlyFilter = array_values(array_unique($parts));
    } elseif ($arg === '--json') {
        $jsonOnly = true;
    } elseif ($arg === '--no-memory-cap') {
        $enforceMemoryCap = false;
    } elseif ($arg === '--keep-temp') {
        $keepTemp = true;
    }
}

$presets = [
    'quick' => [
        'workers' => 4,
        'sqlite_ops_per_worker' => 25,
        'range_mb' => 4,
        'range_iterations' => 40,
        'gc_max_inodes' => 300,
        'gc_seed_inodes' => 420,
        'gc_seed_blobs' => 120,
        'gc_seed_expired' => 40,
        'gc_seed_orphans' => 25,
        'gc_seed_stale_locks' => 20,
        'gc_rounds' => 8,
    ],
    'standard' => [
        'workers' => 8,
        'sqlite_ops_per_worker' => 40,
        'range_mb' => 16,
        'range_iterations' => 80,
        'gc_max_inodes' => 1000,
        'gc_seed_inodes' => 1250,
        'gc_seed_blobs' => 300,
        'gc_seed_expired' => 80,
        'gc_seed_orphans' => 40,
        'gc_seed_stale_locks' => 40,
        'gc_rounds' => 12,
    ],
    'ionos' => [
        'workers' => 12,
        'sqlite_ops_per_worker' => 60,
        'range_mb' => 32,
        'range_iterations' => 120,
        'gc_max_inodes' => 10000,
        'gc_seed_inodes' => 10250,
        'gc_seed_blobs' => 1000,
        'gc_seed_expired' => 150,
        'gc_seed_orphans' => 60,
        'gc_seed_stale_locks' => 60,
        'gc_rounds' => 15,
    ],
];

if (!isset($presets[$scale])) {
    fwrite(STDERR, "Invalid --scale '{$scale}'. Expected: quick, standard, or ionos.\n");
    exit(1);
}

$profile = $presets[$scale];
if ($overrideWorkers !== null) {
    $profile['workers'] = $overrideWorkers;
}
if ($overrideMaxInodes !== null) {
    $profile['gc_max_inodes'] = $overrideMaxInodes;
    if ($overrideInodes === null && $profile['gc_seed_inodes'] <= $overrideMaxInodes) {
        $profile['gc_seed_inodes'] = $overrideMaxInodes + 150;
    }
}
if ($overrideInodes !== null) {
    $profile['gc_seed_inodes'] = $overrideInodes;
}
if ($overrideRangeMb !== null) {
    $profile['range_mb'] = $overrideRangeMb;
}

$enabledScenarios = $onlyFilter ?? ['zip', 'sqlite', 'range', 'gc'];

// Verify required extensions
foreach (['pdo_sqlite', 'zip'] as $ext) {
    if (!extension_loaded($ext)) {
        fwrite(STDERR, "Required PHP extension '{$ext}' is not loaded.\n");
        exit(1);
    }
}

// Enforce IONOS-realistic 256 MB memory limit ceiling
$ionosRamCeilingBytes = 256 * 1024 * 1024;
if ($enforceMemoryCap) {
    @ini_set('memory_limit', '256M');
}

// ============================================================================
// Scenario 1: Concurrent Workspace ZIP Extractions
// ============================================================================

/**
 * @param array<string, int> $profile
 * @return array<string, mixed>
 */
function benchmarkConcurrentZipExtraction(string $baseDir, array $profile): array
{
    $scenarioDir = $baseDir . DIRECTORY_SEPARATOR . 'sc1_zip';
    $workspacesDir = $scenarioDir . DIRECTORY_SEPARATOR . 'workspaces';
    $storageDir = $scenarioDir . DIRECTORY_SEPARATOR . 'cache';
    $memberId = 'bench-member';
    $vfsDir = $workspacesDir . DIRECTORY_SEPARATOR . $memberId . DIRECTORY_SEPARATOR . 'vfs';
    mkdir($vfsDir, 0750, true);

    $zipPath = $vfsDir . DIRECTORY_SEPARATOR . 'workspace.zip';
    $zip = new \ZipArchive();
    if ($zip->open($zipPath, \ZipArchive::CREATE | \ZipArchive::OVERWRITE) !== true) {
        throw new \RuntimeException('Failed to create benchmark workspace.zip.');
    }

    $blobEntries = [];
    $diskEntries = [];
    $expectedEtags = [];

    // 10 BLOB-tier assets (4 KB .. 48 KB)
    for ($i = 0; $i < 10; $i++) {
        $name = sprintf('assets/small_%02d.txt', $i);
        $size = 4096 + ($i * 4096);
        $content = str_repeat(sprintf('B%02d_', $i), (int) ceil($size / 4));
        $content = substr($content, 0, $size);
        $zip->addFromString($name, $content);
        $blobEntries[] = $name;
        $expectedEtags[$name] = '"' . hash('sha256', $content) . '"';
    }

    // 8 Disk-tier assets (96 KB .. 384 KB)
    for ($i = 0; $i < 8; $i++) {
        $name = sprintf('media/large_%02d.bin', $i);
        $size = 98304 + ($i * 32768);
        $chunk = str_repeat(sprintf('D%02d_', $i), 256); // 1 KB
        $content = str_repeat($chunk, (int) ceil($size / 1024));
        $content = substr($content, 0, $size);
        $zip->addFromString($name, $content);
        $diskEntries[] = $name;
        $expectedEtags[$name] = '"' . hash('sha256', $content) . '"';
    }
    $zip->close();

    $cacheConfigArr = [
        'cache' => [
            'storage_dir' => $storageDir,
            'workspaces_dir' => $workspacesDir,
            'sqlite_journal_mode' => 'DELETE',
            'blob_threshold_bytes' => 65536,
            'max_disk_bytes' => 524288000,
            'max_disk_files' => 10000,
            'touch_throttle_sec' => 300,
        ],
    ];

    // Pre-initialize SQLite schema cleanly before stampede
    new CacheStore(new CacheConfig($cacheConfigArr));

    $workers = $profile['workers'];
    $allErrors = [];
    $maxChildPeakBytes = 0;

    // 1A. Cold Stampede Coalescing: all workers simultaneously request the exact same 2 cold entries
    $stampedeEntries = [$blobEntries[0], $diskEntries[0]];
    $startAt = microtime(true) + 0.20;
    $payloads = [];
    for ($w = 0; $w < $workers; $w++) {
        $payloads[] = [
            'worker_id' => $w,
            'start_at' => $startAt,
            'cache_config' => $cacheConfigArr,
            'member_id' => $memberId,
            'entries' => $stampedeEntries,
        ];
    }

    $tStampede = hrtime(true);
    $stampedeRun = runConcurrentWorkers('zip_stampede', $payloads, $scenarioDir);
    $stampedeWallMs = (hrtime(true) - $tStampede) / 1_000_000.0;

    $stampedeLatMs = [];
    $etagMismatches = 0;
    foreach ($stampedeRun['results'] as $r) {
        $stampedeLatMs = array_merge($stampedeLatMs, $r['latencies_ms'] ?? []);
        $allErrors = array_merge($allErrors, $r['errors'] ?? []);
        $maxChildPeakBytes = max($maxChildPeakBytes, (int) ($r['peak_memory_bytes'] ?? 0));
        foreach (($r['etags'] ?? []) as $path => $etag) {
            if (($expectedEtags[$path] ?? null) !== $etag) {
                $etagMismatches++;
            }
        }
    }
    $allErrors = array_merge($allErrors, $stampedeRun['spawn_errors']);

    // 1B. Concurrent Mixed Cold Extractions across remaining entries
    $remainingEntries = array_merge(array_slice($blobEntries, 1), array_slice($diskEntries, 1));
    $startAt = microtime(true) + 0.20;
    $mixedPayloads = [];
    for ($w = 0; $w < $workers; $w++) {
        $workerEntries = [];
        for ($k = 0; $k < 4; $k++) {
            $workerEntries[] = $remainingEntries[($w * 2 + $k) % count($remainingEntries)];
        }
        $mixedPayloads[] = [
            'worker_id' => $w,
            'start_at' => $startAt,
            'cache_config' => $cacheConfigArr,
            'member_id' => $memberId,
            'entries' => $workerEntries,
        ];
    }

    $tMixed = hrtime(true);
    $mixedRun = runConcurrentWorkers('zip_mixed', $mixedPayloads, $scenarioDir);
    $mixedWallMs = (hrtime(true) - $tMixed) / 1_000_000.0;

    $coldBlobMs = [];
    $coldDiskMs = [];
    foreach ($mixedRun['results'] as $r) {
        $coldBlobMs = array_merge($coldBlobMs, $r['blob_latencies_ms'] ?? []);
        $coldDiskMs = array_merge($coldDiskMs, $r['disk_latencies_ms'] ?? []);
        $allErrors = array_merge($allErrors, $r['errors'] ?? []);
        $maxChildPeakBytes = max($maxChildPeakBytes, (int) ($r['peak_memory_bytes'] ?? 0));
        foreach (($r['etags'] ?? []) as $path => $etag) {
            if (($expectedEtags[$path] ?? null) !== $etag) {
                $etagMismatches++;
            }
        }
    }
    $allErrors = array_merge($allErrors, $mixedRun['spawn_errors']);

    // 1C. Concurrent Warm Cache Hits (all entries now hot in SQLite BLOB + sharded disk)
    $allEntries = array_merge($blobEntries, $diskEntries);
    $startAt = microtime(true) + 0.20;
    $warmPayloads = [];
    for ($w = 0; $w < $workers; $w++) {
        $workerEntries = [];
        for ($k = 0; $k < 12; $k++) {
            $workerEntries[] = $allEntries[($w + $k) % count($allEntries)];
        }
        $warmPayloads[] = [
            'worker_id' => $w,
            'start_at' => $startAt,
            'cache_config' => $cacheConfigArr,
            'member_id' => $memberId,
            'entries' => $workerEntries,
        ];
    }

    $tWarm = hrtime(true);
    $warmRun = runConcurrentWorkers('zip_warm', $warmPayloads, $scenarioDir);
    $warmWallMs = (hrtime(true) - $tWarm) / 1_000_000.0;

    $warmLatMs = [];
    foreach ($warmRun['results'] as $r) {
        $warmLatMs = array_merge($warmLatMs, $r['latencies_ms'] ?? []);
        $allErrors = array_merge($allErrors, $r['errors'] ?? []);
        $maxChildPeakBytes = max($maxChildPeakBytes, (int) ($r['peak_memory_bytes'] ?? 0));
    }
    $allErrors = array_merge($allErrors, $warmRun['spawn_errors']);

    $warmOpsPerSec = $warmWallMs > 0 ? round(count($warmLatMs) / ($warmWallMs / 1000.0), 1) : 0.0;

    return [
        'name' => 'Concurrent Workspace ZIP Extraction',
        'concurrency_mode' => $stampedeRun['concurrency_mode'],
        'workers' => $workers,
        'stampede_coalesced' => computePercentiles($stampedeLatMs),
        'cold_mixed_blob' => computePercentiles($coldBlobMs),
        'cold_mixed_disk' => computePercentiles($coldDiskMs),
        'warm_cache_hits' => computePercentiles($warmLatMs),
        'warm_throughput_ops_sec' => $warmOpsPerSec,
        'wall_ms' => [
            'stampede' => round($stampedeWallMs, 2),
            'mixed_cold' => round($mixedWallMs, 2),
            'warm_hits' => round($warmWallMs, 2),
        ],
        'etag_mismatches' => $etagMismatches,
        'error_count' => count($allErrors),
        'errors_sample' => array_slice($allErrors, 0, 5),
        'max_worker_peak_ram_mb' => round($maxChildPeakBytes / (1024 * 1024), 2),
    ];
}

// ============================================================================
// Scenario 2: SQLite DELETE Journal Mode busy_timeout Contention
// ============================================================================

/**
 * @param array<string, int> $profile
 * @return array<string, mixed>
 */
function benchmarkSqliteContention(string $baseDir, array $profile): array
{
    $scenarioDir = $baseDir . DIRECTORY_SEPARATOR . 'sc2_sqlite';
    mkdir($scenarioDir, 0750, true);

    $workers = $profile['workers'];
    $opsPerWorker = $profile['sqlite_ops_per_worker'];
    $baseClock = time();

    $runPhase = static function (string $phaseName, int $touchThrottleSec) use (
        $scenarioDir,
        $workers,
        $opsPerWorker,
        $baseClock
    ): array {
        $phaseDir = $scenarioDir . DIRECTORY_SEPARATOR . $phaseName;
        $storageDir = $phaseDir . DIRECTORY_SEPARATOR . 'cache';
        mkdir($phaseDir, 0750, true);

        $cacheConfigArr = [
            'cache' => [
                'storage_dir' => $storageDir,
                'sqlite_journal_mode' => 'DELETE',
                'blob_threshold_bytes' => 65536,
                'max_disk_bytes' => 524288000,
                'max_disk_files' => 10000,
                'touch_throttle_sec' => $touchThrottleSec,
            ],
        ];

        $seedStore = new CacheStore(new CacheConfig($cacheConfigArr), static fn (): int => $baseClock);
        $sharedKeys = [];
        for ($i = 0; $i < 16; $i++) {
            $k = hash('sha256', "shared_hot_key_{$phaseName}_{$i}");
            $sharedKeys[] = $k;
            benchPutString($seedStore, $k, str_repeat('H', 4096), "hot_{$i}.txt", 'workspace:shared', 'v1');
        }

        $startAt = microtime(true) + 0.20;
        $payloads = [];
        for ($w = 0; $w < $workers; $w++) {
            $payloads[] = [
                'worker_id' => $w,
                'start_at' => $startAt,
                'cache_config' => $cacheConfigArr,
                'touch_throttle_sec' => $touchThrottleSec,
                'ops_per_worker' => $opsPerWorker,
                'shared_keys' => $sharedKeys,
                'base_clock' => $baseClock,
            ];
        }

        $t0 = hrtime(true);
        $run = runConcurrentWorkers('sqlite_contention', $payloads, $phaseDir);
        $wallMs = (hrtime(true) - $t0) / 1_000_000.0;

        $reads = [];
        $writes = [];
        $invalidates = [];
        $busyErrors = 0;
        $otherErrors = $run['spawn_errors'];
        $maxPeakBytes = 0;

        foreach ($run['results'] as $r) {
            $reads = array_merge($reads, $r['read_latencies_ms'] ?? []);
            $writes = array_merge($writes, $r['write_latencies_ms'] ?? []);
            $invalidates = array_merge($invalidates, $r['invalidate_latencies_ms'] ?? []);
            $busyErrors += (int) ($r['busy_errors'] ?? 0);
            $otherErrors = array_merge($otherErrors, $r['other_errors'] ?? []);
            $maxPeakBytes = max($maxPeakBytes, (int) ($r['peak_memory_bytes'] ?? 0));
        }

        $totalOps = count($reads) + count($writes) + count($invalidates);
        $allOps = array_merge($reads, $writes, $invalidates);

        return [
            'concurrency_mode' => $run['concurrency_mode'],
            'touch_throttle_sec' => $touchThrottleSec,
            'total_ops' => $totalOps,
            'wall_ms' => round($wallMs, 2),
            'throughput_ops_sec' => $wallMs > 0 ? round($totalOps / ($wallMs / 1000.0), 1) : 0.0,
            'all_ops' => computePercentiles($allOps),
            'reads' => computePercentiles($reads),
            'writes' => computePercentiles($writes),
            'invalidations' => computePercentiles($invalidates),
            'sqlite_busy_failures' => $busyErrors,
            'other_errors' => array_slice($otherErrors, 0, 5),
            'max_worker_peak_ram_mb' => round($maxPeakBytes / (1024 * 1024), 2),
        ];
    };

    $unthrottled = $runPhase('unthrottled_t0', 0);
    $throttled = $runPhase('throttled_t300', 300);

    $p95ImprovementPct = $unthrottled['reads']['p95_ms'] > 0
        ? round((($unthrottled['reads']['p95_ms'] - $throttled['reads']['p95_ms']) / $unthrottled['reads']['p95_ms']) * 100.0, 1)
        : 0.0;

    return [
        'name' => 'SQLite DELETE-Mode busy_timeout Contention',
        'journal_mode' => 'DELETE',
        'busy_timeout_ms' => 5000,
        'workers' => $workers,
        'ops_per_worker' => $opsPerWorker,
        'unthrottled_touch_0s' => $unthrottled,
        'production_touch_300s' => $throttled,
        'read_p95_reduction_pct' => $p95ImprovementPct,
        'total_busy_failures' => $unthrottled['sqlite_busy_failures'] + $throttled['sqlite_busy_failures'],
    ];
}

// ============================================================================
// Scenario 3: HTTP 206 Partial Content Byte-Range Streaming Throughput
// ============================================================================

/**
 * @param array<string, int> $profile
 * @return array<string, mixed>
 */
function benchmarkRangeStreaming(string $baseDir, array $profile): array
{
    $scenarioDir = $baseDir . DIRECTORY_SEPARATOR . 'sc3_range';
    $storageDir = $scenarioDir . DIRECTORY_SEPARATOR . 'cache';
    mkdir($scenarioDir, 0750, true);

    $config = new CacheConfig([
        'cache' => [
            'storage_dir' => $storageDir,
            'sqlite_journal_mode' => 'DELETE',
            'blob_threshold_bytes' => 65536,
            'max_single_entry_bytes' => 157286400,
        ],
    ]);

    $store = new CacheStore($config);
    $responder = new HttpFileResponder($store, $config);

    // 1. Seed large disk-backed asset via streaming (never holding full file in RAM!)
    $assetMb = $profile['range_mb'];
    $assetBytes = $assetMb * 1024 * 1024;
    $srcFile = $scenarioDir . DIRECTORY_SEPARATOR . 'large_source.bin';
    $fh = fopen($srcFile, 'wb');
    if ($fh === false) {
        throw new \RuntimeException('Failed to create large Range source file.');
    }
    $block64k = str_repeat('0123456789ABCDEF', 4096); // 64 KB
    $blocks = (int) ($assetBytes / 65536);
    for ($b = 0; $b < $blocks; $b++) {
        fwrite($fh, $block64k);
    }
    fclose($fh);

    $diskKey = hash('sha256', 'range_bench_disk_asset');
    $inStream = fopen($srcFile, 'rb');
    if ($inStream === false) {
        throw new \RuntimeException('Failed to open Range source file.');
    }
    try {
        $diskEntry = $store->putFromStream(
            $diskKey,
            [
                'tier' => CacheEntry::TIER_PRIVATE_ZIP,
                'source_id' => 'workspace:range-bench',
                'source_hash' => 'v1',
                'entry_path' => 'video/stream.mp4',
                'mime_type' => 'video/mp4',
            ],
            $inStream,
            $assetBytes + 65536
        );
    } finally {
        fclose($inStream);
        @unlink($srcFile);
    }

    // 2. Seed 48 KB BLOB-backed asset
    $blobKey = hash('sha256', 'range_bench_blob_asset');
    $blobEntry = benchPutString($store, $blobKey, str_repeat('X', 49152), 'docs/manual.pdf', 'workspace:range-bench');

    // Open zero-copy sink stream (/dev/null on Linux/IONOS, fallback to truncated php://temp)
    $useDevNull = false;
    $sink = @fopen('/dev/null', 'wb');
    if (is_resource($sink)) {
        $useDevNull = true;
    } else {
        $sink = fopen('php://temp/maxmemory:262144', 'w+b');
        if ($sink === false) {
            throw new \RuntimeException('Unable to open benchmark sink stream.');
        }
    }

    $iterations = $profile['range_iterations'];
    $ramBeforeBytes = memory_get_usage(true);
    $peakBeforeBytes = memory_get_peak_usage(true);

    $seq64kLatMs = [];
    $seek512kLatMs = [];
    $blobRangeLatMs = [];
    $cond304LatMs = [];
    $totalBytesStreamed = 0;
    $statusMismatch = 0;

    $tTotalStart = hrtime(true);

    try {
        // 3A. Sequential 64 KB 206 Partial Content chunks across disk file
        for ($i = 0; $i < $iterations; $i++) {
            $start = ($i * 65536) % max(65536, $assetBytes - 65536);
            $end = $start + 65535;
            $t0 = hrtime(true);
            $plan = $responder->prepareResponse($diskEntry, true, null, false, [
                'REQUEST_METHOD' => 'GET',
                'HTTP_RANGE' => sprintf('bytes=%d-%d', $start, $end),
            ]);
            if ($plan['status'] !== 206) {
                $statusMismatch++;
            }
            $written = $responder->streamEntryBytes($diskEntry, $plan['rangeStart'], $plan['rangeEnd'], $sink, false);
            $seq64kLatMs[] = (hrtime(true) - $t0) / 1_000_000.0;
            $totalBytesStreamed += $written;
            if (!$useDevNull) {
                ftruncate($sink, 0);
                rewind($sink);
            }
        }

        // 3B. Random-offset 512 KB 206 seeks across disk file (tests fseek + multi-chunk 64 KB streaming)
        $seekIterations = max(16, (int) ($iterations / 2));
        $maxSeekStart = max(0, $assetBytes - 524288);
        for ($i = 0; $i < $seekIterations; $i++) {
            // Deterministic pseudo-random spread across the entire asset
            $start = $maxSeekStart > 0 ? (($i * 1048583) % $maxSeekStart) : 0;
            $end = min($assetBytes - 1, $start + 524287);
            $t0 = hrtime(true);
            $plan = $responder->prepareResponse($diskEntry, true, null, false, [
                'REQUEST_METHOD' => 'GET',
                'HTTP_RANGE' => sprintf('bytes=%d-%d', $start, $end),
            ]);
            if ($plan['status'] !== 206) {
                $statusMismatch++;
            }
            $written = $responder->streamEntryBytes($diskEntry, $plan['rangeStart'], $plan['rangeEnd'], $sink, false);
            $seek512kLatMs[] = (hrtime(true) - $t0) / 1_000_000.0;
            $totalBytesStreamed += $written;
            if (!$useDevNull) {
                ftruncate($sink, 0);
                rewind($sink);
            }
        }

        // 3C. BLOB 206 Range + Suffix Range streaming
        for ($i = 0; $i < $iterations; $i++) {
            $rangeHdr = ($i % 2 === 0) ? 'bytes=0-16383' : 'bytes=-8192';
            $t0 = hrtime(true);
            $plan = $responder->prepareResponse($blobEntry, true, null, false, [
                'REQUEST_METHOD' => 'GET',
                'HTTP_RANGE' => $rangeHdr,
            ]);
            if ($plan['status'] !== 206) {
                $statusMismatch++;
            }
            $written = $responder->streamEntryBytes($blobEntry, $plan['rangeStart'], $plan['rangeEnd'], $sink, false);
            $blobRangeLatMs[] = (hrtime(true) - $t0) / 1_000_000.0;
            $totalBytesStreamed += $written;
            if (!$useDevNull) {
                ftruncate($sink, 0);
                rewind($sink);
            }
        }

        // 3D. 304 Not Modified conditional ETag revalidation fast-path
        for ($i = 0; $i < $iterations; $i++) {
            $t0 = hrtime(true);
            $plan = $responder->prepareResponse($diskEntry, true, null, false, [
                'REQUEST_METHOD' => 'GET',
                'HTTP_IF_NONE_MATCH' => $diskEntry->etag,
            ]);
            if ($plan['status'] !== 304) {
                $statusMismatch++;
            }
            $cond304LatMs[] = (hrtime(true) - $t0) / 1_000_000.0;
        }
    } finally {
        fclose($sink);
    }

    $totalWallSec = (hrtime(true) - $tTotalStart) / 1_000_000_000.0;
    $throughputMbSec = $totalWallSec > 0 ? round(($totalBytesStreamed / (1024 * 1024)) / $totalWallSec, 2) : 0.0;
    $peakAfterBytes = memory_get_peak_usage(true);

    return [
        'name' => 'HTTP 206 Range Streaming Throughput',
        'disk_asset_mb' => $assetMb,
        'total_streamed_mb' => round($totalBytesStreamed / (1024 * 1024), 2),
        'aggregate_throughput_mb_sec' => $throughputMbSec,
        'disk_206_64k_seq' => computePercentiles($seq64kLatMs),
        'disk_206_512k_seek' => computePercentiles($seek512kLatMs),
        'blob_206_range' => computePercentiles($blobRangeLatMs),
        'conditional_304' => computePercentiles($cond304LatMs),
        'status_mismatches' => $statusMismatch,
        'ram_before_mb' => round($ramBeforeBytes / (1024 * 1024), 2),
        'peak_ram_mb' => round($peakAfterBytes / (1024 * 1024), 2),
        'peak_ram_delta_mb' => round(max(0, $peakAfterBytes - $peakBeforeBytes) / (1024 * 1024), 2),
    ];
}

// ============================================================================
// Scenario 4: Dual-Quota LRU Garbage Collection Latency (10,000-Inode Scale)
// ============================================================================

/**
 * Fast bulk seeder creating real SQLite rows + real sharded `.bin` files on disk
 * so IONOS-scale 10,000+ inode GC latency can be measured realistically in seconds.
 *
 * @return array{seed_ms: float, disk_seeded: int, blob_seeded: int, expired_seeded: int, orphans_seeded: int, locks_seeded: int}
 */
function seedGcDataset(
    CacheStore $store,
    CacheConfig $config,
    int $now,
    int $diskCount,
    int $blobCount,
    int $expiredCount,
    int $orphanCount,
    int $staleLockCount
): array {
    $t0 = hrtime(true);
    $pdo = $store->pdo();
    $privateDir = $config->privateDir();
    $locksDir = $config->locksDir();

    // Pre-create 256 hex shard directories only as needed
    $createdShards = [];
    $diskPayload = str_repeat('D', 768); // > 512B threshold, small enough to seed 10k+ inodes rapidly
    $blobPayload = str_repeat('B', 256); // <= 512B threshold (0 inodes)

    $pdo->exec('BEGIN IMMEDIATE');
    try {
        $stmt = $pdo->prepare(
            'INSERT OR REPLACE INTO cache_entries ('
            . 'cache_key, tier, domain, source_id, source_hash, entry_path, '
            . 'storage_mode, blob_data, disk_path, mime_type, etag, size_bytes, '
            . 'created_at, last_accessed_at, expires_at'
            . ') VALUES ('
            . ':k, :tier, NULL, :src, :hash, :path, '
            . ':mode, :blob, :dpath, :mime, :etag, :size, '
            . ':created, :accessed, :expires'
            . ')'
        );

        // 1. Seed 0-inode BLOB entries (older timestamps to verify inode eviction preserves BLOBs!)
        for ($b = 0; $b < $blobCount; $b++) {
            $key = hash('sha256', "gc_blob_{$b}");
            $ts = $now - 50000 + $b;
            $stmt->execute([
                ':k' => $key,
                ':tier' => CacheEntry::TIER_PRIVATE_ZIP,
                ':src' => 'workspace:gc-blobs',
                ':hash' => 'v1',
                ':path' => "blobs/b_{$b}.txt",
                ':mode' => CacheEntry::STORAGE_BLOB,
                ':blob' => $blobPayload,
                ':dpath' => null,
                ':mime' => 'text/plain',
                ':etag' => '"blob' . $b . '"',
                ':size' => 256,
                ':created' => $ts,
                ':accessed' => $ts,
                ':expires' => null,
            ]);
        }

        // 2. Seed physical disk-backed .bin entries
        for ($d = 0; $d < $diskCount; $d++) {
            $key = hash('sha256', "gc_disk_{$d}");
            $relPath = SafePath::shardedRelativePath($key);
            $shard = substr($relPath, 0, 2);
            $shardDir = $privateDir . DIRECTORY_SEPARATOR . $shard;
            if (!isset($createdShards[$shard])) {
                if (!is_dir($shardDir)) {
                    mkdir($shardDir, 0750, true);
                }
                $createdShards[$shard] = true;
            }
            file_put_contents($privateDir . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $relPath), $diskPayload);

            $ts = $now - 20000 + $d;
            $stmt->execute([
                ':k' => $key,
                ':tier' => CacheEntry::TIER_PRIVATE_ZIP,
                ':src' => 'workspace:gc-disk',
                ':hash' => 'v1',
                ':path' => "disk/d_{$d}.bin",
                ':mode' => CacheEntry::STORAGE_DISK,
                ':blob' => null,
                ':dpath' => $relPath,
                ':mime' => 'application/octet-stream',
                ':etag' => '"disk' . $d . '"',
                ':size' => 768,
                ':created' => $ts,
                ':accessed' => $ts,
                ':expires' => null,
            ]);
        }

        // 3. Seed expired entries (50% BLOB, 50% disk)
        for ($e = 0; $e < $expiredCount; $e++) {
            $key = hash('sha256', "gc_expired_{$e}");
            $isDisk = ($e % 2 === 0);
            $relPath = null;
            if ($isDisk) {
                $relPath = SafePath::shardedRelativePath($key);
                $shard = substr($relPath, 0, 2);
                $shardDir = $privateDir . DIRECTORY_SEPARATOR . $shard;
                if (!isset($createdShards[$shard])) {
                    if (!is_dir($shardDir)) {
                        mkdir($shardDir, 0750, true);
                    }
                    $createdShards[$shard] = true;
                }
                file_put_contents($privateDir . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $relPath), $diskPayload);
            }

            $stmt->execute([
                ':k' => $key,
                ':tier' => CacheEntry::TIER_PRIVATE_ZIP,
                ':src' => 'workspace:gc-expired',
                ':hash' => 'v1',
                ':path' => "exp/e_{$e}.bin",
                ':mode' => $isDisk ? CacheEntry::STORAGE_DISK : CacheEntry::STORAGE_BLOB,
                ':blob' => $isDisk ? null : $blobPayload,
                ':dpath' => $relPath,
                ':mime' => 'application/octet-stream',
                ':etag' => '"exp' . $e . '"',
                ':size' => $isDisk ? 768 : 256,
                ':created' => $now - 7200,
                ':accessed' => $now - 7200,
                ':expires' => $now - 60,
            ]);
        }

        $pdo->exec('COMMIT');
    } catch (\Throwable $e) {
        $pdo->exec('ROLLBACK');
        throw $e;
    }

    // 4. Plant orphan .bin & stale .tmp files across shard dirs
    for ($o = 0; $o < $orphanCount; $o++) {
        $shard = sprintf('%02x', $o % 256);
        $shardDir = $privateDir . DIRECTORY_SEPARATOR . $shard;
        if (!is_dir($shardDir)) {
            mkdir($shardDir, 0750, true);
        }
        if ($o % 4 === 0) {
            $tmpFile = $shardDir . DIRECTORY_SEPARATOR . sprintf('.orphan_%d.tmp', $o);
            file_put_contents($tmpFile, 'stale');
            touch($tmpFile, $now - 7200);
        } else {
            file_put_contents($shardDir . DIRECTORY_SEPARATOR . sprintf('deadbeef%04x.bin', $o), 'orphan');
        }
    }

    // 5. Plant stale unlocked .lock files (> 3600s old)
    for ($l = 0; $l < $staleLockCount; $l++) {
        $lockFile = $locksDir . DIRECTORY_SEPARATOR . sprintf('stale_%04d.lock', $l);
        file_put_contents($lockFile, '');
        touch($lockFile, $now - 7200);
    }

    return [
        'seed_ms' => round((hrtime(true) - $t0) / 1_000_000.0, 2),
        'disk_seeded' => $diskCount,
        'blob_seeded' => $blobCount,
        'expired_seeded' => $expiredCount,
        'orphans_seeded' => $orphanCount,
        'locks_seeded' => $staleLockCount,
    ];
}

/**
 * @param array<string, int> $profile
 * @return array<string, mixed>
 */
function benchmarkDualQuotaGc(string $baseDir, array $profile): array
{
    $scenarioDir = $baseDir . DIRECTORY_SEPARATOR . 'sc4_gc';
    $storageDir = $scenarioDir . DIRECTORY_SEPARATOR . 'cache';
    mkdir($scenarioDir, 0750, true);

    $now = time();
    $clock = static function () use (&$now): int {
        return $now;
    };

    $maxInodes = $profile['gc_max_inodes'];
    $seedInodes = $profile['gc_seed_inodes'];
    $seedBlobs = $profile['gc_seed_blobs'];
    $seedExpired = $profile['gc_seed_expired'];
    $seedOrphans = $profile['gc_seed_orphans'];
    $seedStaleLocks = $profile['gc_seed_stale_locks'];
    $rounds = $profile['gc_rounds'];

    $config = new CacheConfig([
        'cache' => [
            'storage_dir' => $storageDir,
            'sqlite_journal_mode' => 'DELETE',
            'blob_threshold_bytes' => 512,
            'max_disk_bytes' => 524288000, // 500 MB — focus primary eviction on max_disk_files inode cap
            'max_disk_files' => $maxInodes,
        ],
    ]);

    $store = new CacheStore($config, $clock);
    $gc = new CacheGarbageCollector($store, $config, $clock, 3600);

    // 4A. Heavy initial full-quota + expired + orphan + stale-lock GC pass
    $seedStats = seedGcDataset($store, $config, $now, $seedInodes, $seedBlobs, $seedExpired, $seedOrphans, $seedStaleLocks);

    $tInitial = hrtime(true);
    $initialStats = $gc->run(true);
    $initialGcMs = (hrtime(true) - $tInitial) / 1_000_000.0;

    $invariantsOk = (
        $initialStats['skipped'] === false
        && $initialStats['remaining_disk_files'] <= $maxInodes
        && $initialStats['remaining_blob_entries'] === $seedBlobs
        && $initialStats['expired_deleted'] === $seedExpired
        && $initialStats['orphans_deleted'] === $seedOrphans
        && $initialStats['locks_deleted'] === $seedStaleLocks
    );

    // 4B. Repeated incremental over-quota eviction passes (e.g. +25 disk files & +5 expired per round)
    $incrementalGcMs = [];
    for ($r = 0; $r < $rounds; $r++) {
        $now += 60;
        for ($j = 0; $j < 25; $j++) {
            $k = hash('sha256', "gc_inc_r{$r}_j{$j}");
            benchPutString($store, $k, str_repeat('I', 768), "inc/r{$r}_{$j}.bin", 'workspace:gc-inc');
        }
        for ($e = 0; $e < 5; $e++) {
            $k = hash('sha256', "gc_inc_exp_r{$r}_e{$e}");
            benchPutString($store, $k, str_repeat('E', 200), "inc/exp_{$r}_{$e}.txt", 'workspace:gc-inc', 'v1', $now - 5);
        }

        $t0 = hrtime(true);
        $roundStats = $gc->run(true);
        $incrementalGcMs[] = (hrtime(true) - $t0) / 1_000_000.0;
        if ($roundStats['remaining_disk_files'] > $maxInodes) {
            $invariantsOk = false;
        }
    }

    // 4C. Repeated steady-state (under-quota) GC scan passes across the full resident inode set
    $steadyGcMs = [];
    for ($r = 0; $r < $rounds; $r++) {
        $t0 = hrtime(true);
        $gc->run(true);
        $steadyGcMs[] = (hrtime(true) - $t0) / 1_000_000.0;
    }

    return [
        'name' => 'Dual-Quota LRU Garbage Collection',
        'max_disk_files_quota' => $maxInodes,
        'seed' => $seedStats,
        'initial_full_gc_ms' => round($initialGcMs, 3),
        'initial_gc_stats' => [
            'expired_deleted' => $initialStats['expired_deleted'],
            'lru_deleted' => $initialStats['lru_deleted'],
            'orphans_deleted' => $initialStats['orphans_deleted'],
            'locks_deleted' => $initialStats['locks_deleted'],
            'remaining_disk_files' => $initialStats['remaining_disk_files'],
            'remaining_blob_entries' => $initialStats['remaining_blob_entries'],
        ],
        'incremental_eviction_gc' => computePercentiles($incrementalGcMs),
        'steady_state_scan_gc' => computePercentiles($steadyGcMs),
        'invariants_passed' => $invariantsOk,
        'peak_ram_mb' => round(memory_get_peak_usage(true) / (1024 * 1024), 2),
    ];
}

// ============================================================================
// Orchestrate Benchmark Run & Render Report
// ============================================================================

$benchStartedAt = hrtime(true);
$workDir = makeBenchTempDir('papihost_load_bench');

$report = [
    'ok' => true,
    'benchmark' => 'papihost_cache_load_benchmark',
    'ran_at_iso' => gmdate('c'),
    'environment' => [
        'php_version' => PHP_VERSION,
        'os' => PHP_OS_FAMILY,
        'memory_limit' => (string) ini_get('memory_limit'),
        'ionos_ram_ceiling_mb' => 256,
        'proc_open_available' => canUseProcOpen(),
        'scale' => $scale,
        'profile' => $profile,
    ],
    'scenarios' => [],
    'summary' => [],
];

try {
    if (in_array('zip', $enabledScenarios, true)) {
        $report['scenarios']['zip'] = benchmarkConcurrentZipExtraction($workDir, $profile);
    }
    if (in_array('sqlite', $enabledScenarios, true)) {
        $report['scenarios']['sqlite'] = benchmarkSqliteContention($workDir, $profile);
    }
    if (in_array('range', $enabledScenarios, true)) {
        $report['scenarios']['range'] = benchmarkRangeStreaming($workDir, $profile);
    }
    if (in_array('gc', $enabledScenarios, true)) {
        $report['scenarios']['gc'] = benchmarkDualQuotaGc($workDir, $profile);
    }
} finally {
    if (!$keepTemp) {
        removeBenchDir($workDir);
    }
}

$totalElapsedMs = round((hrtime(true) - $benchStartedAt) / 1_000_000.0, 2);
$parentPeakBytes = memory_get_peak_usage(true);
$parentPeakMb = round($parentPeakBytes / (1024 * 1024), 2);
$withinRamBudget = $parentPeakBytes <= $ionosRamCeilingBytes;

$failures = [];
if (isset($report['scenarios']['zip'])) {
    if ($report['scenarios']['zip']['error_count'] > 0 || $report['scenarios']['zip']['etag_mismatches'] > 0) {
        $failures[] = 'ZIP scenario had extraction errors or ETag mismatches.';
    }
}
if (isset($report['scenarios']['sqlite']) && $report['scenarios']['sqlite']['total_busy_failures'] > 0) {
    $failures[] = sprintf('SQLite scenario encountered %d SQLITE_BUSY failures.', $report['scenarios']['sqlite']['total_busy_failures']);
}
if (isset($report['scenarios']['range']) && $report['scenarios']['range']['status_mismatches'] > 0) {
    $failures[] = '206 Range scenario had unexpected HTTP status codes.';
}
if (isset($report['scenarios']['gc']) && !$report['scenarios']['gc']['invariants_passed']) {
    $failures[] = 'Dual-quota GC scenario failed post-eviction quota/BLOB invariants.';
}
if (!$withinRamBudget) {
    $failures[] = sprintf('Peak RAM %.2f MB exceeded IONOS 256 MB ceiling.', $parentPeakMb);
}

$report['ok'] = ($failures === []);
$report['summary'] = [
    'total_duration_ms' => $totalElapsedMs,
    'parent_peak_ram_mb' => $parentPeakMb,
    'within_256mb_ram_ceiling' => $withinRamBudget,
    'failures' => $failures,
];

if ($jsonOnly) {
    echo json_encode($report, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES) . "\n";
    exit($report['ok'] ? 0 : 1);
}

// Human-readable p50/p95/p99 report
$fmtPct = static function (array $p): string {
    return sprintf(
        'n=%-4d | p50=%7.2f ms | p95=%7.2f ms | p99=%7.2f ms | max=%7.2f ms',
        $p['count'],
        $p['p50_ms'],
        $p['p95_ms'],
        $p['p99_ms'],
        $p['max_ms']
    );
};

echo "===============================================================================\n";
echo "  PapiHost PHP Cache — IONOS Shared Hosting Load & Contention Benchmark\n";
echo "===============================================================================\n";
echo sprintf(
    "PHP %s (%s) | Scale: %s | Workers: %d (%s) | RAM Cap: %s\n",
    PHP_VERSION,
    PHP_OS_FAMILY,
    $scale,
    $profile['workers'],
    canUseProcOpen() ? 'proc_open parallel' : 'sequential fallback',
    (string) ini_get('memory_limit')
);
echo "-------------------------------------------------------------------------------\n";

if (isset($report['scenarios']['zip'])) {
    $s = $report['scenarios']['zip'];
    echo "\n[1] Concurrent Workspace ZIP Extraction (workers={$s['workers']}, errors={$s['error_count']}, etag_mismatches={$s['etag_mismatches']})\n";
    echo "    Stampede flock()   : " . $fmtPct($s['stampede_coalesced']) . "\n";
    echo "    Cold BLOB (<=64KB) : " . $fmtPct($s['cold_mixed_blob']) . "\n";
    echo "    Cold Disk (>64KB)  : " . $fmtPct($s['cold_mixed_disk']) . "\n";
    echo "    Warm Cache Hits    : " . $fmtPct($s['warm_cache_hits']) . sprintf(" | %.1f ops/s\n", $s['warm_throughput_ops_sec']);
}

if (isset($report['scenarios']['sqlite'])) {
    $s = $report['scenarios']['sqlite'];
    $u = $s['unthrottled_touch_0s'];
    $t = $s['production_touch_300s'];
    echo "\n[2] SQLite DELETE-Mode busy_timeout Contention (workers={$s['workers']}, busy_failures={$s['total_busy_failures']})\n";
    echo "    touch=0s   Reads   : " . $fmtPct($u['reads']) . sprintf(" | %.1f ops/s total\n", $u['throughput_ops_sec']);
    echo "    touch=0s   Writes  : " . $fmtPct($u['writes']) . "\n";
    echo "    touch=300s Reads   : " . $fmtPct($t['reads']) . sprintf(" | %.1f ops/s total\n", $t['throughput_ops_sec']);
    echo "    touch=300s Writes  : " . $fmtPct($t['writes']) . "\n";
    echo "    BEGIN IMM. Inval.  : " . $fmtPct($t['invalidations']) . sprintf(" | Read p95 delta: %+.1f%%\n", -$s['read_p95_reduction_pct']);
}

if (isset($report['scenarios']['range'])) {
    $s = $report['scenarios']['range'];
    echo sprintf(
        "\n[3] HTTP 206 Range Streaming (asset=%d MB, streamed=%.2f MB, %.2f MB/s, peak_ram=%.2f MB, delta=+%.2f MB)\n",
        $s['disk_asset_mb'],
        $s['total_streamed_mb'],
        $s['aggregate_throughput_mb_sec'],
        $s['peak_ram_mb'],
        $s['peak_ram_delta_mb']
    );
    echo "    Disk 206 64KB Seq  : " . $fmtPct($s['disk_206_64k_seq']) . "\n";
    echo "    Disk 206 512KB Seek: " . $fmtPct($s['disk_206_512k_seek']) . "\n";
    echo "    BLOB 206 Range     : " . $fmtPct($s['blob_206_range']) . "\n";
    echo "    304 Not Modified   : " . $fmtPct($s['conditional_304']) . "\n";
}

if (isset($report['scenarios']['gc'])) {
    $s = $report['scenarios']['gc'];
    $ig = $s['initial_gc_stats'];
    echo sprintf(
        "\n[4] Dual-Quota LRU GC (quota=%d disk inodes, seeded=%d disk + %d BLOB, invariants=%s)\n",
        $s['max_disk_files_quota'],
        $s['seed']['disk_seeded'],
        $s['seed']['blob_seeded'],
        $s['invariants_passed'] ? 'PASS' : 'FAIL'
    );
    echo sprintf(
        "    Initial Full Pass  : %.2f ms (expired=%d, lru=%d, orphans=%d, locks=%d -> %d disk / %d BLOB left)\n",
        $s['initial_full_gc_ms'],
        $ig['expired_deleted'],
        $ig['lru_deleted'],
        $ig['orphans_deleted'],
        $ig['locks_deleted'],
        $ig['remaining_disk_files'],
        $ig['remaining_blob_entries']
    );
    echo "    Incremental Evict  : " . $fmtPct($s['incremental_eviction_gc']) . "\n";
    echo "    Steady-State Scan  : " . $fmtPct($s['steady_state_scan_gc']) . "\n";
}

echo "\n-------------------------------------------------------------------------------\n";
echo sprintf(
    "STATUS: %s | Total Time: %.2f ms | Peak RAM: %.2f MB / 256 MB\n",
    $report['ok'] ? 'PASS' : 'FAIL',
    $totalElapsedMs,
    $parentPeakMb
);
if ($failures !== []) {
    foreach ($failures as $f) {
        fwrite(STDERR, "  [FAILURE] {$f}\n");
    }
}
echo "===============================================================================\n";

exit($report['ok'] ? 0 : 1);
