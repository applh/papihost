<?php
declare(strict_types=1);

namespace PapiHost\Cache;

/**
 * Dual-quota (bytes + disk inodes) LRU garbage collector for the PapiHost hybrid cache store.
 *
 * Designed for IONOS shared hosting:
 * - Acquires a non-blocking exclusive GC lock (`storage/cache/locks/cache_gc.lock`) so
 *   overlapping cron or probabilistic runs skip cleanly instead of contending on SQLite.
 * - Deletes expired rows (`expires_at IS NOT NULL AND expires_at <= :now`) and unlinks
 *   any backing sharded `.bin` files.
 * - Enforces BOTH `maxDiskBytes` (total cached bytes) and `maxDiskFiles` (hard inode cap
 *   in `storage/cache/private/`) by evicting oldest `last_accessed_at ASC` rows in batches.
 * - Sweeps orphaned `.bin` files (and stale crashed `.tmp` files) inside `storage/cache/private/`
 *   and prunes empty shard directories without ever following symbolic links.
 * - Sweeps stale unlocked `.lock` files older than `$staleLockMaxAgeSec` (default 3600s)
 *   in `storage/cache/locks/` while skipping actively flocked locks and `cache_gc.lock`.
 */
final class CacheGarbageCollector
{
    public const GC_LOCK_NAME = 'cache_gc.lock';
    public const DEFAULT_STALE_LOCK_AGE_SEC = 3600;

    private const BATCH_LIMIT = 200;
    private const SHARDED_DISK_PATH_REGEX = '/^[a-f0-9]{2}\/[a-f0-9]{2,128}\.bin$/D';

    private readonly CacheStore $store;
    private readonly CacheConfig $config;
    private readonly int $staleLockMaxAgeSec;

    /** @var (\Closure(): int)|null */
    private readonly ?\Closure $clock;

    /** @var (\Closure(int, int): int)|null */
    private readonly ?\Closure $randomizer;

    /**
     * @param (callable(): int)|null $clock Optional Unix timestamp provider for deterministic tests.
     * @param int $staleLockMaxAgeSec Minimum age in seconds before an unlocked `.lock` file is eligible for removal.
     * @param (callable(int, int): int)|null $randomizer Optional RNG `(int $min, int $max): int` for deterministic tests.
     * @throws CacheException If `$staleLockMaxAgeSec` is negative.
     */
    public function __construct(
        CacheStore $store,
        ?CacheConfig $config = null,
        ?callable $clock = null,
        int $staleLockMaxAgeSec = self::DEFAULT_STALE_LOCK_AGE_SEC,
        ?callable $randomizer = null
    ) {
        if ($staleLockMaxAgeSec < 0) {
            throw new CacheException('CacheGarbageCollector staleLockMaxAgeSec must be >= 0.');
        }

        $this->store = $store;
        $this->config = $config ?? $store->config();
        $this->clock = $clock !== null ? \Closure::fromCallable($clock) : null;
        $this->staleLockMaxAgeSec = $staleLockMaxAgeSec;
        $this->randomizer = $randomizer !== null ? \Closure::fromCallable($randomizer) : null;
    }

    public function store(): CacheStore
    {
        return $this->store;
    }

    public function config(): CacheConfig
    {
        return $this->config;
    }

    public function gcLockPath(): string
    {
        return $this->config->locksDir() . DIRECTORY_SEPARATOR . self::GC_LOCK_NAME;
    }

    /**
     * Executes a full garbage-collection pass:
     * 1. Deletes expired cache entries (BLOB + disk).
     * 2. Evicts oldest `last_accessed_at` rows until `total_bytes <= maxDiskBytes`
     *    AND `disk_file_count <= maxDiskFiles`.
     * 3. Removes orphaned `.bin` files (and stale abandoned `.tmp` files) in `storage/cache/private/`.
     * 4. Removes stale unlocked `.lock` files (`> staleLockMaxAgeSec`) in `storage/cache/locks/`.
     *
     * @param bool $acquireLock Set false only when caller already holds an exclusive lock on `gcLockPath()`.
     * @return array<string, int|bool|string|null> JSON-friendly GC statistics.
     */
    public function run(bool $acquireLock = true): array
    {
        $startedAt = microtime(true);
        $now = $this->now();

        /** @var resource|null $lockHandle */
        $lockHandle = null;
        if ($acquireLock) {
            $lockHandle = $this->tryAcquireGcLock();
            if ($lockHandle === null) {
                $totals = $this->queryTotals();
                return [
                    'skipped' => true,
                    'reason' => 'gc_locked',
                    'ran_at' => $now,
                    'duration_ms' => (int) round((microtime(true) - $startedAt) * 1000),
                    'expired_deleted' => 0,
                    'lru_deleted' => 0,
                    'orphans_deleted' => 0,
                    'locks_deleted' => 0,
                    'freed_bytes' => 0,
                    'remaining_entries' => $totals['entries'],
                    'remaining_blob_entries' => $totals['blob_entries'],
                    'remaining_disk_files' => $totals['disk_files'],
                    'remaining_bytes' => $totals['total_bytes'],
                    'max_disk_bytes' => $this->config->maxDiskBytes,
                    'max_disk_files' => $this->config->maxDiskFiles,
                ];
            }
        }

        try {
            $freedBytes = 0;

            // Phase 1: Expired entries (expires_at IS NOT NULL AND expires_at <= :now)
            [$expiredDeleted, $expiredFreedBytes] = $this->purgeExpiredEntries($now);
            $freedBytes += $expiredFreedBytes;

            // Phase 2: Dual-quota LRU eviction (total_bytes <= maxDiskBytes AND disk_files <= maxDiskFiles)
            [$lruDeleted, $lruFreedBytes] = $this->evictLruOverQuota();
            $freedBytes += $lruFreedBytes;

            // Phase 3: Orphaned .bin (and abandoned stale .tmp) sweep in storage/cache/private/
            [$orphansDeleted, $orphanFreedBytes] = $this->sweepOrphanPrivateFiles($now);
            $freedBytes += $orphanFreedBytes;

            // Phase 4: Stale .lock file sweep (> staleLockMaxAgeSec) in storage/cache/locks/
            $locksDeleted = $this->sweepStaleLocks($now);

            $totals = $this->queryTotals();

            return [
                'skipped' => false,
                'reason' => null,
                'ran_at' => $now,
                'duration_ms' => (int) round((microtime(true) - $startedAt) * 1000),
                'expired_deleted' => $expiredDeleted,
                'lru_deleted' => $lruDeleted,
                'orphans_deleted' => $orphansDeleted,
                'locks_deleted' => $locksDeleted,
                'freed_bytes' => $freedBytes,
                'remaining_entries' => $totals['entries'],
                'remaining_blob_entries' => $totals['blob_entries'],
                'remaining_disk_files' => $totals['disk_files'],
                'remaining_bytes' => $totals['total_bytes'],
                'max_disk_bytes' => $this->config->maxDiskBytes,
                'max_disk_files' => $this->config->maxDiskFiles,
            ];
        } finally {
            if (is_resource($lockHandle)) {
                @flock($lockHandle, LOCK_UN);
                @fclose($lockHandle);
            }
        }
    }

    /**
     * Probabilistic GC trigger governed by `CacheConfig::$probabilisticGcPercent` (`0..100`).
     *
     * Returns the stats array from `run()` when triggered, or `null` when skipped by
     * probability or disabled configuration.
     *
     * @return array<string, int|bool|string|null>|null
     */
    public function maybeRun(): ?array
    {
        $percent = $this->config->probabilisticGcPercent;
        if (!$this->config->enabled || $percent <= 0) {
            return null;
        }

        if ($percent >= 100) {
            return $this->run(true);
        }

        $roll = $this->randomInt(1, 100);
        if ($roll <= $percent) {
            return $this->run(true);
        }

        return null;
    }

    /**
     * Deletes all rows whose `expires_at <= $now` in bounded batches and unlinks
     * their backing `.bin` files.
     *
     * @return array{0: int, 1: int} `[deletedCount, freedBytes]`
     */
    private function purgeExpiredEntries(int $now): array
    {
        $pdo = $this->store->pdo();
        $deletedCount = 0;
        $freedBytes = 0;

        while (true) {
            $stmt = $pdo->prepare(
                'SELECT cache_key, storage_mode, disk_path, size_bytes '
                . 'FROM cache_entries '
                . 'WHERE expires_at IS NOT NULL AND expires_at <= :now '
                . 'ORDER BY expires_at ASC, cache_key ASC '
                . 'LIMIT :limit'
            );
            $stmt->bindValue(':now', $now, \PDO::PARAM_INT);
            $stmt->bindValue(':limit', self::BATCH_LIMIT, \PDO::PARAM_INT);
            $stmt->execute();

            /** @var array<int, array<string, mixed>> $rows */
            $rows = $stmt->fetchAll(\PDO::FETCH_ASSOC);
            if ($rows === []) {
                break;
            }

            [$batchDeleted, $batchFreed] = $this->deleteRowsBatch($rows);
            $deletedCount += $batchDeleted;
            $freedBytes += $batchFreed;

            if (count($rows) < self::BATCH_LIMIT) {
                break;
            }
        }

        return [$deletedCount, $freedBytes];
    }

    /**
     * Enforces both `maxDiskBytes` (total cached bytes) and `maxDiskFiles` (disk inode count)
     * by evicting oldest `last_accessed_at ASC` rows.
     *
     * @return array{0: int, 1: int} `[evictedCount, freedBytes]`
     */
    private function evictLruOverQuota(): array
    {
        $pdo = $this->store->pdo();
        $evictedCount = 0;
        $freedBytes = 0;

        $maxBytes = $this->config->maxDiskBytes;
        $maxFiles = $this->config->maxDiskFiles;

        // 1. Enforce total byte budget across all cache entries (oldest last_accessed_at first)
        while (true) {
            $totals = $this->queryTotals();
            $excessBytes = $totals['total_bytes'] - $maxBytes;
            if ($excessBytes <= 0) {
                break;
            }

            $stmt = $pdo->prepare(
                'SELECT cache_key, storage_mode, disk_path, size_bytes '
                . 'FROM cache_entries '
                . 'ORDER BY last_accessed_at ASC, created_at ASC, cache_key ASC '
                . 'LIMIT :limit'
            );
            $stmt->bindValue(':limit', self::BATCH_LIMIT, \PDO::PARAM_INT);
            $stmt->execute();

            /** @var array<int, array<string, mixed>> $candidates */
            $candidates = $stmt->fetchAll(\PDO::FETCH_ASSOC);
            if ($candidates === []) {
                break;
            }

            $toDelete = [];
            $plannedFreed = 0;
            foreach ($candidates as $row) {
                $toDelete[] = $row;
                $plannedFreed += max(0, (int) ($row['size_bytes'] ?? 0));
                if ($plannedFreed >= $excessBytes) {
                    break;
                }
            }

            [$batchDeleted, $batchFreed] = $this->deleteRowsBatch($toDelete);
            $evictedCount += $batchDeleted;
            $freedBytes += $batchFreed;

            if ($batchDeleted === 0) {
                break;
            }
        }

        // 2. Enforce disk inode cap strictly against disk-backed entries (preserving 0-inode BLOBs)
        while (true) {
            $totals = $this->queryTotals();
            $excessFiles = $totals['disk_files'] - $maxFiles;
            if ($excessFiles <= 0) {
                break;
            }

            $limit = min(self::BATCH_LIMIT, $excessFiles);
            $stmt = $pdo->prepare(
                "SELECT cache_key, storage_mode, disk_path, size_bytes "
                . "FROM cache_entries "
                . "WHERE storage_mode = 'disk' "
                . "ORDER BY last_accessed_at ASC, created_at ASC, cache_key ASC "
                . "LIMIT :limit"
            );
            $stmt->bindValue(':limit', $limit, \PDO::PARAM_INT);
            $stmt->execute();

            /** @var array<int, array<string, mixed>> $candidates */
            $candidates = $stmt->fetchAll(\PDO::FETCH_ASSOC);
            if ($candidates === []) {
                break;
            }

            [$batchDeleted, $batchFreed] = $this->deleteRowsBatch($candidates);
            $evictedCount += $batchDeleted;
            $freedBytes += $batchFreed;

            if ($batchDeleted === 0) {
                break;
            }
        }

        return [$evictedCount, $freedBytes];
    }

    /**
     * Deletes a batch of `cache_entries` rows inside an IONOS-safe `BEGIN IMMEDIATE`
     * transaction, then unlinks their backing disk `.bin` files after commit.
     *
     * @param array<int, array<string, mixed>> $rows
     * @return array{0: int, 1: int} `[deletedCount, freedBytes]`
     */
    private function deleteRowsBatch(array $rows): array
    {
        if ($rows === []) {
            return [0, 0];
        }

        $pdo = $this->store->pdo();
        $deletedCount = 0;
        $freedBytes = 0;
        $diskPathsToUnlink = [];

        $pdo->exec('BEGIN IMMEDIATE');
        try {
            $delStmt = $pdo->prepare('DELETE FROM cache_entries WHERE cache_key = :cache_key');
            foreach ($rows as $row) {
                $key = (string) ($row['cache_key'] ?? '');
                if ($key === '') {
                    continue;
                }

                $delStmt->bindValue(':cache_key', $key, \PDO::PARAM_STR);
                $delStmt->execute();
                if ($delStmt->rowCount() > 0) {
                    $deletedCount++;
                    $freedBytes += max(0, (int) ($row['size_bytes'] ?? 0));
                    if (($row['storage_mode'] ?? '') === CacheEntry::STORAGE_DISK && !empty($row['disk_path'])) {
                        $diskPathsToUnlink[] = (string) $row['disk_path'];
                    }
                }
            }
            $pdo->exec('COMMIT');
        } catch (\Throwable $e) {
            try {
                $pdo->exec('ROLLBACK');
            } catch (\Throwable) {
                // Ignore rollback errors if transaction already aborted
            }
            throw new CacheException('Failed to delete cache entries during garbage collection.', 0, $e);
        }

        foreach ($diskPathsToUnlink as $relPath) {
            $this->safeUnlinkRelativeDiskPath($relPath);
        }

        return [$deletedCount, $freedBytes];
    }

    /**
     * Sweeps orphaned `.bin` files (not referenced in SQLite `cache_entries`) and
     * stale abandoned `.tmp` files inside `storage/cache/private/`, pruning empty
     * shard directories without ever following symbolic links.
     *
     * @return array{0: int, 1: int} `[orphansDeleted, freedBytes]`
     */
    private function sweepOrphanPrivateFiles(int $now): array
    {
        $privateDir = $this->config->privateDir();
        clearstatcache(true, $privateDir);
        if (!is_dir($privateDir) || is_link($privateDir)) {
            return [0, 0];
        }

        $realPrivate = realpath($privateDir);
        if ($realPrivate === false) {
            return [0, 0];
        }
        $realPrivate = rtrim($realPrivate, DIRECTORY_SEPARATOR);
        $privatePrefix = $realPrivate . DIRECTORY_SEPARATOR;

        $activeDiskPaths = $this->fetchActiveDiskPaths();
        $orphansDeleted = 0;
        $freedBytes = 0;

        $topEntries = @scandir($realPrivate);
        if (!is_array($topEntries)) {
            return [0, 0];
        }

        foreach ($topEntries as $entry) {
            if ($entry === '.' || $entry === '..') {
                continue;
            }

            $entryPath = $realPrivate . DIRECTORY_SEPARATOR . $entry;
            if (is_link($entryPath)) {
                continue;
            }

            if (is_file($entryPath)) {
                if (str_ends_with($entry, '.bin')) {
                    $size = max(0, (int) (@filesize($entryPath) ?: 0));
                    if (@unlink($entryPath)) {
                        $orphansDeleted++;
                        $freedBytes += $size;
                    }
                } elseif (str_ends_with($entry, '.tmp')) {
                    $mtime = @filemtime($entryPath);
                    if ($mtime !== false && ($now - $mtime) > $this->staleLockMaxAgeSec) {
                        $size = max(0, (int) (@filesize($entryPath) ?: 0));
                        if (@unlink($entryPath)) {
                            $orphansDeleted++;
                            $freedBytes += $size;
                        }
                    }
                }
                continue;
            }

            if (!is_dir($entryPath)) {
                continue;
            }

            $realShard = realpath($entryPath);
            if ($realShard === false || !str_starts_with($realShard, $privatePrefix)) {
                continue;
            }

            $shardFiles = @scandir($realShard);
            if (!is_array($shardFiles)) {
                continue;
            }

            foreach ($shardFiles as $filename) {
                if ($filename === '.' || $filename === '..') {
                    continue;
                }

                $fullPath = $realShard . DIRECTORY_SEPARATOR . $filename;
                if (is_link($fullPath) || !is_file($fullPath)) {
                    continue;
                }

                $realFile = realpath($fullPath);
                if ($realFile === false || !str_starts_with($realFile, $privatePrefix)) {
                    continue;
                }

                if (str_ends_with($filename, '.bin')) {
                    $relativeKey = $entry . '/' . $filename;
                    if (!isset($activeDiskPaths[$relativeKey])) {
                        $size = max(0, (int) (@filesize($realFile) ?: 0));
                        if (@unlink($realFile)) {
                            $orphansDeleted++;
                            $freedBytes += $size;
                        }
                    }
                } elseif (str_ends_with($filename, '.tmp')) {
                    $mtime = @filemtime($realFile);
                    if ($mtime !== false && ($now - $mtime) > $this->staleLockMaxAgeSec) {
                        $size = max(0, (int) (@filesize($realFile) ?: 0));
                        if (@unlink($realFile)) {
                            $orphansDeleted++;
                            $freedBytes += $size;
                        }
                    }
                }
            }

            // Prune shard directory if empty (never touches private/ root)
            $remainingInShard = @scandir($realShard);
            if (is_array($remainingInShard) && count($remainingInShard) <= 2) {
                @rmdir($realShard);
            }
        }

        return [$orphansDeleted, $freedBytes];
    }

    /**
     * Removes stale `.lock` files older than `$staleLockMaxAgeSec` in `storage/cache/locks/`,
     * skipping `cache_gc.lock`, symlinks, and any lockfile currently held by another worker.
     */
    private function sweepStaleLocks(int $now): int
    {
        $locksDir = $this->config->locksDir();
        clearstatcache(true, $locksDir);
        if (!is_dir($locksDir) || is_link($locksDir)) {
            return 0;
        }

        $realLocks = realpath($locksDir);
        if ($realLocks === false) {
            return 0;
        }
        $realLocks = rtrim($realLocks, DIRECTORY_SEPARATOR);
        $locksPrefix = $realLocks . DIRECTORY_SEPARATOR;

        $entries = @scandir($realLocks);
        if (!is_array($entries)) {
            return 0;
        }

        $deleted = 0;

        foreach ($entries as $filename) {
            if (
                $filename === '.'
                || $filename === '..'
                || $filename === self::GC_LOCK_NAME
                || !str_ends_with($filename, '.lock')
            ) {
                continue;
            }

            $lockPath = $realLocks . DIRECTORY_SEPARATOR . $filename;
            clearstatcache(true, $lockPath);
            if (is_link($lockPath) || !is_file($lockPath)) {
                continue;
            }

            $realLockPath = realpath($lockPath);
            if ($realLockPath === false || !str_starts_with($realLockPath, $locksPrefix)) {
                continue;
            }

            $mtime = @filemtime($realLockPath);
            if ($mtime === false || ($now - $mtime) <= $this->staleLockMaxAgeSec) {
                continue;
            }

            // Probe non-blocking exclusive lock so we never unlink a lock held by an active worker
            $fp = @fopen($realLockPath, 'r+');
            if ($fp === false) {
                continue;
            }

            try {
                if (!@flock($fp, LOCK_EX | LOCK_NB)) {
                    continue;
                }

                // Re-check mtime after acquiring lock in case another worker just refreshed it
                clearstatcache(true, $realLockPath);
                $freshMtime = @filemtime($realLockPath);
                if ($freshMtime !== false && ($now - $freshMtime) > $this->staleLockMaxAgeSec) {
                    if (@unlink($realLockPath)) {
                        $deleted++;
                    }
                }
            } finally {
                @flock($fp, LOCK_UN);
                @fclose($fp);
            }
        }

        return $deleted;
    }

    /**
     * @return array{entries: int, blob_entries: int, disk_files: int, total_bytes: int}
     */
    private function queryTotals(): array
    {
        $row = $this->store->pdo()->query(
            "SELECT "
            . "COUNT(*) AS entries, "
            . "COALESCE(SUM(CASE WHEN storage_mode = 'blob' THEN 1 ELSE 0 END), 0) AS blob_entries, "
            . "COALESCE(SUM(CASE WHEN storage_mode = 'disk' THEN 1 ELSE 0 END), 0) AS disk_files, "
            . "COALESCE(SUM(size_bytes), 0) AS total_bytes "
            . "FROM cache_entries"
        )->fetch(\PDO::FETCH_ASSOC);

        if (!is_array($row)) {
            return [
                'entries' => 0,
                'blob_entries' => 0,
                'disk_files' => 0,
                'total_bytes' => 0,
            ];
        }

        return [
            'entries' => (int) ($row['entries'] ?? 0),
            'blob_entries' => (int) ($row['blob_entries'] ?? 0),
            'disk_files' => (int) ($row['disk_files'] ?? 0),
            'total_bytes' => (int) ($row['total_bytes'] ?? 0),
        ];
    }

    /**
     * @return array<string, true>
     */
    private function fetchActiveDiskPaths(): array
    {
        $stmt = $this->store->pdo()->query(
            "SELECT disk_path FROM cache_entries WHERE storage_mode = 'disk' AND disk_path IS NOT NULL"
        );
        if ($stmt === false) {
            return [];
        }

        $active = [];
        while (($path = $stmt->fetchColumn()) !== false) {
            if (is_string($path) && $path !== '') {
                $active[$path] = true;
            }
        }

        return $active;
    }

    private function safeUnlinkRelativeDiskPath(string $relativePath): void
    {
        if (preg_match(self::SHARDED_DISK_PATH_REGEX, $relativePath) !== 1) {
            return;
        }

        $realPrivate = realpath($this->config->privateDir());
        if ($realPrivate === false) {
            return;
        }
        $realPrivate = rtrim($realPrivate, DIRECTORY_SEPARATOR);
        $candidate = $realPrivate . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $relativePath);

        clearstatcache(true, $candidate);
        if (is_link($candidate) || !is_file($candidate)) {
            return;
        }

        $realTarget = realpath($candidate);
        if ($realTarget === false || !str_starts_with($realTarget, $realPrivate . DIRECTORY_SEPARATOR)) {
            return;
        }

        @unlink($realTarget);
    }

    /**
     * Acquires a non-blocking exclusive lock on `storage/cache/locks/cache_gc.lock`.
     *
     * @return resource|null Lock handle if acquired, or `null` if another GC run is already active.
     */
    private function tryAcquireGcLock()
    {
        $locksDir = $this->config->locksDir();
        if (!is_dir($locksDir)) {
            @mkdir($locksDir, 0750, true);
        }

        $lockPath = $this->gcLockPath();
        $handle = @fopen($lockPath, 'c+');
        if ($handle === false) {
            return null;
        }

        @chmod($lockPath, 0640);

        if (!@flock($handle, LOCK_EX | LOCK_NB)) {
            @fclose($handle);
            return null;
        }

        @touch($lockPath);
        return $handle;
    }

    private function randomInt(int $min, int $max): int
    {
        if ($this->randomizer !== null) {
            return (int) ($this->randomizer)($min, $max);
        }

        try {
            return random_int($min, $max);
        } catch (\Throwable) {
            return mt_rand($min, $max);
        }
    }

    private function now(): int
    {
        if ($this->clock !== null) {
            return (int) ($this->clock)();
        }

        return time();
    }
}
