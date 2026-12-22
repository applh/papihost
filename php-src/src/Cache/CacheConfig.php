<?php
declare(strict_types=1);

namespace PapiHost\Cache;

/**
 * Immutable typed configuration for the PapiHost two-tier PHP cache subsystem.
 *
 * Resolves default paths from bootstrap constants (PAPIHOST_STORAGE_DIR,
 * PAPIHOST_PUBLIC_DIR, PAPIHOST_CONFIG_DIR) and applies IONOS shared-hosting
 * safe defaults.
 */
final class CacheConfig
{
    public const DEFAULT_SQLITE_JOURNAL_MODE = 'DELETE';
    public const DEFAULT_BLOB_THRESHOLD_BYTES = 65536;          // 64 KB
    public const DEFAULT_MAX_DISK_BYTES = 524288000;            // 500 MB
    public const DEFAULT_MAX_DISK_FILES = 10000;                // Inode guard
    public const DEFAULT_MAX_SINGLE_ENTRY_BYTES = 157286400;    // 150 MB
    public const DEFAULT_TOUCH_THROTTLE_SEC = 300;              // 5 minutes
    public const DEFAULT_PROBABILISTIC_GC_PERCENT = 1;
    public const DEFAULT_PUBLIC_DEFAULT_TTL_SEC = 3600;
    public const DEFAULT_PRIVATE_CACHE_CONTROL = 'private, no-cache, must-revalidate';

    /** @var string[] */
    private const ALLOWED_JOURNAL_MODES = ['DELETE', 'WAL'];

    public readonly bool $enabled;
    public readonly string $storageDir;
    public readonly string $publicCacheDir;
    public readonly string $domainsCacheFile;
    public readonly string $workspacesDir;
    public readonly bool $publicBypassEnabled;
    public readonly string $sqliteJournalMode;
    public readonly int $blobThresholdBytes;
    public readonly int $maxDiskBytes;
    public readonly int $maxDiskFiles;
    public readonly int $maxSingleEntryBytes;
    public readonly int $touchThrottleSec;
    public readonly int $probabilisticGcPercent;
    public readonly int $publicDefaultTtlSec;
    public readonly string $privateCacheControl;

    /** @var array<string, mixed> */
    public readonly array $domains;

    /**
     * Accepts either the full PapiHost $config array (containing optional 'cache'
     * and 'domains' keys) or a standalone cache configuration array.
     *
     * @param array<string, mixed> $config
     * @throws CacheException If configuration values are invalid.
     */
    public function __construct(array $config = [])
    {
        $cache = isset($config['cache']) && is_array($config['cache'])
            ? $config['cache']
            : $config;

        $baseStorageDir = defined('PAPIHOST_STORAGE_DIR')
            ? (string) PAPIHOST_STORAGE_DIR
            : dirname(__DIR__, 2) . DIRECTORY_SEPARATOR . 'storage';

        $basePublicDir = defined('PAPIHOST_PUBLIC_DIR')
            ? (string) PAPIHOST_PUBLIC_DIR
            : dirname(__DIR__, 2) . DIRECTORY_SEPARATOR . 'public';

        $baseConfigDir = defined('PAPIHOST_CONFIG_DIR')
            ? (string) PAPIHOST_CONFIG_DIR
            : dirname(__DIR__, 2) . DIRECTORY_SEPARATOR . 'config';

        $this->enabled = (bool) ($cache['enabled'] ?? true);

        $defaultStorageDir = rtrim($baseStorageDir, '/\\') . DIRECTORY_SEPARATOR . 'cache';
        $this->storageDir = self::resolveNonEmptyPath(
            $cache['storage_dir'] ?? null,
            $defaultStorageDir,
            'storage_dir'
        );

        $defaultPublicCacheDir = rtrim($basePublicDir, '/\\')
            . DIRECTORY_SEPARATOR . 'cache'
            . DIRECTORY_SEPARATOR . 'public';
        $this->publicCacheDir = self::resolveNonEmptyPath(
            $cache['public_cache_dir'] ?? null,
            $defaultPublicCacheDir,
            'public_cache_dir'
        );

        $defaultDomainsCacheFile = rtrim($baseConfigDir, '/\\') . DIRECTORY_SEPARATOR . 'domains.cache.php';
        $this->domainsCacheFile = self::resolveNonEmptyPath(
            $cache['domains_cache_file'] ?? null,
            $defaultDomainsCacheFile,
            'domains_cache_file'
        );

        $defaultWorkspacesDir = rtrim($baseStorageDir, '/\\') . DIRECTORY_SEPARATOR . 'workspaces';
        $this->workspacesDir = self::resolveNonEmptyPath(
            $cache['workspaces_dir'] ?? ($config['workspaces_dir'] ?? null),
            $defaultWorkspacesDir,
            'workspaces_dir'
        );

        $this->publicBypassEnabled = (bool) ($cache['public_bypass_enabled'] ?? true);

        $journalMode = strtoupper(trim((string) ($cache['sqlite_journal_mode'] ?? self::DEFAULT_SQLITE_JOURNAL_MODE)));
        if (!in_array($journalMode, self::ALLOWED_JOURNAL_MODES, true)) {
            throw new CacheException(
                sprintf(
                    "Invalid cache sqlite_journal_mode '%s'. Allowed values: %s.",
                    $journalMode,
                    implode(', ', self::ALLOWED_JOURNAL_MODES)
                )
            );
        }
        $this->sqliteJournalMode = $journalMode;

        $this->blobThresholdBytes = self::resolveBoundedInt(
            $cache['blob_threshold_bytes'] ?? null,
            self::DEFAULT_BLOB_THRESHOLD_BYTES,
            0,
            null,
            'blob_threshold_bytes'
        );

        $this->maxDiskBytes = self::resolveBoundedInt(
            $cache['max_disk_bytes'] ?? null,
            self::DEFAULT_MAX_DISK_BYTES,
            1024,
            null,
            'max_disk_bytes'
        );

        $this->maxDiskFiles = self::resolveBoundedInt(
            $cache['max_disk_files'] ?? null,
            self::DEFAULT_MAX_DISK_FILES,
            1,
            null,
            'max_disk_files'
        );

        $this->maxSingleEntryBytes = self::resolveBoundedInt(
            $cache['max_single_entry_bytes'] ?? null,
            self::DEFAULT_MAX_SINGLE_ENTRY_BYTES,
            1,
            null,
            'max_single_entry_bytes'
        );

        $this->touchThrottleSec = self::resolveBoundedInt(
            $cache['touch_throttle_sec'] ?? null,
            self::DEFAULT_TOUCH_THROTTLE_SEC,
            0,
            null,
            'touch_throttle_sec'
        );

        $this->probabilisticGcPercent = self::resolveBoundedInt(
            $cache['probabilistic_gc_percent'] ?? null,
            self::DEFAULT_PROBABILISTIC_GC_PERCENT,
            0,
            100,
            'probabilistic_gc_percent'
        );

        $this->publicDefaultTtlSec = self::resolveBoundedInt(
            $cache['public_default_ttl_sec'] ?? null,
            self::DEFAULT_PUBLIC_DEFAULT_TTL_SEC,
            0,
            null,
            'public_default_ttl_sec'
        );

        $privateCc = trim((string) ($cache['private_cache_control'] ?? self::DEFAULT_PRIVATE_CACHE_CONTROL));
        if ($privateCc === '' || preg_match('/[\x00-\x1F\x7F]/', $privateCc) === 1) {
            throw new CacheException('Invalid private_cache_control header value.');
        }
        $this->privateCacheControl = $privateCc;

        $domains = $config['domains'] ?? ($cache['domains'] ?? []);
        if (!is_array($domains)) {
            throw new CacheException('Cache domains configuration must be an array.');
        }
        $this->domains = $domains;
    }

    /**
     * Convenience factory matching PapiHost $config array conventions.
     *
     * @param array<string, mixed> $config
     */
    public static function fromArray(array $config = []): self
    {
        return new self($config);
    }

    public function sqlitePath(): string
    {
        return $this->storageDir . DIRECTORY_SEPARATOR . 'index.sqlite';
    }

    public function locksDir(): string
    {
        return $this->storageDir . DIRECTORY_SEPARATOR . 'locks';
    }

    public function privateDir(): string
    {
        return $this->storageDir . DIRECTORY_SEPARATOR . 'private';
    }

    public function domainsCachePath(): string
    {
        return $this->domainsCacheFile;
    }

    /**
     * Returns a plain associative snapshot of the resolved cache configuration.
     *
     * @return array<string, mixed>
     */
    public function toArray(): array
    {
        return [
            'enabled' => $this->enabled,
            'storage_dir' => $this->storageDir,
            'public_cache_dir' => $this->publicCacheDir,
            'domains_cache_file' => $this->domainsCacheFile,
            'workspaces_dir' => $this->workspacesDir,
            'public_bypass_enabled' => $this->publicBypassEnabled,
            'sqlite_journal_mode' => $this->sqliteJournalMode,
            'blob_threshold_bytes' => $this->blobThresholdBytes,
            'max_disk_bytes' => $this->maxDiskBytes,
            'max_disk_files' => $this->maxDiskFiles,
            'max_single_entry_bytes' => $this->maxSingleEntryBytes,
            'touch_throttle_sec' => $this->touchThrottleSec,
            'probabilistic_gc_percent' => $this->probabilisticGcPercent,
            'public_default_ttl_sec' => $this->publicDefaultTtlSec,
            'private_cache_control' => $this->privateCacheControl,
        ];
    }

    private static function resolveNonEmptyPath(mixed $value, string $default, string $key): string
    {
        if ($value === null || $value === '') {
            $path = $default;
        } elseif (is_string($value)) {
            $path = trim($value);
        } else {
            throw new CacheException(sprintf("Cache config '%s' must be a string path.", $key));
        }

        if ($path === '' || preg_match('/[\x00-\x1F\x7F]/', $path) === 1) {
            throw new CacheException(sprintf("Cache config '%s' contains an invalid path.", $key));
        }

        $trimmed = rtrim($path, '/\\');
        if ($trimmed === '') {
            throw new CacheException(sprintf("Cache config '%s' cannot resolve to an empty root path.", $key));
        }

        return $trimmed;
    }

    private static function resolveBoundedInt(
        mixed $value,
        int $default,
        int $min,
        ?int $max,
        string $key
    ): int {
        if ($value === null) {
            return $default;
        }

        if (is_bool($value) || (!is_int($value) && !(is_string($value) && preg_match('/^-?\d+$/', trim($value)) === 1))) {
            throw new CacheException(sprintf("Cache config '%s' must be an integer.", $key));
        }

        $intVal = (int) $value;
        if ($intVal < $min || ($max !== null && $intVal > $max)) {
            $bounds = $max !== null ? sprintf('[%d..%d]', $min, $max) : sprintf('>= %d', $min);
            throw new CacheException(sprintf("Cache config '%s' must be %s, got %d.", $key, $bounds, $intVal));
        }

        return $intVal;
    }
}
