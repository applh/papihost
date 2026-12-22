<?php
declare(strict_types=1);

namespace PapiHost\Cache;

/**
 * SQLite hybrid cache store (BLOB + sharded disk) with per-key flock() locking.
 *
 * Designed for IONOS shared hosting:
 * - Stores entries <= blobThresholdBytes (default 64 KB) as SQLite BLOBs (0 extra inodes).
 * - Streams entries > blobThresholdBytes in 64 KB chunks to a temp file in the target shard
 *   directory and commits atomically via rename().
 * - Uses PRAGMA journal_mode = DELETE by default (NFS-safe), synchronous = NORMAL,
 *   busy_timeout = 5000, and temp_store = MEMORY.
 * - Throttles LRU last_accessed_at writes to eliminate hot-read SQLite write contention.
 */
final class CacheStore
{
    private const STREAM_CHUNK_BYTES = 65536;
    private const SHARDED_DISK_PATH_REGEX = '/^[a-f0-9]{2}\/[a-f0-9]{2,128}\.bin$/D';
    private const SHA256_HEX_REGEX = '/^[a-f0-9]{64}$/D';
    private const CONTROL_CHAR_REGEX = '/[\x00-\x1F\x7F]/';

    private readonly CacheConfig $config;
    private readonly \PDO $pdo;

    /** @var (\Closure(): int)|null */
    private readonly ?\Closure $clock;

    /**
     * @param (callable(): int)|null $clock Optional Unix timestamp provider for deterministic tests.
     * @throws CacheException If storage directories or SQLite initialization fail.
     */
    public function __construct(CacheConfig $config, ?callable $clock = null)
    {
        $this->config = $config;
        $this->clock = $clock !== null ? \Closure::fromCallable($clock) : null;

        if (!extension_loaded('pdo_sqlite')) {
            throw new CacheException('The pdo_sqlite PHP extension is required for CacheStore.');
        }

        $this->ensureDirectory($this->config->storageDir);
        $this->ensureDirectory($this->config->locksDir());
        $this->ensureDirectory($this->config->privateDir());

        $this->pdo = $this->openDatabase();
        $this->initializeSchema();
    }

    public function config(): CacheConfig
    {
        return $this->config;
    }

    public function pdo(): \PDO
    {
        return $this->pdo;
    }

    /**
     * Executes `$callback` while holding an exclusive flock() on
     * `storage/cache/locks/{sha256}.lock`.
     *
     * Lock files are intentionally not unlinked on unlock to avoid POSIX inode
     * race conditions between concurrent workers; stale locks are swept by GC.
     *
     * @template T
     * @param callable(): T $callback
     * @return T
     * @throws CacheSecurityException If `$cacheKey` is empty.
     * @throws CacheException If the lock file cannot be opened or locked.
     */
    public function withLock(string $cacheKey, callable $callback): mixed
    {
        if ($cacheKey === '') {
            throw new CacheSecurityException('Cache lock key must not be empty.');
        }

        $this->ensureDirectory($this->config->locksDir());

        $lockHash = preg_match(self::SHA256_HEX_REGEX, $cacheKey) === 1
            ? $cacheKey
            : hash('sha256', $cacheKey);

        $lockPath = $this->config->locksDir() . DIRECTORY_SEPARATOR . $lockHash . '.lock';

        $handle = @fopen($lockPath, 'c+');
        if ($handle === false) {
            throw new CacheException(sprintf("Failed to open cache lock file '%s'.", $lockPath));
        }

        @chmod($lockPath, 0640);

        if (!flock($handle, LOCK_EX)) {
            @fclose($handle);
            throw new CacheException(sprintf("Failed to acquire exclusive lock on '%s'.", $lockPath));
        }

        // Refresh lockfile mtime while locked so GC never treats actively used locks as stale
        @touch($lockPath);

        try {
            return $callback();
        } finally {
            @flock($handle, LOCK_UN);
            @fclose($handle);
        }
    }

    /**
     * Fetches a cached entry by primary key.
     *
     * - Returns null and cleans up DB + disk file if the entry has expired.
     * - Verifies the sharded disk file still exists for 'disk' mode (self-heals stale rows).
     * - Updates `last_accessed_at` only when elapsed time >= `touchThrottleSec`.
     */
    public function get(string $cacheKey): ?CacheEntry
    {
        if ($cacheKey === '') {
            return null;
        }

        $stmt = $this->pdo->prepare(
            'SELECT cache_key, tier, domain, source_id, source_hash, entry_path, '
            . 'storage_mode, blob_data, disk_path, mime_type, etag, size_bytes, '
            . 'created_at, last_accessed_at, expires_at '
            . 'FROM cache_entries WHERE cache_key = :cache_key LIMIT 1'
        );
        $stmt->bindValue(':cache_key', $cacheKey, \PDO::PARAM_STR);
        $stmt->execute();

        $row = $stmt->fetch(\PDO::FETCH_ASSOC);
        if (!is_array($row)) {
            return null;
        }

        $entry = CacheEntry::fromRow($row);
        $now = $this->now();

        if ($entry->isExpired($now)) {
            $this->deleteRowAndDiskFile($entry->cacheKey, $entry->storageMode, $entry->diskPath);
            return null;
        }

        if ($entry->isDisk()) {
            try {
                $absPath = $this->resolveAbsoluteDiskPath($entry);
            } catch (CacheException) {
                $this->deleteRowOnly($entry->cacheKey);
                return null;
            }

            clearstatcache(true, $absPath);
            if (!is_file($absPath) || is_link($absPath) || !is_readable($absPath)) {
                $this->deleteRowOnly($entry->cacheKey);
                return null;
            }
        }

        if ($now > $entry->lastAccessedAt && ($now - $entry->lastAccessedAt) >= $this->config->touchThrottleSec) {
            try {
                $touch = $this->pdo->prepare(
                    'UPDATE cache_entries SET last_accessed_at = :now WHERE cache_key = :cache_key'
                );
                $touch->bindValue(':now', $now, \PDO::PARAM_INT);
                $touch->bindValue(':cache_key', $entry->cacheKey, \PDO::PARAM_STR);
                $touch->execute();
                $entry = $entry->withLastAccessedAt($now);
            } catch (\PDOException) {
                // Keep read path resilient if an opportunistic LRU touch hits contention
            }
        }

        return $entry;
    }

    /**
     * Streams payload bytes in 64 KB chunks into the hybrid cache store.
     *
     * - Payloads <= `blobThresholdBytes` are stored in SQLite `blob_data` (0 disk inodes).
     * - Payloads > `blobThresholdBytes` spill to a temp file in the target shard directory
     *   and are atomically renamed to `SafePath::shardedRelativePath($cacheKey)`.
     * - Computes an incremental strong SHA-256 ETag while streaming.
     * - Enforces `min($maxBytes, config->maxSingleEntryBytes)`; on overflow, unlinks any
     *   temp file and throws `CacheSecurityException` without writing to SQLite.
     *
     * Supported `$meta` keys (snake_case or camelCase):
     * - `tier`: `'public'` | `'private_zip'` (default `'private_zip'`)
     * - `domain`: `?string`
     * - `source_id` / `sourceId`: required non-empty string
     * - `source_hash` / `sourceHash`: required non-empty string
     * - `entry_path` / `entryPath`: required non-empty string
     * - `mime_type` / `mimeType`: optional string (default `'application/octet-stream'`)
     * - `expires_at` / `expiresAt`: optional `?int` Unix timestamp
     * - `ttl_sec` / `ttlSec`: optional `?int` seconds (used only when `expires_at` is omitted)
     *
     * @param array<string, mixed> $meta
     * @param resource $stream
     * @throws CacheSecurityException On invalid key, unsafe metadata, or `$maxBytes` overflow.
     * @throws CacheException On invalid stream or storage/SQLite failure.
     */
    public function putFromStream(string $cacheKey, array $meta, $stream, int $maxBytes): CacheEntry
    {
        if (!is_resource($stream) || get_resource_type($stream) !== 'stream') {
            throw new CacheException('putFromStream() requires a valid PHP stream resource.');
        }

        if ($maxBytes < 0) {
            throw new CacheException('putFromStream() $maxBytes must be >= 0.');
        }

        // Validate cache key format up-front so BLOB and disk paths share strict key rules
        $shardedRelPath = SafePath::shardedRelativePath($cacheKey);
        $now = $this->now();
        $normalizedMeta = $this->normalizeMeta($meta, $now);

        $effectiveMaxBytes = min($maxBytes, $this->config->maxSingleEntryBytes);
        $blobThreshold = $this->config->blobThresholdBytes;

        $hashCtx = hash_init('sha256');
        $buffer = '';
        $totalBytes = 0;
        $spilledToDisk = false;

        /** @var resource|null $tempHandle */
        $tempHandle = null;
        $tempPath = null;
        $targetPath = null;
        $renamed = false;

        try {
            while (!feof($stream)) {
                $chunk = fread($stream, self::STREAM_CHUNK_BYTES);
                if ($chunk === false) {
                    throw new CacheException('Failed while reading from cache input stream.');
                }

                if ($chunk === '') {
                    $streamMeta = stream_get_meta_data($stream);
                    if ($streamMeta['eof']) {
                        break;
                    }
                    continue;
                }

                $chunkLen = strlen($chunk);
                $totalBytes += $chunkLen;

                if ($totalBytes > $effectiveMaxBytes) {
                    throw new CacheSecurityException(
                        sprintf(
                            'Stream exceeded maximum allowed cache entry size of %d bytes.',
                            $effectiveMaxBytes
                        )
                    );
                }

                hash_update($hashCtx, $chunk);

                if (!$spilledToDisk) {
                    if ($totalBytes <= $blobThreshold) {
                        $buffer .= $chunk;
                    } else {
                        $targetPath = $this->buildAbsolutePrivatePath($shardedRelPath);
                        $shardDir = dirname($targetPath);
                        $this->ensureDirectory($shardDir);

                        $tempPath = $this->createTempFilePath($shardDir, $cacheKey);
                        $opened = @fopen($tempPath, 'wb');
                        if ($opened === false) {
                            throw new CacheException(sprintf("Failed to create temporary cache file '%s'.", $tempPath));
                        }
                        $tempHandle = $opened;

                        if ($buffer !== '') {
                            $this->writeAll($tempHandle, $buffer, $tempPath);
                            $buffer = '';
                        }

                        $this->writeAll($tempHandle, $chunk, $tempPath);
                        $spilledToDisk = true;
                    }
                } else {
                    /** @var resource $tempHandle */
                    $this->writeAll($tempHandle, $chunk, (string) $tempPath);
                }
            }

            $etag = '"' . hash_final($hashCtx) . '"';
            $existing = $this->fetchStorageInfo($cacheKey);

            if ($spilledToDisk) {
                /** @var resource $tempHandle */
                if (!fflush($tempHandle)) {
                    throw new CacheException(sprintf("Failed to flush temporary cache file '%s'.", (string) $tempPath));
                }
                fclose($tempHandle);
                $tempHandle = null;

                @chmod((string) $tempPath, 0640);

                if (!@rename((string) $tempPath, (string) $targetPath)) {
                    throw new CacheException(
                        sprintf("Failed to atomically move cache file into '%s'.", (string) $targetPath)
                    );
                }
                $renamed = true;
                $tempPath = null;
                clearstatcache(true, (string) $targetPath);

                $storageMode = CacheEntry::STORAGE_DISK;
                $blobData = null;
                $diskPath = $shardedRelPath;
            } else {
                $storageMode = CacheEntry::STORAGE_BLOB;
                $blobData = $buffer;
                $diskPath = null;
            }

            $entry = new CacheEntry(
                cacheKey: $cacheKey,
                tier: $normalizedMeta['tier'],
                domain: $normalizedMeta['domain'],
                sourceId: $normalizedMeta['source_id'],
                sourceHash: $normalizedMeta['source_hash'],
                entryPath: $normalizedMeta['entry_path'],
                storageMode: $storageMode,
                blobData: $blobData,
                diskPath: $diskPath,
                mimeType: $normalizedMeta['mime_type'],
                etag: $etag,
                sizeBytes: $totalBytes,
                createdAt: $now,
                lastAccessedAt: $now,
                expiresAt: $normalizedMeta['expires_at']
            );

            $this->upsertEntry($entry);

            // Clean up obsolete disk file if this key transitioned from disk to blob
            if (
                $existing !== null
                && $existing['storage_mode'] === CacheEntry::STORAGE_DISK
                && $existing['disk_path'] !== null
                && ($storageMode !== CacheEntry::STORAGE_DISK || $existing['disk_path'] !== $diskPath)
            ) {
                $this->safeUnlinkRelativeDiskPath($existing['disk_path']);
            }

            return $entry;
        } catch (\Throwable $e) {
            if (is_resource($tempHandle)) {
                @fclose($tempHandle);
            }
            if ($tempPath !== null && (is_file($tempPath) || is_link($tempPath))) {
                @unlink($tempPath);
            }
            if ($renamed && $targetPath !== null && is_file($targetPath)) {
                @unlink($targetPath);
            }
            throw $e;
        }
    }

    /**
     * Deletes a single cache entry (and its sharded disk file if stored on disk).
     */
    public function delete(string $cacheKey): bool
    {
        if ($cacheKey === '') {
            return false;
        }

        $existing = $this->fetchStorageInfo($cacheKey);
        if ($existing === null) {
            return false;
        }

        return $this->deleteRowAndDiskFile($cacheKey, $existing['storage_mode'], $existing['disk_path']);
    }

    /**
     * Invalidates cached entries belonging to `$sourceId`.
     *
     * When `$keepSourceHash` is non-null, only entries with a different `source_hash`
     * are removed (used to purge stale versions after a workspace ZIP update).
     *
     * @return int Number of cache entries removed.
     */
    public function invalidateBySource(string $sourceId, ?string $keepSourceHash = null): int
    {
        if ($sourceId === '') {
            return 0;
        }

        $diskPathsToUnlink = [];
        $deletedCount = 0;

        // Use BEGIN IMMEDIATE so SQLite honors busy_timeout instead of failing immediately
        // on a DEFERRED read-to-write lock upgrade under concurrent IONOS PHP workers.
        $this->pdo->exec('BEGIN IMMEDIATE');
        try {
            if ($keepSourceHash === null) {
                $select = $this->pdo->prepare(
                    'SELECT storage_mode, disk_path FROM cache_entries WHERE source_id = :source_id'
                );
                $select->bindValue(':source_id', $sourceId, \PDO::PARAM_STR);
                $select->execute();

                foreach ($select->fetchAll(\PDO::FETCH_ASSOC) as $row) {
                    if (($row['storage_mode'] ?? '') === CacheEntry::STORAGE_DISK && !empty($row['disk_path'])) {
                        $diskPathsToUnlink[] = (string) $row['disk_path'];
                    }
                }

                $del = $this->pdo->prepare('DELETE FROM cache_entries WHERE source_id = :source_id');
                $del->bindValue(':source_id', $sourceId, \PDO::PARAM_STR);
                $del->execute();
                $deletedCount = $del->rowCount();
            } else {
                $select = $this->pdo->prepare(
                    'SELECT storage_mode, disk_path FROM cache_entries '
                    . 'WHERE source_id = :source_id AND source_hash != :keep_hash'
                );
                $select->bindValue(':source_id', $sourceId, \PDO::PARAM_STR);
                $select->bindValue(':keep_hash', $keepSourceHash, \PDO::PARAM_STR);
                $select->execute();

                foreach ($select->fetchAll(\PDO::FETCH_ASSOC) as $row) {
                    if (($row['storage_mode'] ?? '') === CacheEntry::STORAGE_DISK && !empty($row['disk_path'])) {
                        $diskPathsToUnlink[] = (string) $row['disk_path'];
                    }
                }

                $del = $this->pdo->prepare(
                    'DELETE FROM cache_entries WHERE source_id = :source_id AND source_hash != :keep_hash'
                );
                $del->bindValue(':source_id', $sourceId, \PDO::PARAM_STR);
                $del->bindValue(':keep_hash', $keepSourceHash, \PDO::PARAM_STR);
                $del->execute();
                $deletedCount = $del->rowCount();
            }

            $this->pdo->exec('COMMIT');
        } catch (\Throwable $e) {
            try {
                $this->pdo->exec('ROLLBACK');
            } catch (\Throwable) {
                // Ignore rollback failure when transaction is no longer active
            }
            throw new CacheException('Failed to invalidate cache entries by source.', 0, $e);
        }

        foreach ($diskPathsToUnlink as $relPath) {
            $this->safeUnlinkRelativeDiskPath($relPath);
        }

        return $deletedCount;
    }

    /**
     * Resolves and strictly confines a disk-backed CacheEntry's absolute file path
     * inside `CacheConfig::privateDir()`.
     *
     * @throws CacheException If the entry is not disk-backed.
     * @throws CacheSecurityException If the path is malformed, a symlink, or escapes privateDir().
     */
    public function resolveAbsoluteDiskPath(CacheEntry $entry): string
    {
        if (!$entry->isDisk() || $entry->diskPath === null || $entry->diskPath === '') {
            throw new CacheException('Cannot resolve disk path for a non-disk CacheEntry.');
        }

        return $this->buildAbsolutePrivatePath($entry->diskPath);
    }

    private function openDatabase(): \PDO
    {
        $sqlitePath = $this->config->sqlitePath();

        try {
            $pdo = new \PDO('sqlite:' . $sqlitePath, null, null, [
                \PDO::ATTR_ERRMODE => \PDO::ERRMODE_EXCEPTION,
                \PDO::ATTR_DEFAULT_FETCH_MODE => \PDO::FETCH_ASSOC,
                \PDO::ATTR_EMULATE_PREPARES => false,
                \PDO::ATTR_TIMEOUT => 5,
            ]);

            // Set busy_timeout first so journal_mode / schema DDL wait gracefully under contention
            $pdo->exec('PRAGMA busy_timeout = 5000');

            // Strictly allowlisted from CacheConfig ('DELETE' default for IONOS NFS safety, or 'WAL').
            // Check current mode first to avoid unnecessary write-lock acquisition on hot read paths.
            $journalMode = $this->config->sqliteJournalMode === 'WAL' ? 'WAL' : 'DELETE';
            $currentMode = strtolower((string) $pdo->query('PRAGMA journal_mode')->fetchColumn());
            if ($currentMode !== strtolower($journalMode)) {
                $pdo->exec('PRAGMA journal_mode = ' . $journalMode);
            }

            $pdo->exec('PRAGMA synchronous = NORMAL');
            $pdo->exec('PRAGMA temp_store = MEMORY');

            return $pdo;
        } catch (\PDOException $e) {
            throw new CacheException(
                sprintf("Failed to initialize SQLite cache store at '%s': %s", $sqlitePath, $e->getMessage()),
                0,
                $e
            );
        }
    }

    private function initializeSchema(): void
    {
        try {
            // Fast read-only check avoids issuing DDL write locks on every hot HTTP request
            $existingObjects = (int) $this->pdo->query(
                "SELECT COUNT(*) FROM sqlite_master "
                . "WHERE name IN ('cache_entries', 'idx_cache_lru', 'idx_cache_source', 'idx_cache_expires')"
            )->fetchColumn();

            if ($existingObjects >= 4) {
                return;
            }

            $this->pdo->exec(
                "CREATE TABLE IF NOT EXISTS cache_entries (
                    cache_key        TEXT PRIMARY KEY,
                    tier             TEXT NOT NULL CHECK (tier IN ('public', 'private_zip')),
                    domain           TEXT,
                    source_id        TEXT NOT NULL,
                    source_hash      TEXT NOT NULL,
                    entry_path       TEXT NOT NULL,
                    storage_mode     TEXT NOT NULL CHECK (storage_mode IN ('blob', 'disk')),
                    blob_data        BLOB,
                    disk_path        TEXT,
                    mime_type        TEXT NOT NULL,
                    etag             TEXT NOT NULL,
                    size_bytes       INTEGER NOT NULL,
                    created_at       INTEGER NOT NULL,
                    last_accessed_at INTEGER NOT NULL,
                    expires_at       INTEGER
                )"
            );

            $this->pdo->exec(
                'CREATE INDEX IF NOT EXISTS idx_cache_lru ON cache_entries (last_accessed_at ASC)'
            );
            $this->pdo->exec(
                'CREATE INDEX IF NOT EXISTS idx_cache_source ON cache_entries (source_id, source_hash)'
            );
            $this->pdo->exec(
                'CREATE INDEX IF NOT EXISTS idx_cache_expires ON cache_entries (expires_at) WHERE expires_at IS NOT NULL'
            );
        } catch (\PDOException $e) {
            throw new CacheException('Failed to initialize cache_entries SQLite schema: ' . $e->getMessage(), 0, $e);
        }
    }

    private function upsertEntry(CacheEntry $entry): void
    {
        $sql = 'INSERT INTO cache_entries (
                cache_key, tier, domain, source_id, source_hash, entry_path,
                storage_mode, blob_data, disk_path, mime_type, etag, size_bytes,
                created_at, last_accessed_at, expires_at
            ) VALUES (
                :cache_key, :tier, :domain, :source_id, :source_hash, :entry_path,
                :storage_mode, :blob_data, :disk_path, :mime_type, :etag, :size_bytes,
                :created_at, :last_accessed_at, :expires_at
            )
            ON CONFLICT(cache_key) DO UPDATE SET
                tier = excluded.tier,
                domain = excluded.domain,
                source_id = excluded.source_id,
                source_hash = excluded.source_hash,
                entry_path = excluded.entry_path,
                storage_mode = excluded.storage_mode,
                blob_data = excluded.blob_data,
                disk_path = excluded.disk_path,
                mime_type = excluded.mime_type,
                etag = excluded.etag,
                size_bytes = excluded.size_bytes,
                created_at = excluded.created_at,
                last_accessed_at = excluded.last_accessed_at,
                expires_at = excluded.expires_at';

        try {
            $stmt = $this->pdo->prepare($sql);
            $stmt->bindValue(':cache_key', $entry->cacheKey, \PDO::PARAM_STR);
            $stmt->bindValue(':tier', $entry->tier, \PDO::PARAM_STR);
            $stmt->bindValue(':domain', $entry->domain, $entry->domain === null ? \PDO::PARAM_NULL : \PDO::PARAM_STR);
            $stmt->bindValue(':source_id', $entry->sourceId, \PDO::PARAM_STR);
            $stmt->bindValue(':source_hash', $entry->sourceHash, \PDO::PARAM_STR);
            $stmt->bindValue(':entry_path', $entry->entryPath, \PDO::PARAM_STR);
            $stmt->bindValue(':storage_mode', $entry->storageMode, \PDO::PARAM_STR);
            $stmt->bindValue(':blob_data', $entry->blobData, $entry->blobData === null ? \PDO::PARAM_NULL : \PDO::PARAM_LOB);
            $stmt->bindValue(':disk_path', $entry->diskPath, $entry->diskPath === null ? \PDO::PARAM_NULL : \PDO::PARAM_STR);
            $stmt->bindValue(':mime_type', $entry->mimeType, \PDO::PARAM_STR);
            $stmt->bindValue(':etag', $entry->etag, \PDO::PARAM_STR);
            $stmt->bindValue(':size_bytes', $entry->sizeBytes, \PDO::PARAM_INT);
            $stmt->bindValue(':created_at', $entry->createdAt, \PDO::PARAM_INT);
            $stmt->bindValue(':last_accessed_at', $entry->lastAccessedAt, \PDO::PARAM_INT);
            $stmt->bindValue(':expires_at', $entry->expiresAt, $entry->expiresAt === null ? \PDO::PARAM_NULL : \PDO::PARAM_INT);
            $stmt->execute();
        } catch (\PDOException $e) {
            throw new CacheException('Failed to persist cache entry metadata in SQLite: ' . $e->getMessage(), 0, $e);
        }
    }

    /**
     * @return array{storage_mode: string, disk_path: ?string}|null
     */
    private function fetchStorageInfo(string $cacheKey): ?array
    {
        $stmt = $this->pdo->prepare(
            'SELECT storage_mode, disk_path FROM cache_entries WHERE cache_key = :cache_key LIMIT 1'
        );
        $stmt->bindValue(':cache_key', $cacheKey, \PDO::PARAM_STR);
        $stmt->execute();

        $row = $stmt->fetch(\PDO::FETCH_ASSOC);
        if (!is_array($row)) {
            return null;
        }

        return [
            'storage_mode' => (string) $row['storage_mode'],
            'disk_path' => isset($row['disk_path']) && $row['disk_path'] !== '' ? (string) $row['disk_path'] : null,
        ];
    }

    private function deleteRowOnly(string $cacheKey): bool
    {
        $stmt = $this->pdo->prepare('DELETE FROM cache_entries WHERE cache_key = :cache_key');
        $stmt->bindValue(':cache_key', $cacheKey, \PDO::PARAM_STR);
        $stmt->execute();
        return $stmt->rowCount() > 0;
    }

    private function deleteRowAndDiskFile(string $cacheKey, string $storageMode, ?string $diskPath): bool
    {
        $deleted = $this->deleteRowOnly($cacheKey);
        if ($storageMode === CacheEntry::STORAGE_DISK && $diskPath !== null) {
            $this->safeUnlinkRelativeDiskPath($diskPath);
        }
        return $deleted;
    }

    private function safeUnlinkRelativeDiskPath(string $relativePath): void
    {
        try {
            $absPath = $this->buildAbsolutePrivatePath($relativePath);
        } catch (CacheException) {
            return;
        }

        if (is_file($absPath) && !is_link($absPath)) {
            @unlink($absPath);
        }
    }

    /**
     * Validates a sharded relative disk path (`{ab}/{hex}.bin`) and ensures it
     * remains strictly confined inside `CacheConfig::privateDir()`.
     *
     * @throws CacheSecurityException
     */
    private function buildAbsolutePrivatePath(string $relativePath): string
    {
        if (preg_match(self::SHARDED_DISK_PATH_REGEX, $relativePath) !== 1) {
            throw new CacheSecurityException('Cache disk_path failed strict sharded relative path validation.');
        }

        $privateDir = $this->config->privateDir();
        $candidate = $privateDir . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $relativePath);

        $baseReal = realpath($privateDir);
        if ($baseReal !== false) {
            $basePrefix = rtrim($baseReal, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR;

            $shardDir = dirname($candidate);
            if (is_link($shardDir)) {
                throw new CacheSecurityException('Cache shard directory must not be a symbolic link.');
            }
            if (is_dir($shardDir)) {
                $realShard = realpath($shardDir);
                if ($realShard === false || !str_starts_with($realShard, $basePrefix)) {
                    throw new CacheSecurityException('Cache shard directory escapes private cache root.');
                }
            }

            if (is_link($candidate)) {
                throw new CacheSecurityException('Cache disk entry must not be a symbolic link.');
            }
            if (file_exists($candidate)) {
                $realTarget = realpath($candidate);
                if ($realTarget === false || !str_starts_with($realTarget, $basePrefix)) {
                    throw new CacheSecurityException('Resolved cache disk path escapes private cache root.');
                }
                return $realTarget;
            }

            return $baseReal . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $relativePath);
        }

        return $candidate;
    }

    /**
     * Validates and normalizes metadata provided to `putFromStream()`.
     *
     * @param array<string, mixed> $meta
     * @return array{
     *     tier: string,
     *     domain: ?string,
     *     source_id: string,
     *     source_hash: string,
     *     entry_path: string,
     *     mime_type: string,
     *     expires_at: ?int
     * }
     */
    private function normalizeMeta(array $meta, int $now): array
    {
        $tier = isset($meta['tier']) && is_string($meta['tier']) && trim($meta['tier']) !== ''
            ? trim($meta['tier'])
            : CacheEntry::TIER_PRIVATE_ZIP;

        if ($tier !== CacheEntry::TIER_PUBLIC && $tier !== CacheEntry::TIER_PRIVATE_ZIP) {
            throw new CacheException(sprintf("Invalid cache tier '%s'.", $tier));
        }

        $rawDomain = $meta['domain'] ?? null;
        $domain = null;
        if ($rawDomain !== null && $rawDomain !== '') {
            if (!is_string($rawDomain)) {
                throw new CacheSecurityException('Cache metadata domain must be a string or null.');
            }
            $domain = SafePath::sanitizeHost($rawDomain);
        }

        $sourceId = self::requireMetaString($meta, 'source_id', 'sourceId');
        $sourceHash = self::requireMetaString($meta, 'source_hash', 'sourceHash');
        $entryPath = self::requireMetaString($meta, 'entry_path', 'entryPath');

        $rawMime = $meta['mime_type'] ?? ($meta['mimeType'] ?? 'application/octet-stream');
        if (!is_string($rawMime)) {
            throw new CacheSecurityException('Cache metadata mime_type must be a string.');
        }
        $mimeType = trim($rawMime);
        if ($mimeType === '' || preg_match(self::CONTROL_CHAR_REGEX, $mimeType) === 1) {
            throw new CacheSecurityException('Cache metadata mime_type is empty or contains control characters.');
        }

        $expiresAt = null;
        $rawExpires = $meta['expires_at'] ?? ($meta['expiresAt'] ?? null);
        if ($rawExpires !== null) {
            if (is_bool($rawExpires) || (!is_int($rawExpires) && !(is_string($rawExpires) && preg_match('/^-?\d+$/', trim($rawExpires)) === 1))) {
                throw new CacheException('Cache metadata expires_at must be an integer timestamp or null.');
            }
            $expiresAt = (int) $rawExpires;
        } else {
            $rawTtl = $meta['ttl_sec'] ?? ($meta['ttlSec'] ?? null);
            if ($rawTtl !== null) {
                if (is_bool($rawTtl) || (!is_int($rawTtl) && !(is_string($rawTtl) && preg_match('/^\d+$/', trim($rawTtl)) === 1))) {
                    throw new CacheException('Cache metadata ttl_sec must be a non-negative integer or null.');
                }
                $expiresAt = $now + (int) $rawTtl;
            }
        }

        return [
            'tier' => $tier,
            'domain' => $domain,
            'source_id' => $sourceId,
            'source_hash' => $sourceHash,
            'entry_path' => $entryPath,
            'mime_type' => $mimeType,
            'expires_at' => $expiresAt,
        ];
    }

    /**
     * @param array<string, mixed> $meta
     */
    private static function requireMetaString(array $meta, string $snakeKey, string $camelKey): string
    {
        $val = $meta[$snakeKey] ?? ($meta[$camelKey] ?? null);
        if (!is_string($val)) {
            throw new CacheException(sprintf("Cache metadata '%s' is required and must be a string.", $snakeKey));
        }

        $trimmed = trim($val);
        if ($trimmed === '' || preg_match(self::CONTROL_CHAR_REGEX, $trimmed) === 1) {
            throw new CacheSecurityException(sprintf("Cache metadata '%s' is empty or contains control characters.", $snakeKey));
        }

        return $trimmed;
    }

    /**
     * @param resource $handle
     */
    private function writeAll($handle, string $data, string $path): void
    {
        $length = strlen($data);
        $offset = 0;

        while ($offset < $length) {
            $slice = $offset === 0 ? $data : substr($data, $offset);
            $written = @fwrite($handle, $slice);
            if ($written === false || $written === 0) {
                throw new CacheException(sprintf("Failed writing bytes to temporary cache file '%s'.", $path));
            }
            $offset += $written;
        }
    }

    private function createTempFilePath(string $shardDir, string $cacheKey): string
    {
        try {
            $entropy = bin2hex(random_bytes(8));
        } catch (\Throwable $e) {
            throw new CacheException('Unable to generate temporary cache filename entropy.', 0, $e);
        }

        return $shardDir . DIRECTORY_SEPARATOR . '.' . $cacheKey . '.' . $entropy . '.tmp';
    }

    private function ensureDirectory(string $dir): void
    {
        if (is_dir($dir)) {
            return;
        }

        if (!@mkdir($dir, 0750, true) && !is_dir($dir)) {
            throw new CacheException(sprintf("Failed to create cache directory '%s'.", $dir));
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
