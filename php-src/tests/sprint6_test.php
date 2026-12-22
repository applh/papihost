<?php
declare(strict_types=1);

/**
 * Sprint 6 CLI Verification Suite — PapiHost PHP Cache Subsystem
 *
 * Tests:
 * 1. CacheGarbageCollector expired entry cleanup (BLOB + disk, accurate stats, .bin unlink).
 * 2. CacheGarbageCollector maxDiskBytes LRU eviction (oldest last_accessed_at evicted first).
 * 3. CacheGarbageCollector maxDiskFiles inode eviction (disk-only eviction preserving 0-inode BLOBs).
 * 4. CacheGarbageCollector orphan .bin & stale .tmp sweep in storage/cache/private/ + empty shard pruning.
 * 5. CacheGarbageCollector stale .lock sweep (> 3600s) in storage/cache/locks/ (skipping fresh, active flock, cache_gc.lock).
 * 6. CacheGarbageCollector maybeRun() probabilistic trigger (0%, 100%, deterministic RNG).
 * 7. Concurrent GC overlap lock + php-src/bin/jobs/cache_gc.php integration (include return array + lock skip).
 * 8. Sprint 6 Security & IONOS Audit regressions (.htaccess THE_REQUEST /cache/ block & (?i) scripts,
 *    no-gzip on /workspace/, X-PapiHost-Cache MISS/HIT, HttpFileResponder active MIME additions,
 *    ZipCacheExtractor intermediate symlink defense, WorkspaceManager bounded ZIP streaming & POSIX type guard).
 *
 * Usage:
 *   php php-src/tests/sprint6_test.php
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit("CLI only.\n");
}

require_once dirname(__DIR__) . '/bootstrap.php';

use PapiHost\Cache\CacheConfig;
use PapiHost\Cache\CacheEntry;
use PapiHost\Cache\CacheGarbageCollector;
use PapiHost\Cache\CacheSecurityException;
use PapiHost\Cache\CacheStore;
use PapiHost\Cache\HttpFileResponder;
use PapiHost\Cache\ZipCacheExtractor;
use PapiHost\FrontController;
use PapiHost\Security;
use PapiHost\WorkspaceManager;

$passed = 0;
$failed = 0;

/**
 * @param callable(): void $fn
 */
function runTest(string $name, callable $fn): void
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

function assertSame(mixed $expected, mixed $actual, string $message = ''): void
{
    if ($expected !== $actual) {
        $prefix = $message !== '' ? ($message . ' — ') : '';
        throw new \RuntimeException(
            sprintf(
                '%sExpected %s, got %s.',
                $prefix,
                var_export($expected, true),
                var_export($actual, true)
            )
        );
    }
}

function assertTrue(bool $condition, string $message): void
{
    if (!$condition) {
        throw new \RuntimeException($message);
    }
}

/**
 * @param callable(): void $fn
 */
function assertThrows(string $expectedClass, callable $fn, string $message): void
{
    try {
        $fn();
    } catch (\Throwable $e) {
        if ($e instanceof $expectedClass) {
            return;
        }
        throw new \RuntimeException(
            sprintf(
                '%s — Expected exception %s, got %s: %s',
                $message,
                $expectedClass,
                get_class($e),
                $e->getMessage()
            )
        );
    }

    throw new \RuntimeException(sprintf('%s — Expected exception %s was not thrown.', $message, $expectedClass));
}

function makeTempDir(string $prefix): string
{
    $dir = sys_get_temp_dir() . DIRECTORY_SEPARATOR . $prefix . '_' . bin2hex(random_bytes(6));
    if (!mkdir($dir, 0750, true) && !is_dir($dir)) {
        throw new \RuntimeException("Unable to create temp test directory: {$dir}");
    }
    return $dir;
}

function removeTempDir(string $dir): void
{
    if (!is_dir($dir)) {
        return;
    }
    $items = scandir($dir);
    if ($items === false) {
        return;
    }
    foreach ($items as $item) {
        if ($item === '.' || $item === '..') {
            continue;
        }
        $path = $dir . DIRECTORY_SEPARATOR . $item;
        if (is_dir($path) && !is_link($path)) {
            removeTempDir($path);
        } else {
            @unlink($path);
        }
    }
    @rmdir($dir);
}

/**
 * Helper to insert a cache entry from string content.
 */
function putStringEntry(
    CacheStore $store,
    string $cacheKey,
    string $content,
    string $entryPath,
    ?int $expiresAt = null,
    string $sourceId = 'workspace:gc-test'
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
// 1. Expired Entry Cleanup (BLOB + Disk)
// ---------------------------------------------------------------------------
runTest('CacheGarbageCollector deletes expired BLOB and disk entries while preserving active entries', static function (): void {
    if (!extension_loaded('pdo_sqlite')) {
        return;
    }

    $tmpDir = makeTempDir('papihost_s6_expired');

    try {
        $now = 1700005000;
        $clock = static function () use (&$now): int {
            return $now;
        };

        $config = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
                'blob_threshold_bytes' => 1024, // <= 1 KB BLOB, > 1 KB disk
                'max_disk_bytes' => 10 * 1024 * 1024,
                'max_disk_files' => 100,
            ],
        ]);

        $store = new CacheStore($config, $clock);
        $gc = new CacheGarbageCollector($store, $config, $clock);

        // Insert 2 expired entries (1 BLOB, 1 disk) and 2 valid entries (1 no-TTL, 1 future-TTL)
        $expBlobKey = str_repeat('1', 64);
        $expDiskKey = str_repeat('2', 64);
        $validNoTtlKey = str_repeat('3', 64);
        $validFutureKey = str_repeat('4', 64);

        putStringEntry($store, $expBlobKey, str_repeat('A', 200), 'exp-blob.txt', $now - 60);
        $expDiskEntry = putStringEntry($store, $expDiskKey, str_repeat('B', 2048), 'exp-disk.bin', $now - 1);
        putStringEntry($store, $validNoTtlKey, str_repeat('C', 300), 'valid-nottl.txt', null);
        $validDiskEntry = putStringEntry($store, $validFutureKey, str_repeat('D', 2048), 'valid-future.bin', $now + 3600);

        $expDiskAbs = $store->resolveAbsoluteDiskPath($expDiskEntry);
        $validDiskAbs = $store->resolveAbsoluteDiskPath($validDiskEntry);
        assertTrue(is_file($expDiskAbs), 'Expired disk .bin exists prior to GC');
        assertTrue(is_file($validDiskAbs), 'Valid disk .bin exists prior to GC');

        $stats = $gc->run();

        assertSame(false, $stats['skipped'], 'GC should execute');
        assertSame(2, $stats['expired_deleted'], 'Exactly 2 expired entries deleted');
        assertSame(0, $stats['lru_deleted'], 'No LRU eviction needed under quota');
        assertSame(200 + 2048, $stats['freed_bytes'], 'Freed bytes equals sum of expired BLOB + disk');
        assertSame(2, $stats['remaining_entries'], '2 valid entries remain');
        assertSame(1, $stats['remaining_blob_entries'], '1 valid BLOB remains');
        assertSame(1, $stats['remaining_disk_files'], '1 valid disk file remains');
        assertSame(300 + 2048, $stats['remaining_bytes'], 'Remaining bytes accurate');

        assertSame(false, is_file($expDiskAbs), 'Expired disk .bin file unlinked');
        assertTrue(is_file($validDiskAbs), 'Valid disk .bin file preserved');
        assertSame(null, $store->get($expBlobKey), 'Expired BLOB removed from SQLite');
        assertTrue($store->get($validNoTtlKey) !== null, 'No-TTL entry preserved');
        assertTrue($store->get($validFutureKey) !== null, 'Future-TTL entry preserved');
    } finally {
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 2. maxDiskBytes LRU Eviction
// ---------------------------------------------------------------------------
runTest('CacheGarbageCollector evicts oldest last_accessed_at entries until total bytes <= maxDiskBytes', static function (): void {
    if (!extension_loaded('pdo_sqlite')) {
        return;
    }

    $tmpDir = makeTempDir('papihost_s6_maxbytes');

    try {
        $now = 1700010000;
        $clock = static function () use (&$now): int {
            return $now;
        };

        $config = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
                'blob_threshold_bytes' => 512,
                'max_disk_bytes' => 2500, // Only fits 2 entries of 1000 bytes each
                'max_disk_files' => 100,
            ],
        ]);

        $store = new CacheStore($config, $clock);
        $gc = new CacheGarbageCollector($store, $config, $clock);

        $keys = [];
        $diskPaths = [];
        for ($i = 1; $i <= 4; $i++) {
            $now = 1700010000 + ($i * 100);
            $k = hash('sha256', 'lru-bytes-' . $i);
            $keys[$i] = $k;
            $entry = putStringEntry($store, $k, str_repeat((string) $i, 1000), "file_{$i}.bin");
            $diskPaths[$i] = $store->resolveAbsoluteDiskPath($entry);
        }

        // Touch entry #1 so its last_accessed_at becomes newest (should survive LRU!)
        $now = 1700011000;
        $store->pdo()->prepare('UPDATE cache_entries SET last_accessed_at = :ts WHERE cache_key = :k')
            ->execute([':ts' => $now, ':k' => $keys[1]]);

        // Ordering by last_accessed_at ASC is now: #2 (1700010200), #3 (1700010300), #4 (1700010400), #1 (1700011000)
        // Total = 4000 bytes, maxDiskBytes = 2500 -> must evict #2 and #3 (2000 bytes freed -> 2000 remaining)
        $stats = $gc->run();

        assertSame(0, $stats['expired_deleted']);
        assertSame(2, $stats['lru_deleted'], 'Exactly 2 oldest entries evicted');
        assertSame(2000, $stats['freed_bytes'], 'Freed 2000 bytes');
        assertTrue($stats['remaining_bytes'] <= 2500, 'Remaining bytes <= maxDiskBytes');
        assertSame(2000, $stats['remaining_bytes'], 'Remaining bytes is 2000');

        assertSame(null, $store->get($keys[2]), 'Entry #2 (oldest) evicted');
        assertSame(null, $store->get($keys[3]), 'Entry #3 (2nd oldest) evicted');
        assertTrue($store->get($keys[4]) !== null, 'Entry #4 preserved');
        assertTrue($store->get($keys[1]) !== null, 'Touched Entry #1 preserved');

        assertSame(false, is_file($diskPaths[2]), 'Evicted #2 .bin unlinked');
        assertSame(false, is_file($diskPaths[3]), 'Evicted #3 .bin unlinked');
        assertTrue(is_file($diskPaths[4]), 'Preserved #4 .bin remains on disk');
        assertTrue(is_file($diskPaths[1]), 'Preserved #1 .bin remains on disk');
    } finally {
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 3. maxDiskFiles Inode Eviction (Disk-Only, Preserving 0-Inode BLOBs)
// ---------------------------------------------------------------------------
runTest('CacheGarbageCollector enforces maxDiskFiles inode cap on disk entries while preserving 0-inode BLOBs', static function (): void {
    if (!extension_loaded('pdo_sqlite')) {
        return;
    }

    $tmpDir = makeTempDir('papihost_s6_maxfiles');

    try {
        $now = 1700020000;
        $clock = static function () use (&$now): int {
            return $now;
        };

        $config = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
                'blob_threshold_bytes' => 512,
                'max_disk_bytes' => 10 * 1024 * 1024, // High byte budget so only maxDiskFiles triggers
                'max_disk_files' => 2,                // Hard cap: max 2 disk .bin files
            ],
        ]);

        $store = new CacheStore($config, $clock);
        $gc = new CacheGarbageCollector($store, $config, $clock);

        // Insert 3 OLDER BLOB entries (<= 512 B each, consume 0 inodes)
        $blobKeys = [];
        for ($b = 1; $b <= 3; $b++) {
            $now = 1700020000 + $b;
            $k = hash('sha256', 'inode-blob-' . $b);
            $blobKeys[$b] = $k;
            $e = putStringEntry($store, $k, str_repeat('b', 100), "blob_{$b}.txt");
            assertSame(CacheEntry::STORAGE_BLOB, $e->storageMode);
        }

        // Insert 5 NEWER disk entries (> 512 B each, consume 5 inodes)
        $diskKeys = [];
        $diskAbs = [];
        for ($d = 1; $d <= 5; $d++) {
            $now = 1700021000 + ($d * 10);
            $k = hash('sha256', 'inode-disk-' . $d);
            $diskKeys[$d] = $k;
            $e = putStringEntry($store, $k, str_repeat('d', 800), "disk_{$d}.bin");
            assertSame(CacheEntry::STORAGE_DISK, $e->storageMode);
            $diskAbs[$d] = $store->resolveAbsoluteDiskPath($e);
        }

        $stats = $gc->run();

        assertSame(3, $stats['lru_deleted'], '3 oldest disk entries evicted to satisfy maxDiskFiles=2');
        assertSame(2, $stats['remaining_disk_files'], 'Exactly 2 disk files remain');
        assertSame(3, $stats['remaining_blob_entries'], 'All 3 0-inode BLOB entries preserved');
        assertSame(5, $stats['remaining_entries'], '5 total entries remain');

        // Oldest disk entries #1, #2, #3 evicted; newest #4, #5 preserved
        for ($d = 1; $d <= 3; $d++) {
            assertSame(null, $store->get($diskKeys[$d]), "Old disk entry #{$d} evicted");
            assertSame(false, is_file($diskAbs[$d]), "Old disk .bin #{$d} unlinked");
        }
        for ($d = 4; $d <= 5; $d++) {
            assertTrue($store->get($diskKeys[$d]) !== null, "Newest disk entry #{$d} preserved");
            assertTrue(is_file($diskAbs[$d]), "Newest disk .bin #{$d} preserved");
        }
        foreach ($blobKeys as $b => $k) {
            assertTrue($store->get($k) !== null, "0-inode BLOB #{$b} preserved during inode eviction");
        }
    } finally {
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 4. Orphan .bin & Stale .tmp Cleanup in storage/cache/private/
// ---------------------------------------------------------------------------
runTest('CacheGarbageCollector removes orphan .bin and stale .tmp files in private/ and prunes empty shard dirs', static function (): void {
    if (!extension_loaded('pdo_sqlite')) {
        return;
    }

    $tmpDir = makeTempDir('papihost_s6_orphans');

    try {
        $now = time();
        $clock = static function () use ($now): int {
            return $now;
        };

        $config = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
                'blob_threshold_bytes' => 256,
                'max_disk_bytes' => 10 * 1024 * 1024,
                'max_disk_files' => 100,
            ],
        ]);

        $store = new CacheStore($config, $clock);
        $gc = new CacheGarbageCollector($store, $config, $clock, 3600);

        // Create 1 valid tracked disk entry
        $trackedKey = hash('sha256', 'tracked-active-file');
        $trackedEntry = putStringEntry($store, $trackedKey, str_repeat('T', 600), 'tracked.bin');
        $trackedAbs = $store->resolveAbsoluteDiskPath($trackedEntry);
        assertTrue(is_file($trackedAbs), 'Tracked .bin created');

        // Plant orphan .bin in its own shard dir (should be deleted AND shard pruned)
        $orphanShardDir = $config->privateDir() . DIRECTORY_SEPARATOR . 'ff';
        mkdir($orphanShardDir, 0750, true);
        $orphanShardedBin = $orphanShardDir . DIRECTORY_SEPARATOR . 'deadbeef.bin';
        file_put_contents($orphanShardedBin, str_repeat('O', 500));

        // Plant orphan .bin directly in private/ root
        $orphanRootBin = $config->privateDir() . DIRECTORY_SEPARATOR . 'stray.bin';
        file_put_contents($orphanRootBin, str_repeat('R', 250));

        // Plant stale .tmp (> 3600s old) and fresh .tmp (in-flight write) inside tracked shard
        $trackedShardDir = dirname($trackedAbs);
        $staleTmp = $trackedShardDir . DIRECTORY_SEPARATOR . '.tmp.crashed.tmp';
        $freshTmp = $trackedShardDir . DIRECTORY_SEPARATOR . '.tmp.inflight.tmp';
        file_put_contents($staleTmp, str_repeat('S', 150));
        file_put_contents($freshTmp, str_repeat('F', 150));
        touch($staleTmp, $now - 7200);
        touch($freshTmp, $now - 30);

        $stats = $gc->run();

        assertSame(3, $stats['orphans_deleted'], 'Removed 2 orphan .bin + 1 stale .tmp');
        assertSame(500 + 250 + 150, $stats['freed_bytes'], 'Freed bytes equals deleted orphan/tmp sizes');

        assertTrue(is_file($trackedAbs), 'Tracked .bin preserved');
        assertTrue(is_file($freshTmp), 'Fresh in-flight .tmp preserved');
        assertSame(false, is_file($orphanShardedBin), 'Sharded orphan .bin removed');
        assertSame(false, is_dir($orphanShardDir), 'Empty orphan shard directory pruned');
        assertSame(false, is_file($orphanRootBin), 'Root orphan .bin removed');
        assertSame(false, is_file($staleTmp), 'Stale .tmp removed');
    } finally {
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 5. Stale .lock Removal (> 3600s) in storage/cache/locks/
// ---------------------------------------------------------------------------
runTest('CacheGarbageCollector removes stale unlocked .lock files (> 3600s) while preserving fresh, active, and cache_gc.lock', static function (): void {
    if (!extension_loaded('pdo_sqlite')) {
        return;
    }

    $tmpDir = makeTempDir('papihost_s6_locks');

    try {
        $now = time();
        $clock = static function () use ($now): int {
            return $now;
        };

        $config = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
            ],
        ]);

        $store = new CacheStore($config, $clock);
        $gc = new CacheGarbageCollector($store, $config, $clock, 3600);

        $locksDir = $config->locksDir();
        if (!is_dir($locksDir)) {
            mkdir($locksDir, 0750, true);
        }

        // 1. Stale unlocked lock (> 3600s) -> MUST be deleted
        $staleLock = $locksDir . DIRECTORY_SEPARATOR . 'stale_key.lock';
        file_put_contents($staleLock, '');
        touch($staleLock, $now - 4000);

        // 2. Fresh unlocked lock (< 3600s) -> MUST be preserved
        $freshLock = $locksDir . DIRECTORY_SEPARATOR . 'fresh_key.lock';
        file_put_contents($freshLock, '');
        touch($freshLock, $now - 600);

        // 3. Stale lock actively held via flock(LOCK_EX) -> MUST be preserved
        $activeLock = $locksDir . DIRECTORY_SEPARATOR . 'active_worker.lock';
        $activeFp = fopen($activeLock, 'c+');
        assertTrue(is_resource($activeFp), 'Open active lock handle');
        assertTrue(flock($activeFp, LOCK_EX | LOCK_NB), 'Acquire active LOCK_EX');
        touch($activeLock, $now - 7200);

        try {
            $stats = $gc->run();
        } finally {
            flock($activeFp, LOCK_UN);
            fclose($activeFp);
        }

        assertSame(1, $stats['locks_deleted'], 'Exactly 1 stale unlocked .lock removed');
        assertSame(false, is_file($staleLock), 'Stale unlocked .lock deleted');
        assertTrue(is_file($freshLock), 'Fresh .lock preserved');
        assertTrue(is_file($activeLock), 'Actively flocked old .lock preserved');
        assertTrue(is_file($gc->gcLockPath()), 'cache_gc.lock preserved');
    } finally {
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 6. Probabilistic GC Trigger (maybeRun)
// ---------------------------------------------------------------------------
runTest('CacheGarbageCollector maybeRun() honors probabilistic_gc_percent (0%, 100%, and RNG threshold)', static function (): void {
    if (!extension_loaded('pdo_sqlite')) {
        return;
    }

    $tmpDir = makeTempDir('papihost_s6_maybe');

    try {
        $storageDir = $tmpDir . DIRECTORY_SEPARATOR . 'cache';

        // 0% never runs
        $cfgZero = new CacheConfig(['cache' => ['storage_dir' => $storageDir, 'probabilistic_gc_percent' => 0]]);
        $gcZero = new CacheGarbageCollector(new CacheStore($cfgZero), $cfgZero);
        assertSame(null, $gcZero->maybeRun(), '0% returns null');

        // 100% always runs
        $cfgFull = new CacheConfig(['cache' => ['storage_dir' => $storageDir, 'probabilistic_gc_percent' => 100]]);
        $gcFull = new CacheGarbageCollector(new CacheStore($cfgFull), $cfgFull);
        $fullResult = $gcFull->maybeRun();
        assertTrue(is_array($fullResult) && $fullResult['skipped'] === false, '100% runs immediately');

        // 10% with roll = 11 -> null; roll = 10 -> runs
        $cfgTen = new CacheConfig(['cache' => ['storage_dir' => $storageDir, 'probabilistic_gc_percent' => 10]]);
        $storeTen = new CacheStore($cfgTen);

        $gcMiss = new CacheGarbageCollector($storeTen, $cfgTen, null, 3600, static fn (int $min, int $max): int => 11);
        assertSame(null, $gcMiss->maybeRun(), 'Roll 11 > 10% skips GC');

        $gcHit = new CacheGarbageCollector($storeTen, $cfgTen, null, 3600, static fn (int $min, int $max): int => 10);
        $hitResult = $gcHit->maybeRun();
        assertTrue(is_array($hitResult) && $hitResult['skipped'] === false, 'Roll 10 <= 10% executes GC');
    } finally {
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 7. Overlap Lock Protection & bin/jobs/cache_gc.php Integration
// ---------------------------------------------------------------------------
runTest('CacheGarbageCollector and bin/jobs/cache_gc.php skip cleanly when exclusive GC lock is held and return JSON-ready stats', static function (): void {
    if (!extension_loaded('pdo_sqlite')) {
        return;
    }

    $tmpDir = makeTempDir('papihost_s6_cronjob');
    $prevConfigEnv = getenv('PAPIHOST_CONFIG_PATH');

    try {
        $storageDir = $tmpDir . DIRECTORY_SEPARATOR . 'cache';
        $config = new CacheConfig([
            'cache' => [
                'enabled' => true,
                'storage_dir' => $storageDir,
                'blob_threshold_bytes' => 256,
            ],
        ]);

        $store = new CacheStore($config);
        // Seed 1 expired entry so the cron job has real work to clean
        putStringEntry($store, str_repeat('a', 64), 'expired-via-cron', 'cron.txt', time() - 120);

        // 7a. Direct overlap test on CacheGarbageCollector::run()
        $gc = new CacheGarbageCollector($store, $config);
        $lockPath = $gc->gcLockPath();
        $fp = fopen($lockPath, 'c+');
        assertTrue(is_resource($fp) && flock($fp, LOCK_EX | LOCK_NB), 'Hold exclusive GC lock');
        try {
            $skipped = $gc->run(true);
            assertSame(true, $skipped['skipped'], 'Overlapping run() returns skipped=true');
            assertSame('gc_locked', $skipped['reason'], 'Reason is gc_locked');
        } finally {
            flock($fp, LOCK_UN);
            fclose($fp);
        }

        // 7b. Write temporary config.php and execute bin/jobs/cache_gc.php via include (as SystemInspector::runCronJob does)
        $tempConfigFile = $tmpDir . DIRECTORY_SEPARATOR . 'config.php';
        $exportedStorage = var_export($storageDir, true);
        file_put_contents(
            $tempConfigFile,
            "<?php\nreturn ['cache' => ['enabled' => true, 'storage_dir' => {$exportedStorage}, 'blob_threshold_bytes' => 256]];\n"
        );
        putenv('PAPIHOST_CONFIG_PATH=' . $tempConfigFile);

        $jobScript = dirname(__DIR__) . '/bin/jobs/cache_gc.php';
        assertTrue(is_file($jobScript), 'bin/jobs/cache_gc.php exists');

        // Overlap check through job script
        $fp2 = fopen($lockPath, 'c+');
        assertTrue(is_resource($fp2) && flock($fp2, LOCK_EX | LOCK_NB), 'Hold exclusive lock for cron job overlap test');
        try {
            /** @var mixed $lockedResult */
            $lockedResult = (static fn (string $path): mixed => include $path)($jobScript);
            assertTrue(is_array($lockedResult), 'Locked cron job returns array');
            assertSame(true, $lockedResult['ok'] ?? null);
            assertSame(true, $lockedResult['skipped'] ?? null);
            assertSame('gc_already_running', $lockedResult['reason'] ?? null);
        } finally {
            flock($fp2, LOCK_UN);
            fclose($fp2);
        }

        // Normal execution through job script
        /** @var mixed $jobResult */
        $jobResult = (static fn (string $path): mixed => include $path)($jobScript);
        assertTrue(is_array($jobResult), 'Cron job include returns stats array');
        assertSame(true, $jobResult['ok'] ?? null, 'Cron job ok=true');
        assertSame('cache_gc', $jobResult['job'] ?? null, 'Cron job name is cache_gc');
        assertSame(false, $jobResult['skipped'] ?? null, 'Cron job executed');
        assertSame(1, $jobResult['expired_deleted'] ?? null, 'Cron job cleaned 1 expired entry');
        assertTrue(json_encode($jobResult) !== false, 'Cron job result is JSON-serializable');
    } finally {
        if ($prevConfigEnv === false) {
            putenv('PAPIHOST_CONFIG_PATH');
        } else {
            putenv('PAPIHOST_CONFIG_PATH=' . $prevConfigEnv);
        }
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 8. Sprint 6 Security & IONOS Audit Regression Checks
// ---------------------------------------------------------------------------
runTest('Sprint 6 security & IONOS audit patches are enforced across .htaccess, responder, ZipCacheExtractor, and WorkspaceManager', static function (): void {
    // 8a. public/.htaccess direct /cache/ block + workspace no-gzip
    $rootHtaccess = file_get_contents(dirname(__DIR__) . '/public/.htaccess');
    assertTrue(is_string($rootHtaccess), 'Read public/.htaccess');
    assertTrue(
        str_contains($rootHtaccess, 'RewriteCond %{THE_REQUEST} ^[A-Z]+\\s+/+cache(?:/|\\s|\\?) [NC]'),
        'public/.htaccess blocks direct external /cache/ requests'
    );
    assertTrue(
        str_contains($rootHtaccess, 'SetEnvIfNoCase Request_URI "^/workspace/" no-gzip'),
        'public/.htaccess disables mod_deflate on /workspace/ for Range safety'
    );

    // 8b. public/cache/public/.htaccess case-insensitive script deny + X-PapiHost-Cache HIT
    $pubCacheHtaccess = file_get_contents(dirname(__DIR__) . '/public/cache/public/.htaccess');
    assertTrue(is_string($pubCacheHtaccess), 'Read public/cache/public/.htaccess');
    assertTrue(str_contains($pubCacheHtaccess, '(?i)'), 'public/cache/public/.htaccess uses case-insensitive (?i) script block');
    assertTrue(str_contains($pubCacheHtaccess, 'X-PapiHost-Cache "HIT"'), 'public/cache/public/.htaccess emits X-PapiHost-Cache: HIT');

    // 8c. HttpFileResponder expanded active-content MIME detection
    assertTrue(HttpFileResponder::isActiveContentMime('text/xsl'), 'text/xsl treated as active content');
    assertTrue(HttpFileResponder::isActiveContentMime('application/x-httpd-php'), 'application/x-httpd-php treated as active content');

    // 8d. FrontController emits X-PapiHost-Cache: MISS on front-site PHP renders
    $tmpDir = makeTempDir('papihost_s6_audit');
    try {
        $siteDir = $tmpDir . DIRECTORY_SEPARATOR . 'site';
        mkdir($siteDir, 0755, true);
        file_put_contents($siteDir . DIRECTORY_SEPARATOR . 'index.html', '<h1>Audit</h1>');

        $fc = new FrontController([
            'cache' => [
                'enabled' => true,
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
                'public_cache_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'pub_cache',
                'domains_cache_file' => $tmpDir . DIRECTORY_SEPARATOR . 'domains.cache.php',
            ],
            'domains' => [
                'audit.example.com' => [
                    'app' => 'landing',
                    'public_root' => $siteDir,
                    'cache_public' => true,
                ],
            ],
        ]);
        $plan = $fc->prepareFrontSiteResponse('/', [
            'REQUEST_METHOD' => 'GET',
            'HTTP_HOST' => 'audit.example.com',
            'QUERY_STRING' => '',
        ]);
        assertTrue(is_array($plan), 'Audit front-site resolved');
        assertSame('MISS', $plan['headers']['X-PapiHost-Cache'] ?? null, 'FrontController emits X-PapiHost-Cache: MISS');

        // 8e. ZipCacheExtractor intermediate symlink defense inside workspaces_dir
        if (function_exists('symlink') && class_exists(\ZipArchive::class) && extension_loaded('pdo_sqlite')) {
            $workspacesDir = $tmpDir . DIRECTORY_SEPARATOR . 'workspaces';
            $bobVfs = $workspacesDir . DIRECTORY_SEPARATOR . 'bob-dev' . DIRECTORY_SEPARATOR . 'vfs';
            $evilMemberDir = $workspacesDir . DIRECTORY_SEPARATOR . 'evil-dev';
            mkdir($bobVfs, 0750, true);
            mkdir($evilMemberDir, 0750, true);

            $bobZip = $bobVfs . DIRECTORY_SEPARATOR . 'workspace.zip';
            $z = new \ZipArchive();
            assertTrue($z->open($bobZip, \ZipArchive::CREATE | \ZipArchive::OVERWRITE) === true, 'Create Bob ZIP');
            $z->addFromString('secret.txt', 'bob-secret');
            $z->close();

            if (@symlink($bobVfs, $evilMemberDir . DIRECTORY_SEPARATOR . 'vfs')) {
                $cfg = new CacheConfig([
                    'cache' => [
                        'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache_sym',
                        'workspaces_dir' => $workspacesDir,
                    ],
                ]);
                $extractor = new ZipCacheExtractor(new CacheStore($cfg), $cfg);
                assertThrows(
                    CacheSecurityException::class,
                    static function () use ($extractor): void {
                        $extractor->fetchWorkspaceEntry('evil-dev', 'secret.txt');
                    },
                    'ZipCacheExtractor must reject intermediate symlinked vfs directory inside workspaces_dir'
                );
            }
        }

        // 8f. WorkspaceManager::importVfsZip() rejects POSIX symlinks and non-regular file types (e.g., FIFO)
        if (class_exists(\ZipArchive::class) && extension_loaded('pdo_sqlite')) {
            $wsDir = $tmpDir . DIRECTORY_SEPARATOR . 'wm_workspaces';
            $wmConfig = [
                'data_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'wm_data',
                'backup_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'wm_backups',
                'site_root' => $tmpDir . DIRECTORY_SEPARATOR . 'wm_site',
                'workspaces_dir' => $wsDir,
                'read_only' => false,
                'max_upload_bytes' => 5 * 1024 * 1024,
            ];
            $sec = new Security($wmConfig);
            $wm = new WorkspaceManager($sec, $wmConfig);
            $wm->provisionWorkspace('ada-dev');

            // Symlink entry
            $symlinkZip = $tmpDir . DIRECTORY_SEPARATOR . 'symlink.zip';
            $mz = new \ZipArchive();
            assertTrue($mz->open($symlinkZip, \ZipArchive::CREATE | \ZipArchive::OVERWRITE) === true, 'Create symlink ZIP');
            $mz->addFromString('link.txt', '/etc/passwd');
            $mz->setExternalAttributesName('link.txt', \ZipArchive::OPSYS_UNIX, (0120777 << 16));
            $mz->close();
            $symlinkB64 = base64_encode((string) file_get_contents($symlinkZip));

            assertThrows(
                \InvalidArgumentException::class,
                static function () use ($wm, $symlinkB64): void {
                    $wm->importVfsZip('ada-dev', $symlinkB64, 'replace', 5 * 1024 * 1024);
                },
                'WorkspaceManager::importVfsZip() must reject POSIX symlink entries'
            );

            // Non-regular POSIX FIFO entry (0010644)
            $fifoZip = $tmpDir . DIRECTORY_SEPARATOR . 'fifo.zip';
            $fz = new \ZipArchive();
            assertTrue($fz->open($fifoZip, \ZipArchive::CREATE | \ZipArchive::OVERWRITE) === true, 'Create FIFO ZIP');
            $fz->addFromString('pipe.fifo', 'data');
            $fz->setExternalAttributesName('pipe.fifo', \ZipArchive::OPSYS_UNIX, (0010644 << 16));
            $fz->close();
            $fifoB64 = base64_encode((string) file_get_contents($fifoZip));

            assertThrows(
                \InvalidArgumentException::class,
                static function () use ($wm, $fifoB64): void {
                    $wm->importVfsZip('ada-dev', $fifoB64, 'replace', 5 * 1024 * 1024);
                },
                'WorkspaceManager::importVfsZip() must reject non-regular POSIX file types'
            );
        }
    } finally {
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
fwrite(STDOUT, sprintf("\nSprint 6 Verification Complete: %d passed, %d failed.\n", $passed, $failed));
exit($failed === 0 ? 0 : 1);
