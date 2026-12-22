<?php
declare(strict_types=1);

/**
 * Sprint 2 CLI Verification Suite — PapiHost PHP Cache Subsystem
 *
 * Usage:
 *   php php-src/tests/sprint2_test.php
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit("CLI only.\n");
}

require_once dirname(__DIR__) . '/bootstrap.php';

use PapiHost\Cache\CacheConfig;
use PapiHost\Cache\CacheEntry;
use PapiHost\Cache\CacheException;
use PapiHost\Cache\CacheSecurityException;
use PapiHost\Cache\CacheStore;
use PapiHost\Cache\SafePath;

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
 * @param class-string<\Throwable> $expectedClass
 * @param callable(): void $fn
 */
function assertThrows(string $expectedClass, callable $fn, string $label = ''): void
{
    try {
        $fn();
    } catch (\Throwable $e) {
        if ($e instanceof $expectedClass) {
            return;
        }
        throw new \RuntimeException(
            sprintf(
                'Expected %s (%s), got %s: %s',
                $expectedClass,
                $label,
                get_class($e),
                $e->getMessage()
            )
        );
    }

    throw new \RuntimeException(sprintf('Expected %s to be thrown (%s), but nothing was thrown.', $expectedClass, $label));
}

/**
 * @return resource
 */
function makeMemoryStream(string $data)
{
    $stream = fopen('php://temp', 'w+b');
    if ($stream === false) {
        throw new \RuntimeException('Unable to open php://temp stream.');
    }
    if ($data !== '') {
        fwrite($stream, $data);
        rewind($stream);
    }
    return $stream;
}

/**
 * Recursively collects all file paths under `$dir` (including dotfiles/.tmp files).
 *
 * @return string[]
 */
function listFilesRecursive(string $dir): array
{
    if (!is_dir($dir)) {
        return [];
    }

    $files = [];
    $items = scandir($dir);
    if ($items === false) {
        return [];
    }

    foreach ($items as $item) {
        if ($item === '.' || $item === '..') {
            continue;
        }
        $path = $dir . DIRECTORY_SEPARATOR . $item;
        if (is_dir($path) && !is_link($path)) {
            $files = array_merge($files, listFilesRecursive($path));
        } else {
            $files[] = $path;
        }
    }

    return $files;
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

// ---------------------------------------------------------------------------
// 1. SQLite Initialization, PRAGMAs, Table & Indexes
// ---------------------------------------------------------------------------
runTest('CacheStore initializes SQLite with IONOS PRAGMAs, cache_entries table, and indexes', static function (): void {
    $tmpDir = makeTempDir('papihost_s2_init');
    $store = null;

    try {
        $config = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
            ],
        ]);
        $store = new CacheStore($config);

        assertTrue(is_file($config->sqlitePath()), 'SQLite database file must be created');
        assertTrue(is_dir($config->locksDir()), 'Locks directory must be created');
        assertTrue(is_dir($config->privateDir()), 'Private directory must be created');

        $pdo = $store->pdo();
        assertSame('delete', strtolower((string) $pdo->query('PRAGMA journal_mode')->fetchColumn()), 'Default journal_mode must be DELETE');
        assertSame(1, (int) $pdo->query('PRAGMA synchronous')->fetchColumn(), 'synchronous must be NORMAL (1)');
        assertSame(5000, (int) $pdo->query('PRAGMA busy_timeout')->fetchColumn(), 'busy_timeout must be 5000');
        assertSame(2, (int) $pdo->query('PRAGMA temp_store')->fetchColumn(), 'temp_store must be MEMORY (2)');

        $objects = $pdo->query(
            "SELECT name FROM sqlite_master WHERE type IN ('table', 'index')"
        )->fetchAll(\PDO::FETCH_COLUMN);

        assertTrue(in_array('cache_entries', $objects, true), 'cache_entries table must exist');
        assertTrue(in_array('idx_cache_lru', $objects, true), 'idx_cache_lru index must exist');
        assertTrue(in_array('idx_cache_source', $objects, true), 'idx_cache_source index must exist');
        assertTrue(in_array('idx_cache_expires', $objects, true), 'idx_cache_expires index must exist');

        // Verify optional WAL mode configuration
        $walDir = $tmpDir . DIRECTORY_SEPARATOR . 'cache_wal';
        $walStore = new CacheStore(new CacheConfig([
            'cache' => [
                'storage_dir' => $walDir,
                'sqlite_journal_mode' => 'WAL',
            ],
        ]));
        assertSame('wal', strtolower((string) $walStore->pdo()->query('PRAGMA journal_mode')->fetchColumn()), 'Configured WAL mode must be applied');
        $walStore = null;
    } finally {
        $store = null;
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 2. BLOB vs Disk Boundary (0B, 64KB vs 64KB+1B and 65KB)
// ---------------------------------------------------------------------------
runTest('CacheStore keeps <= 64KB in SQLite BLOB (0 inodes) and spills > 64KB atomically to sharded disk', static function (): void {
    $tmpDir = makeTempDir('papihost_s2_boundary');
    $store = null;

    try {
        $config = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
                'blob_threshold_bytes' => 65536,
            ],
        ]);
        $store = new CacheStore($config);

        // 2a. 0-byte payload -> BLOB
        $emptyKey = hash('sha256', 'private_zip|ada|v1|empty.txt');
        $emptyStream = makeMemoryStream('');
        $emptyEntry = $store->putFromStream($emptyKey, [
            'tier' => 'private_zip',
            'source_id' => 'workspace:ada',
            'source_hash' => 'v1',
            'entry_path' => 'empty.txt',
            'mime_type' => 'text/plain',
        ], $emptyStream, 1024 * 1024);
        fclose($emptyStream);

        assertSame(CacheEntry::STORAGE_BLOB, $emptyEntry->storageMode);
        assertSame('', $emptyEntry->blobData);
        assertSame(null, $emptyEntry->diskPath);
        assertSame(0, $emptyEntry->sizeBytes);
        assertSame('"' . hash('sha256', '') . '"', $emptyEntry->etag);

        // 2b. Exact 64 KB (65,536 bytes) with binary NUL bytes -> BLOB, 0 disk files
        $pattern = "\x00\xFF\x01\x7FABCD"; // 8 bytes
        $payload64k = str_repeat($pattern, 8192);
        assertSame(65536, strlen($payload64k));

        $key64k = hash('sha256', 'private_zip|ada|v1|exact64k.bin');
        $stream64k = makeMemoryStream($payload64k);
        $entry64k = $store->putFromStream($key64k, [
            'tier' => 'private_zip',
            'domain' => 'Example.COM:443',
            'source_id' => 'workspace:ada',
            'source_hash' => 'v1',
            'entry_path' => 'exact64k.bin',
            'mime_type' => 'application/octet-stream',
        ], $stream64k, 1024 * 1024);
        fclose($stream64k);

        assertSame(CacheEntry::STORAGE_BLOB, $entry64k->storageMode);
        assertSame(null, $entry64k->diskPath);
        assertSame('example.com', $entry64k->domain);
        assertSame(65536, $entry64k->sizeBytes);
        assertSame('"' . hash('sha256', $payload64k) . '"', $entry64k->etag);
        assertSame($payload64k, $entry64k->blobData);
        assertSame([], listFilesRecursive($config->privateDir()), '64KB BLOB entries must create 0 disk files');

        // Reload 64KB BLOB from SQLite and confirm exact binary fidelity (including NUL bytes)
        $fetched64k = $store->get($key64k);
        assertTrue($fetched64k instanceof CacheEntry, '64KB BLOB entry must be readable via get()');
        assertSame(CacheEntry::STORAGE_BLOB, $fetched64k->storageMode);
        assertSame($payload64k, $fetched64k->blobData);
        assertSame($entry64k->etag, $fetched64k->etag);

        // 2c. 64 KB + 1 byte (65,537 bytes) -> Disk spillover
        $payload64kPlus1 = $payload64k . 'Z';
        assertSame(65537, strlen($payload64kPlus1));

        $key64kPlus1 = hash('sha256', 'private_zip|ada|v1|64k_plus_1.bin');
        $streamPlus1 = makeMemoryStream($payload64kPlus1);
        $entryPlus1 = $store->putFromStream($key64kPlus1, [
            'tier' => 'private_zip',
            'source_id' => 'workspace:ada',
            'source_hash' => 'v1',
            'entry_path' => '64k_plus_1.bin',
            'mime_type' => 'application/octet-stream',
        ], $streamPlus1, 1024 * 1024);
        fclose($streamPlus1);

        assertSame(CacheEntry::STORAGE_DISK, $entryPlus1->storageMode);
        assertSame(null, $entryPlus1->blobData);
        assertSame(SafePath::shardedRelativePath($key64kPlus1), $entryPlus1->diskPath);
        assertSame(65537, $entryPlus1->sizeBytes);
        assertSame('"' . hash('sha256', $payload64kPlus1) . '"', $entryPlus1->etag);

        $absPlus1 = $store->resolveAbsoluteDiskPath($entryPlus1);
        assertTrue(is_file($absPlus1), '64KB+1B entry must exist on disk');
        assertSame($payload64kPlus1, file_get_contents($absPlus1));

        // 2d. 65 KB (66,560 bytes) -> Disk spillover
        $payload65k = str_repeat('PAPIHOST_65KB_DATA_', 3503) . '123'; // 3503*19 + 3 = 66560
        assertSame(66560, strlen($payload65k));

        $key65k = hash('sha256', 'private_zip|ada|v1|asset65k.js');
        $stream65k = makeMemoryStream($payload65k);
        $entry65k = $store->putFromStream($key65k, [
            'tier' => 'private_zip',
            'source_id' => 'workspace:ada',
            'source_hash' => 'v1',
            'entry_path' => 'asset65k.js',
            'mime_type' => 'application/javascript',
        ], $stream65k, 1024 * 1024);
        fclose($stream65k);

        assertSame(CacheEntry::STORAGE_DISK, $entry65k->storageMode);
        assertSame(null, $entry65k->blobData);
        assertSame(SafePath::shardedRelativePath($key65k), $entry65k->diskPath);
        assertSame(66560, $entry65k->sizeBytes);
        assertSame('"' . hash('sha256', $payload65k) . '"', $entry65k->etag);

        $fetched65k = $store->get($key65k);
        assertTrue($fetched65k instanceof CacheEntry, '65KB disk entry must be readable via get()');
        $abs65k = $store->resolveAbsoluteDiskPath($fetched65k);
        assertSame($payload65k, file_get_contents($abs65k));

        // Exactly 2 .bin files on disk and zero leftover .tmp files
        $diskFiles = listFilesRecursive($config->privateDir());
        assertSame(2, count($diskFiles), 'Expected exactly 2 sharded .bin files on disk');
        foreach ($diskFiles as $file) {
            assertTrue(str_ends_with($file, '.bin'), 'Unexpected non-.bin file in private cache: ' . $file);
        }
    } finally {
        $store = null;
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 3. maxBytes Overflow Cleanup (Before and After Disk Spillover)
// ---------------------------------------------------------------------------
runTest('putFromStream aborts on maxBytes overflow, removes temp files, and writes 0 DB rows', static function (): void {
    $tmpDir = makeTempDir('papihost_s2_overflow');
    $store = null;

    try {
        $config = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
                'blob_threshold_bytes' => 65536,
            ],
        ]);
        $store = new CacheStore($config);

        // 3a. Overflow before disk spillover
        $smallOverflowKey = hash('sha256', 'overflow|small');
        $streamSmall = makeMemoryStream(str_repeat('A', 2048));
        assertThrows(CacheSecurityException::class, static function () use ($store, $smallOverflowKey, $streamSmall): void {
            $store->putFromStream($smallOverflowKey, [
                'source_id' => 'workspace:ada',
                'source_hash' => 'v1',
                'entry_path' => 'too-big-small.txt',
            ], $streamSmall, 1024);
        }, 'small maxBytes overflow');
        fclose($streamSmall);

        assertSame(null, $store->get($smallOverflowKey));
        assertSame([], listFilesRecursive($config->privateDir()));

        // 3b. Overflow AFTER spilling past 64KB to temp disk file (e.g., Zip Bomb)
        $bombKey = hash('sha256', 'overflow|zipbomb');
        $streamBomb = makeMemoryStream(str_repeat('B', 200 * 1024));
        assertThrows(CacheSecurityException::class, static function () use ($store, $bombKey, $streamBomb): void {
            $store->putFromStream($bombKey, [
                'source_id' => 'workspace:ada',
                'source_hash' => 'v1',
                'entry_path' => 'bomb.bin',
            ], $streamBomb, 100 * 1024);
        }, 'spilled maxBytes overflow');
        fclose($streamBomb);

        assertSame(null, $store->get($bombKey), 'Aborted oversized entry must not exist in SQLite');
        assertSame([], listFilesRecursive($config->privateDir()), 'Aborted oversized stream must leave 0 temp or .bin files');
    } finally {
        $store = null;
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 4. Atomic Overwrite, Disk-to-BLOB Cleanup, and Self-Healing Missing Disk File
// ---------------------------------------------------------------------------
runTest('CacheStore handles atomic overwrite, disk-to-blob cleanup, and missing disk file self-healing', static function (): void {
    $tmpDir = makeTempDir('papihost_s2_replace');
    $store = null;

    try {
        $config = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
                'blob_threshold_bytes' => 65536,
            ],
        ]);
        $store = new CacheStore($config);

        $key = hash('sha256', 'replace|same_key');

        // Initial 65KB disk write
        $s1 = makeMemoryStream(str_repeat('1', 66560));
        $e1 = $store->putFromStream($key, [
            'source_id' => 'workspace:ada',
            'source_hash' => 'v1',
            'entry_path' => 'file.bin',
        ], $s1, 1024 * 1024);
        fclose($s1);
        $absPath = $store->resolveAbsoluteDiskPath($e1);
        assertTrue(is_file($absPath), 'Initial disk file must exist');

        // Overwrite with 70KB disk payload
        $payload2 = str_repeat('2', 71680);
        $s2 = makeMemoryStream($payload2);
        $e2 = $store->putFromStream($key, [
            'source_id' => 'workspace:ada',
            'source_hash' => 'v1',
            'entry_path' => 'file.bin',
        ], $s2, 1024 * 1024);
        fclose($s2);
        assertSame($payload2, file_get_contents($store->resolveAbsoluteDiskPath($e2)));
        assertSame(1, count(listFilesRecursive($config->privateDir())), 'Atomic replace must leave exactly 1 .bin file');

        // Overwrite same key with small BLOB -> old .bin file must be unlinked
        $s3 = makeMemoryStream('tiny');
        $e3 = $store->putFromStream($key, [
            'source_id' => 'workspace:ada',
            'source_hash' => 'v1',
            'entry_path' => 'file.bin',
        ], $s3, 1024 * 1024);
        fclose($s3);
        assertSame(CacheEntry::STORAGE_BLOB, $e3->storageMode);
        assertSame([], listFilesRecursive($config->privateDir()), 'Disk-to-BLOB transition must remove old .bin file');

        // Self-healing when a disk file disappears externally
        $missingKey = hash('sha256', 'replace|vanished');
        $s4 = makeMemoryStream(str_repeat('X', 70000));
        $e4 = $store->putFromStream($missingKey, [
            'source_id' => 'workspace:ada',
            'source_hash' => 'v1',
            'entry_path' => 'vanished.bin',
        ], $s4, 1024 * 1024);
        fclose($s4);

        $vanishedPath = $store->resolveAbsoluteDiskPath($e4);
        assertTrue(unlink($vanishedPath), 'Test must unlink .bin file to simulate missing disk file');
        assertSame(null, $store->get($missingKey), 'get() must return null when backing disk file is missing');

        $stmtMissing = $store->pdo()->prepare('SELECT COUNT(*) FROM cache_entries WHERE cache_key = :k');
        $stmtMissing->execute([':k' => $missingKey]);
        $rowCount = (int) $stmtMissing->fetchColumn();
        assertSame(0, $rowCount, 'get() must self-heal and delete stale DB row when disk file is missing');
    } finally {
        $store = null;
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 5. TTL Expiry Cleanup (BLOB + Disk + Non-Expiring)
// ---------------------------------------------------------------------------
runTest('get() enforces TTL expiry and cleans up expired BLOB and disk entries', static function (): void {
    $tmpDir = makeTempDir('papihost_s2_ttl');
    $store = null;

    try {
        $now = 1700000000;
        $config = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
                'blob_threshold_bytes' => 65536,
            ],
        ]);
        $store = new CacheStore($config, static function () use (&$now): int {
            return $now;
        });

        $blobKey = hash('sha256', 'ttl|blob');
        $sBlob = makeMemoryStream('ephemeral-blob');
        $store->putFromStream($blobKey, [
            'tier' => 'public',
            'source_id' => 'domain:example.com',
            'source_hash' => 'rel-1',
            'entry_path' => '/index.html',
            'mime_type' => 'text/html',
            'expires_at' => $now + 60,
        ], $sBlob, 1024 * 1024);
        fclose($sBlob);

        $diskKey = hash('sha256', 'ttl|disk');
        $sDisk = makeMemoryStream(str_repeat('D', 70000));
        $diskEntry = $store->putFromStream($diskKey, [
            'tier' => 'public',
            'source_id' => 'domain:example.com',
            'source_hash' => 'rel-1',
            'entry_path' => '/bundle.js',
            'mime_type' => 'application/javascript',
            'ttl_sec' => 60,
        ], $sDisk, 1024 * 1024);
        fclose($sDisk);
        $diskAbsPath = $store->resolveAbsoluteDiskPath($diskEntry);

        $permKey = hash('sha256', 'ttl|permanent');
        $sPerm = makeMemoryStream('version-only');
        $store->putFromStream($permKey, [
            'tier' => 'private_zip',
            'source_id' => 'workspace:ada',
            'source_hash' => 'v1',
            'entry_path' => 'doc.txt',
        ], $sPerm, 1024 * 1024);
        fclose($sPerm);

        // At t + 59: all entries valid
        $now = 1700000059;
        assertTrue($store->get($blobKey) instanceof CacheEntry, 'BLOB entry must be valid before expiry');
        assertTrue($store->get($diskKey) instanceof CacheEntry, 'Disk entry must be valid before expiry');
        assertTrue($store->get($permKey) instanceof CacheEntry, 'Non-expiring entry must be valid');

        // At t + 60: TTL entries expired and removed
        $now = 1700000060;
        assertSame(null, $store->get($blobKey), 'Expired BLOB entry must return null');
        assertSame(null, $store->get($diskKey), 'Expired disk entry must return null');
        assertTrue(!file_exists($diskAbsPath), 'Expired disk entry .bin file must be unlinked');

        $remaining = (int) $store->pdo()->query('SELECT COUNT(*) FROM cache_entries')->fetchColumn();
        assertSame(1, $remaining, 'Only non-expiring entry should remain in SQLite');

        // Far future: non-expiring entry still valid
        $now = 1799999999;
        assertTrue($store->get($permKey) instanceof CacheEntry, 'Non-expiring entry must remain valid');
    } finally {
        $store = null;
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 6. Throttled last_accessed_at Touch
// ---------------------------------------------------------------------------
runTest('get() throttles last_accessed_at SQLite writes by touchThrottleSec', static function (): void {
    $tmpDir = makeTempDir('papihost_s2_touch');
    $store = null;

    try {
        $now = 1700000000;
        $config = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
                'touch_throttle_sec' => 300,
            ],
        ]);
        $store = new CacheStore($config, static function () use (&$now): int {
            return $now;
        });

        $key = hash('sha256', 'touch|hot_asset');
        $stream = makeMemoryStream('hot-css-content');
        $store->putFromStream($key, [
            'source_id' => 'workspace:ada',
            'source_hash' => 'v1',
            'entry_path' => 'app.css',
            'mime_type' => 'text/css',
        ], $stream, 1024 * 1024);
        fclose($stream);

        $readDbLastAccessed = static function () use ($store, $key): int {
            $stmt = $store->pdo()->prepare('SELECT last_accessed_at FROM cache_entries WHERE cache_key = :k');
            $stmt->execute([':k' => $key]);
            return (int) $stmt->fetchColumn();
        };

        // +100s (< 300s): no update
        $now = 1700000100;
        $hit1 = $store->get($key);
        assertTrue($hit1 instanceof CacheEntry, 'Expected cache hit at +100s');
        assertSame(1700000000, $hit1->lastAccessedAt, 'In-memory lastAccessedAt must not update before throttle');
        assertSame(1700000000, $readDbLastAccessed(), 'DB last_accessed_at must not update before throttle');

        // +299s (< 300s): still no update
        $now = 1700000299;
        $hit2 = $store->get($key);
        assertTrue($hit2 instanceof CacheEntry, 'Expected cache hit at +299s');
        assertSame(1700000000, $hit2->lastAccessedAt);
        assertSame(1700000000, $readDbLastAccessed());

        // +300s (>= 300s): updates
        $now = 1700000300;
        $hit3 = $store->get($key);
        assertTrue($hit3 instanceof CacheEntry, 'Expected cache hit at +300s');
        assertSame(1700000300, $hit3->lastAccessedAt, 'In-memory lastAccessedAt must update at throttle boundary');
        assertSame(1700000300, $readDbLastAccessed(), 'DB last_accessed_at must update at throttle boundary');

        // +450s (150s since last touch < 300s): throttled again
        $now = 1700000450;
        $hit4 = $store->get($key);
        assertTrue($hit4 instanceof CacheEntry, 'Expected cache hit at +450s');
        assertSame(1700000300, $hit4->lastAccessedAt);
        assertSame(1700000300, $readDbLastAccessed());
    } finally {
        $store = null;
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 7. delete() and invalidateBySource() (Selective & Full)
// ---------------------------------------------------------------------------
runTest('invalidateBySource() purges stale hashes and delete() removes individual entries + disk files', static function (): void {
    $tmpDir = makeTempDir('papihost_s2_invalidate');
    $store = null;

    try {
        $config = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
                'blob_threshold_bytes' => 65536,
            ],
        ]);
        $store = new CacheStore($config);

        $put = static function (string $keySeed, string $sourceId, string $sourceHash, string $payload) use ($store): CacheEntry {
            $key = hash('sha256', $keySeed);
            $s = makeMemoryStream($payload);
            $entry = $store->putFromStream($key, [
                'source_id' => $sourceId,
                'source_hash' => $sourceHash,
                'entry_path' => $keySeed,
            ], $s, 1024 * 1024);
            fclose($s);
            return $entry;
        };

        $v1Blob = $put('ada|v1|small.txt', 'workspace:ada', 'hash_v1', 'small-v1');
        $v1Disk = $put('ada|v1|big.bin', 'workspace:ada', 'hash_v1', str_repeat('1', 70000));
        $v2Blob = $put('ada|v2|small.txt', 'workspace:ada', 'hash_v2', 'small-v2');
        $v2Disk = $put('ada|v2|big.bin', 'workspace:ada', 'hash_v2', str_repeat('2', 70000));
        $otherDisk = $put('bob|v1|big.bin', 'workspace:bob', 'hash_bob', str_repeat('3', 70000));

        $v1DiskAbs = $store->resolveAbsoluteDiskPath($v1Disk);
        $v2DiskAbs = $store->resolveAbsoluteDiskPath($v2Disk);
        $otherDiskAbs = $store->resolveAbsoluteDiskPath($otherDisk);

        // Keep only hash_v2 for workspace:ada
        $removedStale = $store->invalidateBySource('workspace:ada', 'hash_v2');
        assertSame(2, $removedStale, 'Expected 2 stale v1 entries removed');
        assertSame(null, $store->get($v1Blob->cacheKey));
        assertSame(null, $store->get($v1Disk->cacheKey));
        assertTrue(!file_exists($v1DiskAbs), 'Stale v1 disk file must be unlinked');

        assertTrue($store->get($v2Blob->cacheKey) instanceof CacheEntry, 'Current v2 BLOB must remain');
        assertTrue($store->get($v2Disk->cacheKey) instanceof CacheEntry, 'Current v2 disk must remain');
        assertTrue(is_file($v2DiskAbs), 'Current v2 disk file must remain');
        assertTrue($store->get($otherDisk->cacheKey) instanceof CacheEntry, 'Other workspace must remain untouched');

        // Purge all entries for workspace:ada
        $removedAllAda = $store->invalidateBySource('workspace:ada');
        assertSame(2, $removedAllAda, 'Expected 2 remaining workspace:ada entries removed');
        assertTrue(!file_exists($v2DiskAbs), 'Purged v2 disk file must be unlinked');
        assertTrue(is_file($otherDiskAbs), 'workspace:bob disk file must remain');

        // Single delete()
        assertSame(true, $store->delete($otherDisk->cacheKey), 'delete() must return true for existing entry');
        assertTrue(!file_exists($otherDiskAbs), 'delete() must unlink backing disk file');
        assertSame(false, $store->delete($otherDisk->cacheKey), 'delete() must return false when already deleted');
        assertSame([], listFilesRecursive($config->privateDir()), 'All disk files must be cleaned up');
    } finally {
        $store = null;
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 8. withLock() Exclusive flock() Semantics & Release on Return / Exception
// ---------------------------------------------------------------------------
runTest('withLock() acquires exclusive flock() on locks/{sha256}.lock and releases cleanly', static function (): void {
    $tmpDir = makeTempDir('papihost_s2_lock');
    $store = null;

    try {
        $config = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
            ],
        ]);
        $store = new CacheStore($config);

        $cacheKey = hash('sha256', 'private_zip|ada|v1|locked.pdf');
        $expectedLockFile = $config->locksDir() . DIRECTORY_SEPARATOR . $cacheKey . '.lock';

        $result = $store->withLock($cacheKey, static function () use ($expectedLockFile): string {
            assertTrue(is_file($expectedLockFile), 'Lock file must exist inside withLock()');

            $probe = fopen($expectedLockFile, 'c+');
            assertTrue(is_resource($probe), 'Probe handle must open lock file');
            try {
                $acquired = flock($probe, LOCK_EX | LOCK_NB);
                assertSame(false, $acquired, 'Non-blocking exclusive flock must fail while withLock() holds lock');
            } finally {
                fclose($probe);
            }

            return 'locked-ok';
        });

        assertSame('locked-ok', $result);

        // Lock must now be released
        $probeAfter = fopen($expectedLockFile, 'c+');
        assertTrue(is_resource($probeAfter), 'Probe handle must open lock file after unlock');
        try {
            assertSame(true, flock($probeAfter, LOCK_EX | LOCK_NB), 'Lock must be released after withLock() returns');
            flock($probeAfter, LOCK_UN);
        } finally {
            fclose($probeAfter);
        }

        // Lock must also be released when callback throws
        assertThrows(\RuntimeException::class, static function () use ($store, $cacheKey): void {
            $store->withLock($cacheKey, static function (): never {
                throw new \RuntimeException('simulated failure');
            });
        }, 'exception propagation in withLock');

        $probeAfterErr = fopen($expectedLockFile, 'c+');
        assertTrue(is_resource($probeAfterErr), 'Probe handle must open lock file after exception');
        try {
            assertSame(true, flock($probeAfterErr, LOCK_EX | LOCK_NB), 'Lock must be released when callback throws');
            flock($probeAfterErr, LOCK_UN);
        } finally {
            fclose($probeAfterErr);
        }
    } finally {
        $store = null;
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 9. Security Guards & CacheEntry Immutability
// ---------------------------------------------------------------------------
runTest('CacheEntry and CacheStore enforce immutability, path confinement, and input validation', static function (): void {
    $tmpDir = makeTempDir('papihost_s2_security');
    $store = null;

    try {
        $config = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
            ],
        ]);
        $store = new CacheStore($config);

        // Invalid cache key in putFromStream()
        $s1 = makeMemoryStream('hello');
        assertThrows(CacheSecurityException::class, static function () use ($store, $s1): void {
            $store->putFromStream('../traversal', [
                'source_id' => 'workspace:ada',
                'source_hash' => 'v1',
                'entry_path' => 'a.txt',
            ], $s1, 1024);
        }, 'invalid cache key');
        fclose($s1);

        // Header injection in mime_type
        $s2 = makeMemoryStream('hello');
        assertThrows(CacheSecurityException::class, static function () use ($store, $s2): void {
            $store->putFromStream(hash('sha256', 'badmime'), [
                'source_id' => 'workspace:ada',
                'source_hash' => 'v1',
                'entry_path' => 'a.txt',
                'mime_type' => "text/plain\r\nX-Evil: 1",
            ], $s2, 1024);
        }, 'CRLF in mime_type');
        fclose($s2);

        // Traversal diskPath rejected by resolveAbsoluteDiskPath()
        $craftedDiskEntry = new CacheEntry(
            cacheKey: hash('sha256', 'crafted'),
            tier: CacheEntry::TIER_PRIVATE_ZIP,
            domain: null,
            sourceId: 'workspace:ada',
            sourceHash: 'v1',
            entryPath: 'x.bin',
            storageMode: CacheEntry::STORAGE_DISK,
            blobData: null,
            diskPath: '../../etc/passwd',
            mimeType: 'application/octet-stream',
            etag: '"' . hash('sha256', 'x') . '"',
            sizeBytes: 1,
            createdAt: 1700000000,
            lastAccessedAt: 1700000000,
            expiresAt: null
        );

        assertThrows(CacheSecurityException::class, static function () use ($store, $craftedDiskEntry): void {
            $store->resolveAbsoluteDiskPath($craftedDiskEntry);
        }, 'diskPath traversal');

        // resolveAbsoluteDiskPath() on BLOB entry throws CacheException
        $blobEntry = new CacheEntry(
            cacheKey: hash('sha256', 'blobonly'),
            tier: CacheEntry::TIER_PRIVATE_ZIP,
            domain: null,
            sourceId: 'workspace:ada',
            sourceHash: 'v1',
            entryPath: 'a.txt',
            storageMode: CacheEntry::STORAGE_BLOB,
            blobData: 'abc',
            diskPath: null,
            mimeType: 'text/plain',
            etag: '"' . hash('sha256', 'abc') . '"',
            sizeBytes: 3,
            createdAt: 1700000000,
            lastAccessedAt: 1700000000,
            expiresAt: null
        );

        assertThrows(CacheException::class, static function () use ($store, $blobEntry): void {
            $store->resolveAbsoluteDiskPath($blobEntry);
        }, 'resolveAbsoluteDiskPath on BLOB');

        // Immutability check
        assertThrows(\Error::class, static function () use ($blobEntry): void {
            /** @phpstan-ignore-next-line */
            $blobEntry->etag = '"tampered"';
        }, 'readonly property mutation on CacheEntry');
    } finally {
        $store = null;
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
fwrite(STDOUT, sprintf("\nSprint 2 Verification Complete: %d passed, %d failed.\n", $passed, $failed));
exit($failed === 0 ? 0 : 1);
