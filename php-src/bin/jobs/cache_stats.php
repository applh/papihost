#!/usr/bin/env php
<?php
declare(strict_types=1);

/**
 * PapiHost Cache Observability & Stats Job (Read-Only — Outside Document Root)
 *
 * Strictly read-only inspection of the hybrid cache subsystem (SQLite BLOB +
 * sharded private disk + multi-domain Apache public static cache). Never writes
 * to SQLite, never creates missing directories or schema tables, and never
 * acquires write locks.
 *
 * Compatible with:
 * - Direct CLI invocation:
 *     php /path/to/php-src/bin/jobs/cache_stats.php [--pretty|--json|--summary] [--config=/path/to/config.php]
 * - PapiHost cron runner:
 *     php /path/to/php-src/bin/cron.php cache_stats
 * - Authenticated REST API / MCP:
 *     GET|POST /api/cache.stats  (works even when config['read_only'] === true)
 *     POST /api/cron.run         {"job_id": "cache_stats"}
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
    echo "CLI or internal API/cron runner access only.\n";
    exit(1);
}

require_once dirname(__DIR__, 2) . '/bootstrap.php';

use PapiHost\Cache\CacheConfig;
use PapiHost\Cache\CacheSecurityException;
use PapiHost\Cache\SafePath;

/**
 * Recursively counts regular non-hidden files and total bytes inside a directory
 * without ever following symbolic links.
 *
 * @return array{file_count: int, total_bytes: int, oldest_mtime: ?int, newest_mtime: ?int}
 */
$scanPublicDomainDir = static function (string $domainDir): array {
    $fileCount = 0;
    $totalBytes = 0;
    $oldestMtime = null;
    $newestMtime = null;

    $stack = [$domainDir];
    while ($stack !== []) {
        $current = array_pop($stack);
        if (!is_string($current) || is_link($current) || !is_dir($current)) {
            continue;
        }

        $entries = @scandir($current);
        if (!is_array($entries)) {
            continue;
        }

        foreach ($entries as $entry) {
            if ($entry === '.' || $entry === '..' || str_starts_with($entry, '.')) {
                // Skip dotfiles (.htaccess, in-flight .tmp.* files)
                continue;
            }

            $fullPath = $current . DIRECTORY_SEPARATOR . $entry;
            if (is_link($fullPath)) {
                continue;
            }

            if (is_dir($fullPath)) {
                $stack[] = $fullPath;
                continue;
            }

            if (is_file($fullPath)) {
                $fileCount++;
                $size = @filesize($fullPath);
                if (is_int($size) && $size > 0) {
                    $totalBytes += $size;
                }
                $mtime = @filemtime($fullPath);
                if (is_int($mtime) && $mtime > 0) {
                    if ($oldestMtime === null || $mtime < $oldestMtime) {
                        $oldestMtime = $mtime;
                    }
                    if ($newestMtime === null || $mtime > $newestMtime) {
                        $newestMtime = $mtime;
                    }
                }
            }
        }
    }

    return [
        'file_count' => $fileCount,
        'total_bytes' => $totalBytes,
        'oldest_mtime' => $oldestMtime,
        'newest_mtime' => $newestMtime,
    ];
};

/**
 * Scans `storage/cache/private/` read-only without following symlinks to count
 * physical `.bin` files, `.tmp` files, shard directories, and disk bytes.
 *
 * @return array{
 *     exists: bool,
 *     bin_files: int,
 *     bin_bytes: int,
 *     tmp_files: int,
 *     shard_dirs: int
 * }
 */
$scanPrivateDir = static function (string $privateDir): array {
    $result = [
        'exists' => false,
        'bin_files' => 0,
        'bin_bytes' => 0,
        'tmp_files' => 0,
        'shard_dirs' => 0,
    ];

    clearstatcache(true, $privateDir);
    if (is_link($privateDir) || !is_dir($privateDir)) {
        return $result;
    }

    $result['exists'] = true;
    $topEntries = @scandir($privateDir);
    if (!is_array($topEntries)) {
        return $result;
    }

    foreach ($topEntries as $entry) {
        if ($entry === '.' || $entry === '..') {
            continue;
        }

        $entryPath = $privateDir . DIRECTORY_SEPARATOR . $entry;
        if (is_link($entryPath)) {
            continue;
        }

        if (is_file($entryPath)) {
            if (str_ends_with($entry, '.bin')) {
                $result['bin_files']++;
                $sz = @filesize($entryPath);
                if (is_int($sz) && $sz > 0) {
                    $result['bin_bytes'] += $sz;
                }
            } elseif (str_ends_with($entry, '.tmp')) {
                $result['tmp_files']++;
            }
            continue;
        }

        if (!is_dir($entryPath)) {
            continue;
        }

        $result['shard_dirs']++;
        $shardEntries = @scandir($entryPath);
        if (!is_array($shardEntries)) {
            continue;
        }

        foreach ($shardEntries as $file) {
            if ($file === '.' || $file === '..') {
                continue;
            }
            $filePath = $entryPath . DIRECTORY_SEPARATOR . $file;
            if (is_link($filePath) || !is_file($filePath)) {
                continue;
            }
            if (str_ends_with($file, '.bin')) {
                $result['bin_files']++;
                $sz = @filesize($filePath);
                if (is_int($sz) && $sz > 0) {
                    $result['bin_bytes'] += $sz;
                }
            } elseif (str_ends_with($file, '.tmp')) {
                $result['tmp_files']++;
            }
        }
    }

    return $result;
};

/**
 * Counts `.lock` files inside `storage/cache/locks/` without modifying mtime or locks.
 *
 * @return array{exists: bool, total_lock_files: int, stale_lock_files: int}
 */
$scanLocksDir = static function (string $locksDir, int $now, int $staleAgeSec = 3600): array {
    $result = [
        'exists' => false,
        'total_lock_files' => 0,
        'stale_lock_files' => 0,
    ];

    clearstatcache(true, $locksDir);
    if (is_link($locksDir) || !is_dir($locksDir)) {
        return $result;
    }

    $result['exists'] = true;
    $entries = @scandir($locksDir);
    if (!is_array($entries)) {
        return $result;
    }

    foreach ($entries as $entry) {
        if ($entry === '.' || $entry === '..' || !str_ends_with($entry, '.lock')) {
            continue;
        }
        $lockPath = $locksDir . DIRECTORY_SEPARATOR . $entry;
        if (is_link($lockPath) || !is_file($lockPath)) {
            continue;
        }
        $result['total_lock_files']++;
        if ($entry !== 'cache_gc.lock') {
            $mtime = @filemtime($lockPath);
            if (is_int($mtime) && ($now - $mtime) > $staleAgeSec) {
                $result['stale_lock_files']++;
            }
        }
    }

    return $result;
};

/**
 * Resolves configured domains without mutating or rebuilding `config/domains.cache.php`.
 *
 * @return array<string, array{cache_public: bool, app: string}>
 */
$loadConfiguredDomainsReadOnly = static function (CacheConfig $cacheConfig): array {
    $domains = [];

    // 1. Read compiled domains.cache.php if present (pure read)
    $cacheFile = $cacheConfig->domainsCachePath();
    if (is_file($cacheFile) && !is_link($cacheFile) && is_readable($cacheFile)) {
        /** @var mixed $compiled */
        $compiled = include $cacheFile;
        if (is_array($compiled)) {
            foreach ($compiled as $host => $entry) {
                if (is_string($host) && is_array($entry)) {
                    try {
                        $safeHost = SafePath::sanitizeHost($host);
                        $domains[$safeHost] = [
                            'cache_public' => (bool) ($entry['cache_public'] ?? true),
                            'app' => is_string($entry['app'] ?? null) ? $entry['app'] : 'landing',
                        ];
                    } catch (CacheSecurityException) {
                        // Ignore malformed host entry in read-only stats
                    }
                }
            }
        }
    }

    // 2. Merge configured domains & aliases directly from $cacheConfig->domains
    foreach ($cacheConfig->domains as $rawHost => $entry) {
        if (!is_string($rawHost) || !is_array($entry)) {
            continue;
        }
        try {
            $safeHost = SafePath::sanitizeHost($rawHost);
        } catch (CacheSecurityException) {
            continue;
        }

        $meta = [
            'cache_public' => (bool) ($entry['cache_public'] ?? true),
            'app' => is_string($entry['app'] ?? null) ? $entry['app'] : 'landing',
        ];
        $domains[$safeHost] = $meta;

        if (isset($entry['aliases']) && is_array($entry['aliases'])) {
            foreach ($entry['aliases'] as $rawAlias) {
                if (!is_string($rawAlias)) {
                    continue;
                }
                try {
                    $safeAlias = SafePath::sanitizeHost($rawAlias);
                    if (!isset($domains[$safeAlias])) {
                        $domains[$safeAlias] = $meta;
                    }
                } catch (CacheSecurityException) {
                    continue;
                }
            }
        }
    }

    ksort($domains, SORT_STRING);
    return $domains;
};

$collectStats = static function (?array $overrideConfig = null) use (
    $scanPublicDomainDir,
    $scanPrivateDir,
    $scanLocksDir,
    $loadConfiguredDomainsReadOnly
): array {
    $startedAt = microtime(true);
    $now = time();

    $config = $overrideConfig ?? PapiHost\loadConfig();
    $cacheConfig = CacheConfig::fromArray($config);

    $sqlitePath = $cacheConfig->sqlitePath();
    clearstatcache(true, $sqlitePath);

    $dbInfo = [
        'exists' => false,
        'table_initialized' => false,
        'file_bytes' => 0,
        'journal_mode_actual' => null,
        'page_size' => null,
        'page_count' => null,
        'freelist_count' => null,
    ];

    $totalEntries = 0;
    $totalBytes = 0;
    $blobCount = 0;
    $blobBytes = 0;
    $diskCount = 0;
    $diskBytes = 0;
    $expiredEntries = 0;
    $expiredBytes = 0;
    $oldestLastAccessed = null;
    $newestLastAccessed = null;
    $oldestCreated = null;
    $newestCreated = null;
    $byTier = [];
    $topSources = [];

    if (extension_loaded('pdo_sqlite') && is_file($sqlitePath) && !is_link($sqlitePath) && is_readable($sqlitePath)) {
        $dbInfo['exists'] = true;
        $dbSize = @filesize($sqlitePath);
        $dbInfo['file_bytes'] = is_int($dbSize) ? $dbSize : 0;

        $pdo = new \PDO('sqlite:' . $sqlitePath, null, null, [
            \PDO::ATTR_ERRMODE => \PDO::ERRMODE_EXCEPTION,
            \PDO::ATTR_DEFAULT_FETCH_MODE => \PDO::FETCH_ASSOC,
            \PDO::ATTR_EMULATE_PREPARES => false,
            \PDO::ATTR_TIMEOUT => 5,
        ]);

        // Strictly read-only SQLite session: never acquires a write lock or mutates journal/schema
        $pdo->exec('PRAGMA busy_timeout = 5000');
        $pdo->exec('PRAGMA query_only = ON');

        $journalActual = $pdo->query('PRAGMA journal_mode')->fetchColumn();
        $dbInfo['journal_mode_actual'] = is_string($journalActual) ? strtoupper($journalActual) : null;
        $dbInfo['page_size'] = (int) $pdo->query('PRAGMA page_size')->fetchColumn();
        $dbInfo['page_count'] = (int) $pdo->query('PRAGMA page_count')->fetchColumn();
        $dbInfo['freelist_count'] = (int) $pdo->query('PRAGMA freelist_count')->fetchColumn();

        $tableExists = (int) $pdo->query(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'cache_entries'"
        )->fetchColumn();

        if ($tableExists > 0) {
            $dbInfo['table_initialized'] = true;

            $aggStmt = $pdo->prepare(
                "SELECT "
                . "COUNT(*) AS total_entries, "
                . "COALESCE(SUM(size_bytes), 0) AS total_bytes, "
                . "COALESCE(SUM(CASE WHEN storage_mode = 'blob' THEN 1 ELSE 0 END), 0) AS blob_count, "
                . "COALESCE(SUM(CASE WHEN storage_mode = 'blob' THEN size_bytes ELSE 0 END), 0) AS blob_bytes, "
                . "COALESCE(SUM(CASE WHEN storage_mode = 'disk' THEN 1 ELSE 0 END), 0) AS disk_count, "
                . "COALESCE(SUM(CASE WHEN storage_mode = 'disk' THEN size_bytes ELSE 0 END), 0) AS disk_bytes, "
                . "COALESCE(SUM(CASE WHEN expires_at IS NOT NULL AND expires_at <= :now THEN 1 ELSE 0 END), 0) AS expired_entries, "
                . "COALESCE(SUM(CASE WHEN expires_at IS NOT NULL AND expires_at <= :now2 THEN size_bytes ELSE 0 END), 0) AS expired_bytes, "
                . "MIN(last_accessed_at) AS oldest_last_accessed_at, "
                . "MAX(last_accessed_at) AS newest_last_accessed_at, "
                . "MIN(created_at) AS oldest_created_at, "
                . "MAX(created_at) AS newest_created_at "
                . "FROM cache_entries"
            );
            $aggStmt->bindValue(':now', $now, \PDO::PARAM_INT);
            $aggStmt->bindValue(':now2', $now, \PDO::PARAM_INT);
            $aggStmt->execute();
            $agg = $aggStmt->fetch(\PDO::FETCH_ASSOC);

            if (is_array($agg)) {
                $totalEntries = (int) ($agg['total_entries'] ?? 0);
                $totalBytes = (int) ($agg['total_bytes'] ?? 0);
                $blobCount = (int) ($agg['blob_count'] ?? 0);
                $blobBytes = (int) ($agg['blob_bytes'] ?? 0);
                $diskCount = (int) ($agg['disk_count'] ?? 0);
                $diskBytes = (int) ($agg['disk_bytes'] ?? 0);
                $expiredEntries = (int) ($agg['expired_entries'] ?? 0);
                $expiredBytes = (int) ($agg['expired_bytes'] ?? 0);
                $oldestLastAccessed = $agg['oldest_last_accessed_at'] !== null ? (int) $agg['oldest_last_accessed_at'] : null;
                $newestLastAccessed = $agg['newest_last_accessed_at'] !== null ? (int) $agg['newest_last_accessed_at'] : null;
                $oldestCreated = $agg['oldest_created_at'] !== null ? (int) $agg['oldest_created_at'] : null;
                $newestCreated = $agg['newest_created_at'] !== null ? (int) $agg['newest_created_at'] : null;
            }

            // Tier breakdown (private_zip vs public)
            $tierStmt = $pdo->query(
                "SELECT tier, "
                . "COUNT(*) AS entries, "
                . "COALESCE(SUM(size_bytes), 0) AS total_bytes, "
                . "COALESCE(SUM(CASE WHEN storage_mode = 'blob' THEN 1 ELSE 0 END), 0) AS blob_count, "
                . "COALESCE(SUM(CASE WHEN storage_mode = 'blob' THEN size_bytes ELSE 0 END), 0) AS blob_bytes, "
                . "COALESCE(SUM(CASE WHEN storage_mode = 'disk' THEN 1 ELSE 0 END), 0) AS disk_count, "
                . "COALESCE(SUM(CASE WHEN storage_mode = 'disk' THEN size_bytes ELSE 0 END), 0) AS disk_bytes "
                . "FROM cache_entries GROUP BY tier ORDER BY tier ASC"
            );
            if ($tierStmt !== false) {
                foreach ($tierStmt->fetchAll(\PDO::FETCH_ASSOC) as $row) {
                    $tierName = (string) ($row['tier'] ?? 'unknown');
                    $byTier[$tierName] = [
                        'entries' => (int) ($row['entries'] ?? 0),
                        'total_bytes' => (int) ($row['total_bytes'] ?? 0),
                        'blob_count' => (int) ($row['blob_count'] ?? 0),
                        'blob_bytes' => (int) ($row['blob_bytes'] ?? 0),
                        'disk_count' => (int) ($row['disk_count'] ?? 0),
                        'disk_bytes' => (int) ($row['disk_bytes'] ?? 0),
                    ];
                }
            }

            // Top 10 source_ids by cached bytes
            $srcStmt = $pdo->query(
                "SELECT source_id, "
                . "COUNT(*) AS entries, "
                . "COALESCE(SUM(CASE WHEN storage_mode = 'blob' THEN 1 ELSE 0 END), 0) AS blob_count, "
                . "COALESCE(SUM(CASE WHEN storage_mode = 'disk' THEN 1 ELSE 0 END), 0) AS disk_count, "
                . "COALESCE(SUM(size_bytes), 0) AS total_bytes, "
                . "MAX(last_accessed_at) AS newest_last_accessed_at "
                . "FROM cache_entries "
                . "GROUP BY source_id "
                . "ORDER BY total_bytes DESC, entries DESC "
                . "LIMIT 10"
            );
            if ($srcStmt !== false) {
                foreach ($srcStmt->fetchAll(\PDO::FETCH_ASSOC) as $row) {
                    $topSources[] = [
                        'source_id' => (string) ($row['source_id'] ?? ''),
                        'entries' => (int) ($row['entries'] ?? 0),
                        'blob_count' => (int) ($row['blob_count'] ?? 0),
                        'disk_count' => (int) ($row['disk_count'] ?? 0),
                        'total_bytes' => (int) ($row['total_bytes'] ?? 0),
                        'newest_last_accessed_at' => $row['newest_last_accessed_at'] !== null
                            ? (int) $row['newest_last_accessed_at']
                            : null,
                    ];
                }
            }
        }
    }

    // Physical filesystem inspection (strictly read-only, no symlink traversal)
    $privateScan = $scanPrivateDir($cacheConfig->privateDir());
    $locksScan = $scanLocksDir($cacheConfig->locksDir(), $now);

    $maxDiskFiles = max(1, $cacheConfig->maxDiskFiles);
    $maxDiskBytes = max(1, $cacheConfig->maxDiskBytes);

    $effectiveDiskInodes = max($diskCount, $privateScan['bin_files']);
    $orphanEstimate = max(0, $privateScan['bin_files'] - $diskCount) + $privateScan['tmp_files'];

    $inodeUtilPct = round(($effectiveDiskInodes / $maxDiskFiles) * 100.0, 2);
    $trackedInodeUtilPct = round(($diskCount / $maxDiskFiles) * 100.0, 2);
    $actualInodeUtilPct = round(($privateScan['bin_files'] / $maxDiskFiles) * 100.0, 2);
    $bytesUtilPct = round(($totalBytes / $maxDiskBytes) * 100.0, 2);

    // Public static Apache bypass cache per domain
    $configuredDomains = $loadConfiguredDomainsReadOnly($cacheConfig);
    $publicDir = $cacheConfig->publicCacheDir;
    clearstatcache(true, $publicDir);
    $publicDirExists = !is_link($publicDir) && is_dir($publicDir);

    $perDomain = [];
    foreach ($configuredDomains as $host => $meta) {
        $perDomain[$host] = [
            'configured' => true,
            'cache_public' => $meta['cache_public'],
            'app' => $meta['app'],
            'file_count' => 0,
            'total_bytes' => 0,
            'oldest_mtime' => null,
            'newest_mtime' => null,
        ];
    }

    $publicTotalFiles = 0;
    $publicTotalBytes = 0;

    if ($publicDirExists) {
        $hostDirs = @scandir($publicDir);
        if (is_array($hostDirs)) {
            foreach ($hostDirs as $entry) {
                if ($entry === '.' || $entry === '..' || str_starts_with($entry, '.')) {
                    continue;
                }
                $hostPath = $publicDir . DIRECTORY_SEPARATOR . $entry;
                if (is_link($hostPath) || !is_dir($hostPath)) {
                    continue;
                }

                $scan = $scanPublicDomainDir($hostPath);
                $publicTotalFiles += $scan['file_count'];
                $publicTotalBytes += $scan['total_bytes'];

                if (!isset($perDomain[$entry])) {
                    $perDomain[$entry] = [
                        'configured' => false,
                        'cache_public' => null,
                        'app' => null,
                        'file_count' => $scan['file_count'],
                        'total_bytes' => $scan['total_bytes'],
                        'oldest_mtime' => $scan['oldest_mtime'],
                        'newest_mtime' => $scan['newest_mtime'],
                    ];
                } else {
                    $perDomain[$entry]['file_count'] = $scan['file_count'];
                    $perDomain[$entry]['total_bytes'] = $scan['total_bytes'];
                    $perDomain[$entry]['oldest_mtime'] = $scan['oldest_mtime'];
                    $perDomain[$entry]['newest_mtime'] = $scan['newest_mtime'];
                }
            }
        }
    }

    ksort($perDomain, SORT_STRING);

    $durationMs = (int) round((microtime(true) - $startedAt) * 1000);

    return [
        'ok' => true,
        'job' => 'cache_stats',
        'read_only' => true,
        'collected_at' => $now,
        'collected_at_iso' => gmdate('c', $now),
        'duration_ms' => $durationMs,
        'config' => [
            'enabled' => $cacheConfig->enabled,
            'public_bypass_enabled' => $cacheConfig->publicBypassEnabled,
            'sqlite_journal_mode' => $cacheConfig->sqliteJournalMode,
            'blob_threshold_bytes' => $cacheConfig->blobThresholdBytes,
            'max_disk_bytes' => $cacheConfig->maxDiskBytes,
            'max_disk_files' => $cacheConfig->maxDiskFiles,
            'touch_throttle_sec' => $cacheConfig->touchThrottleSec,
            'probabilistic_gc_percent' => $cacheConfig->probabilisticGcPercent,
        ],
        'database' => $dbInfo,
        'hit_tiers' => [
            'total_entries' => $totalEntries,
            'total_bytes' => $totalBytes,
            'expired_entries' => $expiredEntries,
            'expired_bytes' => $expiredBytes,
            'blob' => [
                'count' => $blobCount,
                'bytes' => $blobBytes,
                'avg_bytes' => $blobCount > 0 ? (int) round($blobBytes / $blobCount) : 0,
                'share_entries_pct' => $totalEntries > 0 ? round(($blobCount / $totalEntries) * 100.0, 2) : 0.0,
                'share_bytes_pct' => $totalBytes > 0 ? round(($blobBytes / $totalBytes) * 100.0, 2) : 0.0,
            ],
            'disk' => [
                'count' => $diskCount,
                'bytes' => $diskBytes,
                'avg_bytes' => $diskCount > 0 ? (int) round($diskBytes / $diskCount) : 0,
                'share_entries_pct' => $totalEntries > 0 ? round(($diskCount / $totalEntries) * 100.0, 2) : 0.0,
                'share_bytes_pct' => $totalBytes > 0 ? round(($diskBytes / $totalBytes) * 100.0, 2) : 0.0,
            ],
            'by_tier' => $byTier,
            'by_source_top' => $topSources,
        ],
        'quotas' => [
            'total_bytes_used' => $totalBytes,
            'max_disk_bytes' => $cacheConfig->maxDiskBytes,
            'bytes_utilization_pct' => $bytesUtilPct,
            'disk_inodes_tracked' => $diskCount,
            'disk_inodes_actual' => $privateScan['bin_files'],
            'disk_bytes_actual' => $privateScan['bin_bytes'],
            'private_shard_dirs' => $privateScan['shard_dirs'],
            'in_flight_or_stale_tmp_files' => $privateScan['tmp_files'],
            'orphan_files_estimate' => $orphanEstimate,
            'max_disk_files' => $cacheConfig->maxDiskFiles,
            'inode_utilization_pct' => $inodeUtilPct,
            'tracked_inode_utilization_pct' => $trackedInodeUtilPct,
            'actual_inode_utilization_pct' => $actualInodeUtilPct,
            'lock_files_total' => $locksScan['total_lock_files'],
            'lock_files_stale' => $locksScan['stale_lock_files'],
        ],
        'access_window' => [
            'oldest_last_accessed_at' => $oldestLastAccessed,
            'oldest_last_accessed_iso' => $oldestLastAccessed !== null ? gmdate('c', $oldestLastAccessed) : null,
            'oldest_idle_sec' => $oldestLastAccessed !== null ? max(0, $now - $oldestLastAccessed) : null,
            'newest_last_accessed_at' => $newestLastAccessed,
            'newest_last_accessed_iso' => $newestLastAccessed !== null ? gmdate('c', $newestLastAccessed) : null,
            'newest_idle_sec' => $newestLastAccessed !== null ? max(0, $now - $newestLastAccessed) : null,
            'oldest_created_at' => $oldestCreated,
            'newest_created_at' => $newestCreated,
        ],
        'public_static' => [
            'public_cache_dir_exists' => $publicDirExists,
            'domain_count' => count($perDomain),
            'total_files' => $publicTotalFiles,
            'total_bytes' => $publicTotalBytes,
            'per_domain' => $perDomain,
        ],
    ];
};

$formatBytes = static function (int $bytes): string {
    if ($bytes < 1024) {
        return $bytes . ' B';
    }
    $units = ['KB', 'MB', 'GB', 'TB'];
    $value = (float) $bytes;
    $idx = -1;
    while ($value >= 1024.0 && $idx < count($units) - 1) {
        $value /= 1024.0;
        $idx++;
    }
    return sprintf('%.2f %s', $value, $units[$idx]);
};

$renderSummary = static function (array $stats) use ($formatBytes): string {
    $ht = $stats['hit_tiers'];
    $q = $stats['quotas'];
    $aw = $stats['access_window'];
    $pub = $stats['public_static'];
    $db = $stats['database'];

    $lines = [];
    $lines[] = '=== PapiHost PHP Cache Stats (Read-Only) ===';
    $lines[] = sprintf(
        'Collected: %s (%d ms) | Enabled: %s | SQLite Journal: %s (config: %s)',
        $stats['collected_at_iso'],
        $stats['duration_ms'],
        $stats['config']['enabled'] ? 'yes' : 'no',
        (string) ($db['journal_mode_actual'] ?? 'n/a'),
        $stats['config']['sqlite_journal_mode']
    );
    $lines[] = '';
    $lines[] = '--- Hit-Tier Breakdown ---';
    $lines[] = sprintf(
        '  Total entries : %d (%s) | Expired pending GC: %d (%s)',
        $ht['total_entries'],
        $formatBytes($ht['total_bytes']),
        $ht['expired_entries'],
        $formatBytes($ht['expired_bytes'])
    );
    $lines[] = sprintf(
        '  SQLite BLOB   : %d entries (%.2f%%) | %s (%.2f%%, avg %s, 0 disk inodes)',
        $ht['blob']['count'],
        $ht['blob']['share_entries_pct'],
        $formatBytes($ht['blob']['bytes']),
        $ht['blob']['share_bytes_pct'],
        $formatBytes($ht['blob']['avg_bytes'])
    );
    $lines[] = sprintf(
        '  Sharded Disk  : %d entries (%.2f%%) | %s (%.2f%%, avg %s)',
        $ht['disk']['count'],
        $ht['disk']['share_entries_pct'],
        $formatBytes($ht['disk']['bytes']),
        $ht['disk']['share_bytes_pct'],
        $formatBytes($ht['disk']['avg_bytes'])
    );
    $lines[] = '';
    $lines[] = '--- IONOS Dual-Quota Utilization ---';
    $lines[] = sprintf(
        '  Disk Bytes    : %s / %s (%.2f%%) | SQLite DB file: %s',
        $formatBytes($q['total_bytes_used']),
        $formatBytes($q['max_disk_bytes']),
        $q['bytes_utilization_pct'],
        $formatBytes($db['file_bytes'])
    );
    $lines[] = sprintf(
        '  Disk Inodes   : %d tracked / %d actual .bin / %d max (%.2f%% utilization)',
        $q['disk_inodes_tracked'],
        $q['disk_inodes_actual'],
        $q['max_disk_files'],
        $q['inode_utilization_pct']
    );
    $lines[] = sprintf(
        '  Housekeeping  : %d shards | %d orphan/tmp est. | %d locks (%d stale)',
        $q['private_shard_dirs'],
        $q['orphan_files_estimate'],
        $q['lock_files_total'],
        $q['lock_files_stale']
    );
    $lines[] = '';
    $lines[] = '--- LRU Access Window ---';
    $lines[] = sprintf(
        '  Oldest access : %s%s',
        $aw['oldest_last_accessed_iso'] ?? 'none',
        $aw['oldest_idle_sec'] !== null ? sprintf(' (idle %ds)', $aw['oldest_idle_sec']) : ''
    );
    $lines[] = sprintf(
        '  Newest access : %s%s',
        $aw['newest_last_accessed_iso'] ?? 'none',
        $aw['newest_idle_sec'] !== null ? sprintf(' (idle %ds)', $aw['newest_idle_sec']) : ''
    );
    $lines[] = '';
    $lines[] = sprintf(
        '--- Public Static Apache Bypass Cache (%d domains, %d files, %s) ---',
        $pub['domain_count'],
        $pub['total_files'],
        $formatBytes($pub['total_bytes'])
    );
    if ($pub['per_domain'] === []) {
        $lines[] = '  (no configured or cached public domains found)';
    } else {
        foreach ($pub['per_domain'] as $host => $info) {
            $flag = $info['configured']
                ? ($info['cache_public'] ? 'configured,cache_public=on' : 'configured,cache_public=off')
                : 'unconfigured_dir';
            $lines[] = sprintf(
                '  %-32s %6d files | %10s | %s',
                $host,
                $info['file_count'],
                $formatBytes($info['total_bytes']),
                $flag
            );
        }
    }

    return implode("\n", $lines) . "\n";
};

if ($isDirectEntry) {
    $args = array_slice($argv ?? [], 1);
    $summaryMode = false;
    $compactJson = false;

    foreach ($args as $arg) {
        if ($arg === '--help' || $arg === '-h') {
            echo "Usage: php php-src/bin/jobs/cache_stats.php [OPTIONS]\n\n"
                . "Read-only cache observability report for PapiHost (BLOB vs disk, quotas, LRU window, public static cache).\n\n"
                . "Options:\n"
                . "  --summary, --table     Render human-readable text report instead of JSON\n"
                . "  --compact              Emit single-line compact JSON\n"
                . "  --config=<path>        Override PAPIHOST_CONFIG_PATH for this run\n"
                . "  -h, --help             Show this help message\n";
            exit(0);
        } elseif ($arg === '--summary' || $arg === '--table') {
            $summaryMode = true;
        } elseif ($arg === '--compact') {
            $compactJson = true;
        } elseif (str_starts_with($arg, '--config=')) {
            $cfgPath = substr($arg, strlen('--config='));
            if ($cfgPath !== '') {
                putenv('PAPIHOST_CONFIG_PATH=' . $cfgPath);
            }
        }
    }

    try {
        $result = $collectStats();
        if ($summaryMode) {
            echo $renderSummary($result);
        } else {
            $flags = JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE;
            if (!$compactJson) {
                $flags |= JSON_PRETTY_PRINT;
            }
            echo json_encode($result, $flags) . "\n";
        }
        exit(0);
    } catch (\Throwable $e) {
        fwrite(STDERR, json_encode([
            'ok' => false,
            'job' => 'cache_stats',
            'error' => $e->getMessage(),
        ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) . "\n");
        exit(1);
    }
}

$injectedConfig = (isset($papihostCacheStatsConfig) && is_array($papihostCacheStatsConfig))
    ? $papihostCacheStatsConfig
    : null;

return $collectStats($injectedConfig);
