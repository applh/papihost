<?php
declare(strict_types=1);

/**
 * Sprint 3 CLI Verification Suite — PapiHost PHP Cache Subsystem
 *
 * Tests ZipCacheExtractor (cold extraction, warm hit without ZipArchive open,
 * ZIP modification auto-invalidation, Zip Slip & confinement rejection, POSIX
 * symlink rejection, Zip Bomb maxSingleEntryBytes abort, MIME detection) and
 * WorkspaceManager optional CacheStore invalidation hooks.
 *
 * Usage:
 *   php php-src/tests/sprint3_test.php
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit("CLI only.\n");
}

require_once dirname(__DIR__) . '/bootstrap.php';

use PapiHost\Cache\CacheConfig;
use PapiHost\Cache\CacheEntry;
use PapiHost\Cache\CacheException;
use PapiHost\Cache\CacheNotFoundException;
use PapiHost\Cache\CacheSecurityException;
use PapiHost\Cache\CacheStore;
use PapiHost\Cache\ZipCacheExtractor;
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

/**
 * Creates a real ZIP archive on disk with optional UNIX external attribute overrides.
 *
 * @param array<string, string> $entries Map of entry path => raw bytes
 * @param array<string, int> $posixModes Map of entry path => full 16-bit POSIX mode (e.g. 0120777)
 */
function createZipFixture(string $zipPath, array $entries, array $posixModes = []): void
{
    $dir = dirname($zipPath);
    if (!is_dir($dir) && !mkdir($dir, 0750, true) && !is_dir($dir)) {
        throw new \RuntimeException("Unable to create fixture parent directory: {$dir}");
    }

    if (is_file($zipPath)) {
        @unlink($zipPath);
    }

    $zip = new \ZipArchive();
    if ($zip->open($zipPath, \ZipArchive::CREATE | \ZipArchive::OVERWRITE) !== true) {
        throw new \RuntimeException("Unable to create ZIP fixture at {$zipPath}");
    }

    foreach ($entries as $name => $content) {
        if (!$zip->addFromString($name, $content)) {
            $zip->close();
            throw new \RuntimeException("Failed adding '{$name}' to ZIP fixture.");
        }
        if (isset($posixModes[$name])) {
            $zip->setExternalAttributesName($name, \ZipArchive::OPSYS_UNIX, ($posixModes[$name] << 16));
        }
    }

    $zip->close();
    clearstatcache(true, $zipPath);
}

function countRowsForSource(CacheStore $store, string $sourceId): int
{
    $stmt = $store->pdo()->prepare('SELECT COUNT(*) FROM cache_entries WHERE source_id = :sid');
    $stmt->execute([':sid' => $sourceId]);
    return (int) $stmt->fetchColumn();
}

// Minimal valid 1x1 transparent PNG binary for finfo fallback verification
$TINY_PNG = base64_decode(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    true
);
if (!is_string($TINY_PNG)) {
    throw new \RuntimeException('Failed decoding tiny PNG fixture.');
}

// ---------------------------------------------------------------------------
// 1. Cold Extraction (BLOB & Disk) + Accurate Web Asset & finfo MIME Detection
// ---------------------------------------------------------------------------
runTest('Cold extraction caches BLOB (<=64KB) and disk (>64KB) entries with accurate MIME detection', static function () use ($TINY_PNG): void {
    $tmpDir = makeTempDir('papihost_s3_cold');
    $store = null;

    try {
        $workspacesDir = $tmpDir . DIRECTORY_SEPARATOR . 'workspaces';
        $zipPath = $workspacesDir . DIRECTORY_SEPARATOR . 'ada-dev' . DIRECTORY_SEPARATOR . 'vfs' . DIRECTORY_SEPARATOR . 'workspace.zip';

        $cssContent = "body { color: #111; font-family: sans-serif; }\n";
        $mjsContent = "export const version = '3.0.0';\n";
        $svgContent = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"></svg>';
        $largePdfContent = "%PDF-1.4\n" . str_repeat("0123456789ABCDEF", 4500); // > 72 KB

        createZipFixture($zipPath, [
            'assets/app.css' => $cssContent,
            'assets/module.mjs' => $mjsContent,
            'assets/icon.svg' => $svgContent,
            'docs/manual.pdf' => $largePdfContent,
            'raw/image-no-ext' => $TINY_PNG,
            'notes/empty.txt' => '',
        ]);

        $config = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
                'workspaces_dir' => $workspacesDir,
                'blob_threshold_bytes' => 65536,
            ],
        ]);
        $store = new CacheStore($config);
        $extractor = new ZipCacheExtractor($store);

        // Small CSS -> BLOB
        $cssEntry = $extractor->fetchWorkspaceEntry('Ada-Dev', 'assets/app.css', 'Client.Example.COM:443');
        assertSame(CacheEntry::TIER_PRIVATE_ZIP, $cssEntry->tier);
        assertSame(CacheEntry::STORAGE_BLOB, $cssEntry->storageMode);
        assertSame('workspace:ada-dev', $cssEntry->sourceId);
        assertSame('assets/app.css', $cssEntry->entryPath);
        assertSame('client.example.com', $cssEntry->domain);
        assertSame('text/css', $cssEntry->mimeType);
        assertSame($cssContent, $cssEntry->blobData);
        assertSame(strlen($cssContent), $cssEntry->sizeBytes);
        assertSame('"' . hash('sha256', $cssContent) . '"', $cssEntry->etag);

        // MJS & SVG web asset extension map accuracy
        $mjsEntry = $extractor->fetchWorkspaceEntry('ada-dev', 'assets/module.mjs');
        assertSame('application/javascript', $mjsEntry->mimeType);

        $svgEntry = $extractor->fetchWorkspaceEntry('ada-dev', 'assets/icon.svg');
        assertSame('image/svg+xml', $svgEntry->mimeType);

        // Empty file -> BLOB, 0 bytes
        $emptyEntry = $extractor->fetchWorkspaceEntry('ada-dev', 'notes/empty.txt');
        assertSame(CacheEntry::STORAGE_BLOB, $emptyEntry->storageMode);
        assertSame(0, $emptyEntry->sizeBytes);
        assertSame('', $emptyEntry->blobData);
        assertSame('text/plain', $emptyEntry->mimeType);

        // Extensionless PNG -> finfo fallback
        $pngEntry = $extractor->fetchWorkspaceEntry('ada-dev', 'raw/image-no-ext');
        assertSame($TINY_PNG, $pngEntry->blobData);
        if (class_exists(\finfo::class)) {
            assertSame('image/png', $pngEntry->mimeType, 'finfo fallback must detect PNG without extension');
            // Verify persisted MIME type in SQLite was also updated
            $reloadedPng = $store->get($pngEntry->cacheKey);
            assertTrue($reloadedPng instanceof CacheEntry, 'Extensionless PNG must exist in CacheStore');
            assertSame('image/png', $reloadedPng->mimeType, 'Refined finfo MIME must be persisted in SQLite');
        }

        // Large PDF (> 64KB) -> sharded disk file
        $pdfEntry = $extractor->fetchWorkspaceEntry('ada-dev', 'docs/manual.pdf');
        assertSame(CacheEntry::STORAGE_DISK, $pdfEntry->storageMode);
        assertSame(null, $pdfEntry->blobData);
        assertSame('application/pdf', $pdfEntry->mimeType);
        assertSame(strlen($largePdfContent), $pdfEntry->sizeBytes);

        $absPdfPath = $store->resolveAbsoluteDiskPath($pdfEntry);
        assertTrue(is_file($absPdfPath), 'Extracted >64KB PDF must be written to sharded disk path');
        assertSame($largePdfContent, file_get_contents($absPdfPath));
        assertSame(1, count(listFilesRecursive($config->privateDir())), 'Only the >64KB entry should consume a disk inode');
    } finally {
        $store = null;
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 2. Warm Cache Hit Never Opens ZipArchive
// ---------------------------------------------------------------------------
runTest('Warm cache hit returns CacheStore entry without opening ZipArchive', static function (): void {
    $tmpDir = makeTempDir('papihost_s3_warm');
    $store = null;

    try {
        $workspacesDir = $tmpDir . DIRECTORY_SEPARATOR . 'workspaces';
        $zipPath = $workspacesDir . DIRECTORY_SEPARATOR . 'ada-dev' . DIRECTORY_SEPARATOR . 'vfs' . DIRECTORY_SEPARATOR . 'workspace.zip';

        $smallData = '{"status":"warm-hit-ok"}';
        $largeData = str_repeat('WARM_DISK_PAYLOAD_', 4200); // > 75 KB

        createZipFixture($zipPath, [
            'data/config.json' => $smallData,
            'media/clip.bin' => $largeData,
            'data/uncached.txt' => 'never-cached',
        ]);

        $config = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
                'workspaces_dir' => $workspacesDir,
                'blob_threshold_bytes' => 65536,
            ],
        ]);
        $store = new CacheStore($config);
        $extractor = new ZipCacheExtractor($store);

        // Cold extraction warms both BLOB and disk entries
        $coldSmall = $extractor->fetchWorkspaceEntry('ada-dev', 'data/config.json');
        $coldLarge = $extractor->fetchWorkspaceEntry('ada-dev', 'media/clip.bin');

        // Overwrite workspace.zip with invalid non-ZIP bytes of the EXACT same length and mtime
        // so sourceHash stays identical while ZipArchive::open() would fail if invoked.
        clearstatcache(true, $zipPath);
        $origSize = (int) filesize($zipPath);
        $origMtime = (int) filemtime($zipPath);
        file_put_contents($zipPath, str_repeat('X', $origSize));
        touch($zipPath, $origMtime);
        clearstatcache(true, $zipPath);

        // Warm hits must succeed without opening ZipArchive
        $warmSmall = $extractor->fetchWorkspaceEntry('ada-dev', 'data/config.json');
        assertSame($coldSmall->cacheKey, $warmSmall->cacheKey);
        assertSame($smallData, $warmSmall->blobData);
        assertSame('application/json', $warmSmall->mimeType);

        $warmLarge = $extractor->fetchWorkspaceEntry('ada-dev', 'media/clip.bin');
        assertSame($coldLarge->cacheKey, $warmLarge->cacheKey);
        assertSame($largeData, file_get_contents($store->resolveAbsoluteDiskPath($warmLarge)));

        // Sanity check: an uncached entry DOES attempt ZipArchive::open() and fails on corrupted bytes
        assertThrows(CacheException::class, static function () use ($extractor): void {
            $extractor->fetchWorkspaceEntry('ada-dev', 'data/uncached.txt');
        }, 'uncached entry on corrupted ZIP must attempt ZipArchive::open and fail');
    } finally {
        $store = null;
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 3. ZIP Modification Auto-Invalidation & Stale Hash Cleanup
// ---------------------------------------------------------------------------
runTest('Updating workspace.zip computes a new sourceHash and cleans stale cache entries + disk files', static function (): void {
    $tmpDir = makeTempDir('papihost_s3_update');
    $store = null;

    try {
        $workspacesDir = $tmpDir . DIRECTORY_SEPARATOR . 'workspaces';
        $zipPath = $workspacesDir . DIRECTORY_SEPARATOR . 'ada-dev' . DIRECTORY_SEPARATOR . 'vfs' . DIRECTORY_SEPARATOR . 'workspace.zip';

        $v1Small = 'hello version 1';
        $v1Large = str_repeat('V1_LARGE_', 8000); // 72 KB -> disk
        createZipFixture($zipPath, [
            'index.txt' => $v1Small,
            'archive.bin' => $v1Large,
        ]);
        $baseTime = time() - 10;
        touch($zipPath, $baseTime);

        $config = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
                'workspaces_dir' => $workspacesDir,
                'blob_threshold_bytes' => 65536,
            ],
        ]);
        $store = new CacheStore($config);
        $extractor = new ZipCacheExtractor($store);

        $entryV1Small = $extractor->fetchWorkspaceEntry('ada-dev', 'index.txt');
        $entryV1Large = $extractor->fetchWorkspaceEntry('ada-dev', 'archive.bin');
        $v1DiskFile = $store->resolveAbsoluteDiskPath($entryV1Large);

        assertSame($v1Small, $entryV1Small->blobData);
        assertTrue(is_file($v1DiskFile), 'v1 large entry must exist on disk');
        assertSame(2, countRowsForSource($store, 'workspace:ada-dev'));

        // Update workspace.zip with v2 content and bumped mtime
        $v2Small = 'hello version 2 (updated)';
        createZipFixture($zipPath, [
            'index.txt' => $v2Small,
            'archive.bin' => $v1Large,
        ]);
        touch($zipPath, $baseTime + 5);

        $entryV2Small = $extractor->fetchWorkspaceEntry('ada-dev', 'index.txt');
        assertSame($v2Small, $entryV2Small->blobData);
        assertTrue($entryV2Small->sourceHash !== $entryV1Small->sourceHash, 'Updated ZIP must yield a new sourceHash');
        assertTrue($entryV2Small->cacheKey !== $entryV1Small->cacheKey, 'Updated ZIP must yield a new cacheKey');

        // Stale v1 rows & disk .bin file must be evicted automatically
        assertSame(null, $store->get($entryV1Small->cacheKey), 'Stale v1 BLOB row must be purged');
        assertSame(null, $store->get($entryV1Large->cacheKey), 'Stale v1 disk row must be purged');
        assertTrue(!file_exists($v1DiskFile), 'Stale v1 disk .bin file must be unlinked');
        assertSame(1, countRowsForSource($store, 'workspace:ada-dev'), 'Only v2 entry should remain');
    } finally {
        $store = null;
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 4. Zip Slip, Invalid Member ID, Missing Entries, and ZIP Path Confinement
// ---------------------------------------------------------------------------
runTest('ZipCacheExtractor rejects Zip Slip, bad member IDs, symlinked ZIPs, and out-of-root ZIP paths', static function (): void {
    $tmpDir = makeTempDir('papihost_s3_security');
    $store = null;

    try {
        $workspacesDir = $tmpDir . DIRECTORY_SEPARATOR . 'workspaces';
        $outsideDir = $tmpDir . DIRECTORY_SEPARATOR . 'outside';
        $validZip = $workspacesDir . DIRECTORY_SEPARATOR . 'ada-dev' . DIRECTORY_SEPARATOR . 'vfs' . DIRECTORY_SEPARATOR . 'workspace.zip';
        $outsideZip = $outsideDir . DIRECTORY_SEPARATOR . 'secret.zip';

        createZipFixture($validZip, ['safe.txt' => 'ok']);
        createZipFixture($outsideZip, ['secret.txt' => 'classified']);

        $config = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
                'workspaces_dir' => $workspacesDir,
            ],
        ]);
        $store = new CacheStore($config);
        $extractor = new ZipCacheExtractor($store);

        // Zip Slip & malformed entry paths
        $maliciousEntries = [
            '../secret.txt',
            'a/../../etc/passwd',
            '/etc/passwd',
            'dir\\file.txt',
            'C:secret.txt',
            "safe.txt\0.png",
            'folder/',
            '',
        ];
        foreach ($maliciousEntries as $badEntry) {
            assertThrows(CacheSecurityException::class, static function () use ($extractor, $badEntry): void {
                $extractor->fetchWorkspaceEntry('ada-dev', $badEntry);
            }, 'malicious entry: ' . $badEntry);
        }

        // Invalid member IDs
        foreach (['../outside', 'a', 'bad/id', 'ada..dev', ''] as $badMember) {
            assertThrows(CacheSecurityException::class, static function () use ($extractor, $badMember): void {
                $extractor->fetchWorkspaceEntry($badMember, 'safe.txt');
            }, 'invalid member ID: ' . $badMember);
        }

        // Direct fetchZipEntry() outside workspacesDir
        assertThrows(CacheSecurityException::class, static function () use ($extractor, $outsideZip): void {
            $extractor->fetchZipEntry($outsideZip, 'workspace:evil', 'secret.txt');
        }, 'outside ZIP path');

        // Traversal via fetchZipEntry()
        assertThrows(CacheSecurityException::class, static function () use ($extractor, $workspacesDir): void {
            $extractor->fetchZipEntry(
                $workspacesDir . DIRECTORY_SEPARATOR . '..' . DIRECTORY_SEPARATOR . 'outside' . DIRECTORY_SEPARATOR . 'secret.zip',
                'workspace:evil',
                'secret.txt'
            );
        }, 'relative traversal ZIP path');

        // Symlinked ZIP archive inside workspacesDir pointing to outside ZIP
        $symlinkZip = $workspacesDir . DIRECTORY_SEPARATOR . 'link-member' . DIRECTORY_SEPARATOR . 'vfs' . DIRECTORY_SEPARATOR . 'workspace.zip';
        mkdir(dirname($symlinkZip), 0750, true);
        if (@symlink($outsideZip, $symlinkZip)) {
            assertThrows(CacheSecurityException::class, static function () use ($extractor): void {
                $extractor->fetchWorkspaceEntry('link-member', 'secret.txt');
            }, 'symlinked workspace.zip');
        }

        // Missing entry inside valid ZIP -> CacheNotFoundException
        assertThrows(CacheNotFoundException::class, static function () use ($extractor): void {
            $extractor->fetchWorkspaceEntry('ada-dev', 'does-not-exist.txt');
        }, 'missing ZIP entry');

        // Missing workspace.zip inside confined workspacesDir -> CacheNotFoundException
        assertThrows(CacheNotFoundException::class, static function () use ($extractor): void {
            $extractor->fetchWorkspaceEntry('missing-member', 'safe.txt');
        }, 'missing workspace.zip');
    } finally {
        $store = null;
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 5. POSIX Symlink & Non-Regular ZIP Entry Rejection
// ---------------------------------------------------------------------------
runTest('ZipCacheExtractor rejects POSIX symlinks and non-regular entries inside ZIP archives', static function (): void {
    $tmpDir = makeTempDir('papihost_s3_symlink');
    $store = null;

    try {
        $workspacesDir = $tmpDir . DIRECTORY_SEPARATOR . 'workspaces';
        $zipPath = $workspacesDir . DIRECTORY_SEPARATOR . 'ada-dev' . DIRECTORY_SEPARATOR . 'vfs' . DIRECTORY_SEPARATOR . 'workspace.zip';

        createZipFixture(
            $zipPath,
            [
                'normal.txt' => 'regular unix file',
                'evil-link' => '/etc/passwd',
                'evil-fifo' => 'fifo-payload',
            ],
            [
                'normal.txt' => 0100644,
                'evil-link' => 0120777, // POSIX symlink
                'evil-fifo' => 0010644, // POSIX FIFO
            ]
        );

        $config = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
                'workspaces_dir' => $workspacesDir,
            ],
        ]);
        $store = new CacheStore($config);
        $extractor = new ZipCacheExtractor($store);

        // Regular UNIX file (0100644) must extract cleanly
        $regular = $extractor->fetchWorkspaceEntry('ada-dev', 'normal.txt');
        assertSame('regular unix file', $regular->blobData);

        // Symlink entry (0120777) must throw CacheSecurityException
        assertThrows(CacheSecurityException::class, static function () use ($extractor): void {
            $extractor->fetchWorkspaceEntry('ada-dev', 'evil-link');
        }, 'POSIX symlink ZIP entry');

        // Non-regular FIFO entry (0010644) must throw CacheSecurityException
        assertThrows(CacheSecurityException::class, static function () use ($extractor): void {
            $extractor->fetchWorkspaceEntry('ada-dev', 'evil-fifo');
        }, 'POSIX FIFO ZIP entry');

        // Only normal.txt should be cached
        assertSame(1, countRowsForSource($store, 'workspace:ada-dev'));
        assertSame([], listFilesRecursive($config->privateDir()));
    } finally {
        $store = null;
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 6. Zip Bomb / maxSingleEntryBytes Guard & Cleanup
// ---------------------------------------------------------------------------
runTest('ZipCacheExtractor aborts entries exceeding maxSingleEntryBytes and leaves 0 temp files or DB rows', static function (): void {
    $tmpDir = makeTempDir('papihost_s3_zipbomb');
    $store = null;

    try {
        $workspacesDir = $tmpDir . DIRECTORY_SEPARATOR . 'workspaces';
        $zipPath = $workspacesDir . DIRECTORY_SEPARATOR . 'ada-dev' . DIRECTORY_SEPARATOR . 'vfs' . DIRECTORY_SEPARATOR . 'workspace.zip';

        // Highly compressible 256 KB payload (compresses to < 1 KB on disk)
        $bombPayload = str_repeat('A', 256 * 1024);
        $okPayload = str_repeat('B', 80 * 1024); // 80 KB (under 100 KB cap, > 64 KB disk spillover)

        createZipFixture($zipPath, [
            'bomb.txt' => $bombPayload,
            'ok-80k.bin' => $okPayload,
        ]);

        $config = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
                'workspaces_dir' => $workspacesDir,
                'blob_threshold_bytes' => 65536,
                'max_single_entry_bytes' => 100 * 1024, // 100 KB ceiling
            ],
        ]);
        $store = new CacheStore($config);
        $extractor = new ZipCacheExtractor($store);

        assertThrows(CacheSecurityException::class, static function () use ($extractor): void {
            $extractor->fetchWorkspaceEntry('ada-dev', 'bomb.txt');
        }, '256KB entry exceeding 100KB maxSingleEntryBytes');

        assertSame(0, countRowsForSource($store, 'workspace:ada-dev'), 'Rejected Zip Bomb must write 0 DB rows');
        assertSame([], listFilesRecursive($config->privateDir()), 'Rejected Zip Bomb must leave 0 temp or .bin files');

        // Entry within ceiling still extracts cleanly to disk
        $okEntry = $extractor->fetchWorkspaceEntry('ada-dev', 'ok-80k.bin');
        assertSame(CacheEntry::STORAGE_DISK, $okEntry->storageMode);
        assertSame(strlen($okPayload), $okEntry->sizeBytes);
        assertSame(1, count(listFilesRecursive($config->privateDir())));
    } finally {
        $store = null;
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 7. WorkspaceManager Optional CacheStore Invalidation Hooks + Back-Compat
// ---------------------------------------------------------------------------
runTest('WorkspaceManager invalidates workspace:<member_id> on writeVfsFile, deleteVfsPath, importVfsZip, and purgeWorkspace', static function (): void {
    $tmpDir = makeTempDir('papihost_s3_wm');
    $store = null;

    try {
        $workspacesDir = $tmpDir . DIRECTORY_SEPARATOR . 'workspaces';
        $wmConfig = [
            'data_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'data',
            'backup_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'backups',
            'site_root' => $tmpDir . DIRECTORY_SEPARATOR . 'site',
            'workspaces_dir' => $workspacesDir,
            'read_only' => false,
        ];
        $security = new Security($wmConfig);

        // 7a. Backward-compatible 2-arg constructor (no CacheStore)
        $legacyManager = new WorkspaceManager($security, $wmConfig);
        $legacyManager->provisionWorkspace('bob-dev');
        $legacyManager->writeVfsFile('bob-dev', 'keep.txt', 'bob-data', false, 10 * 1024 * 1024);

        // 7b. Cache-aware 3-arg constructor
        $cacheConfig = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
                'workspaces_dir' => $workspacesDir,
                'blob_threshold_bytes' => 65536,
            ],
        ]);
        $store = new CacheStore($cacheConfig);
        $extractor = new ZipCacheExtractor($store);
        $manager = new WorkspaceManager($security, $wmConfig, $store);

        $quota = 20 * 1024 * 1024;
        $manager->provisionWorkspace('ada-dev');
        $manager->writeVfsFile('ada-dev', 'site/app.css', 'body{color:red}', false, $quota);
        $manager->writeVfsFile('ada-dev', 'site/big.bin', str_repeat('Z', 70000), false, $quota);

        // Warm caches for both ada-dev and bob-dev
        $warmAda = static function () use ($extractor, $store): string {
            $e1 = $extractor->fetchWorkspaceEntry('ada-dev', 'site/app.css');
            $e2 = $extractor->fetchWorkspaceEntry('ada-dev', 'site/big.bin');
            assertSame(2, countRowsForSource($store, 'workspace:ada-dev'));
            return $store->resolveAbsoluteDiskPath($e2);
        };

        $bobEntry = $extractor->fetchWorkspaceEntry('bob-dev', 'keep.txt');
        assertSame(1, countRowsForSource($store, 'workspace:bob-dev'));

        // Hook 1: writeVfsFile()
        $diskPath1 = $warmAda();
        assertTrue(is_file($diskPath1), 'ada-dev disk file must exist before writeVfsFile');
        $manager->writeVfsFile('ada-dev', 'site/app.css', 'body{color:blue}', false, $quota);
        assertSame(0, countRowsForSource($store, 'workspace:ada-dev'), 'writeVfsFile must invalidate workspace:ada-dev');
        assertTrue(!file_exists($diskPath1), 'writeVfsFile must unlink stale disk file');
        assertTrue($store->get($bobEntry->cacheKey) instanceof CacheEntry, 'Other member cache must remain intact');

        // Hook 2: deleteVfsPath()
        $diskPath2 = $warmAda();
        assertTrue(is_file($diskPath2), 'ada-dev disk file must exist before deleteVfsPath');
        $manager->deleteVfsPath('ada-dev', 'site/app.css', false, $quota);
        assertSame(0, countRowsForSource($store, 'workspace:ada-dev'), 'deleteVfsPath must invalidate workspace:ada-dev');
        assertTrue(!file_exists($diskPath2), 'deleteVfsPath must unlink stale disk file');

        // Hook 3: importVfsZip()
        $manager->writeVfsFile('ada-dev', 'site/app.css', 'body{color:green}', false, $quota);
        $diskPath3 = $warmAda();
        assertTrue(is_file($diskPath3), 'ada-dev disk file must exist before importVfsZip');

        $importZipPath = $tmpDir . DIRECTORY_SEPARATOR . 'incoming.zip';
        createZipFixture($importZipPath, [
            'site/app.css' => 'body{color:purple}',
            'site/big.bin' => str_repeat('Q', 71000),
        ]);
        $rawImport = (string) file_get_contents($importZipPath);
        $manager->importVfsZip('ada-dev', base64_encode($rawImport), 'replace', $quota);
        assertSame(0, countRowsForSource($store, 'workspace:ada-dev'), 'importVfsZip must invalidate workspace:ada-dev');
        assertTrue(!file_exists($diskPath3), 'importVfsZip must unlink stale disk file');

        // Hook 4: purgeWorkspace()
        $diskPath4 = $warmAda();
        assertTrue(is_file($diskPath4), 'ada-dev disk file must exist before purgeWorkspace');
        $purged = $manager->purgeWorkspace('ada-dev');
        assertSame(true, $purged, 'purgeWorkspace must return true');
        assertSame(0, countRowsForSource($store, 'workspace:ada-dev'), 'purgeWorkspace must invalidate workspace:ada-dev');
        assertTrue(!file_exists($diskPath4), 'purgeWorkspace must unlink stale disk file');
        assertTrue($store->get($bobEntry->cacheKey) instanceof CacheEntry, 'bob-dev cache must remain intact after ada-dev purge');
    } finally {
        $store = null;
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
fwrite(STDOUT, sprintf("\nSprint 3 Verification Complete: %d passed, %d failed.\n", $passed, $failed));
exit($failed === 0 ? 0 : 1);
