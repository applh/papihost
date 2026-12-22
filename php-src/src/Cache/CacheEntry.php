<?php
declare(strict_types=1);

namespace PapiHost\Cache;

/**
 * Immutable value object representing a single row in SQLite `cache_entries`.
 *
 * Small entries (<= blob_threshold_bytes) hold binary payloads in `$blobData`
 * with `$storageMode === 'blob'`. Larger entries store relative sharded paths
 * under `storage/cache/private/` in `$diskPath` with `$storageMode === 'disk'`.
 */
final class CacheEntry
{
    public const TIER_PUBLIC = 'public';
    public const TIER_PRIVATE_ZIP = 'private_zip';

    public const STORAGE_BLOB = 'blob';
    public const STORAGE_DISK = 'disk';

    /** @var string[] */
    private const ALLOWED_TIERS = [
        self::TIER_PUBLIC,
        self::TIER_PRIVATE_ZIP,
    ];

    /** @var string[] */
    private const ALLOWED_STORAGE_MODES = [
        self::STORAGE_BLOB,
        self::STORAGE_DISK,
    ];

    public function __construct(
        public readonly string $cacheKey,
        public readonly string $tier,
        public readonly ?string $domain,
        public readonly string $sourceId,
        public readonly string $sourceHash,
        public readonly string $entryPath,
        public readonly string $storageMode,
        public readonly ?string $blobData,
        public readonly ?string $diskPath,
        public readonly string $mimeType,
        public readonly string $etag,
        public readonly int $sizeBytes,
        public readonly int $createdAt,
        public readonly int $lastAccessedAt,
        public readonly ?int $expiresAt
    ) {
        if ($this->cacheKey === '') {
            throw new CacheException('CacheEntry cacheKey must not be empty.');
        }

        if (!in_array($this->tier, self::ALLOWED_TIERS, true)) {
            throw new CacheException(sprintf("Invalid CacheEntry tier '%s'.", $this->tier));
        }

        if ($this->sourceId === '' || $this->sourceHash === '' || $this->entryPath === '') {
            throw new CacheException('CacheEntry sourceId, sourceHash, and entryPath must not be empty.');
        }

        if (!in_array($this->storageMode, self::ALLOWED_STORAGE_MODES, true)) {
            throw new CacheException(sprintf("Invalid CacheEntry storageMode '%s'.", $this->storageMode));
        }

        if ($this->storageMode === self::STORAGE_BLOB) {
            if ($this->blobData === null) {
                throw new CacheException("CacheEntry in 'blob' storage mode must provide non-null blobData.");
            }
            if ($this->diskPath !== null) {
                throw new CacheException("CacheEntry in 'blob' storage mode must have null diskPath.");
            }
        } else {
            if ($this->diskPath === null || $this->diskPath === '') {
                throw new CacheException("CacheEntry in 'disk' storage mode must provide a non-empty diskPath.");
            }
            if ($this->blobData !== null) {
                throw new CacheException("CacheEntry in 'disk' storage mode must have null blobData.");
            }
        }

        if ($this->mimeType === '' || $this->etag === '') {
            throw new CacheException('CacheEntry mimeType and etag must not be empty.');
        }

        if ($this->sizeBytes < 0) {
            throw new CacheException('CacheEntry sizeBytes must be >= 0.');
        }
    }

    /**
     * Hydrates a CacheEntry from a SQLite associative `cache_entries` row.
     *
     * @param array<string, mixed> $row
     * @throws CacheException If required columns are missing or malformed.
     */
    public static function fromRow(array $row): self
    {
        $required = [
            'cache_key',
            'tier',
            'source_id',
            'source_hash',
            'entry_path',
            'storage_mode',
            'mime_type',
            'etag',
            'size_bytes',
            'created_at',
            'last_accessed_at',
        ];

        foreach ($required as $col) {
            if (!array_key_exists($col, $row) || $row[$col] === null) {
                throw new CacheException(sprintf("Missing required cache_entries column '%s'.", $col));
            }
        }

        $storageMode = (string) $row['storage_mode'];
        $rawBlob = $row['blob_data'] ?? null;
        if (is_resource($rawBlob)) {
            $contents = stream_get_contents($rawBlob);
            $blobData = $contents === false ? '' : $contents;
        } elseif ($rawBlob === null) {
            $blobData = null;
        } else {
            $blobData = (string) $rawBlob;
        }

        $diskPath = isset($row['disk_path']) && $row['disk_path'] !== ''
            ? (string) $row['disk_path']
            : null;

        $domain = isset($row['domain']) && $row['domain'] !== ''
            ? (string) $row['domain']
            : null;

        $expiresAt = array_key_exists('expires_at', $row) && $row['expires_at'] !== null
            ? (int) $row['expires_at']
            : null;

        return new self(
            cacheKey: (string) $row['cache_key'],
            tier: (string) $row['tier'],
            domain: $domain,
            sourceId: (string) $row['source_id'],
            sourceHash: (string) $row['source_hash'],
            entryPath: (string) $row['entry_path'],
            storageMode: $storageMode,
            blobData: $storageMode === self::STORAGE_BLOB ? ($blobData ?? '') : null,
            diskPath: $storageMode === self::STORAGE_DISK ? $diskPath : null,
            mimeType: (string) $row['mime_type'],
            etag: (string) $row['etag'],
            sizeBytes: (int) $row['size_bytes'],
            createdAt: (int) $row['created_at'],
            lastAccessedAt: (int) $row['last_accessed_at'],
            expiresAt: $expiresAt
        );
    }

    public function isBlob(): bool
    {
        return $this->storageMode === self::STORAGE_BLOB;
    }

    public function isDisk(): bool
    {
        return $this->storageMode === self::STORAGE_DISK;
    }

    /**
     * Returns true when this entry has an expiration timestamp at or before `$now`.
     */
    public function isExpired(?int $now = null): bool
    {
        if ($this->expiresAt === null) {
            return false;
        }

        return $this->expiresAt <= ($now ?? time());
    }

    /**
     * Returns a new immutable CacheEntry with an updated lastAccessedAt timestamp.
     */
    public function withLastAccessedAt(int $lastAccessedAt): self
    {
        return new self(
            cacheKey: $this->cacheKey,
            tier: $this->tier,
            domain: $this->domain,
            sourceId: $this->sourceId,
            sourceHash: $this->sourceHash,
            entryPath: $this->entryPath,
            storageMode: $this->storageMode,
            blobData: $this->blobData,
            diskPath: $this->diskPath,
            mimeType: $this->mimeType,
            etag: $this->etag,
            sizeBytes: $this->sizeBytes,
            createdAt: $this->createdAt,
            lastAccessedAt: $lastAccessedAt,
            expiresAt: $this->expiresAt
        );
    }

    /**
     * Returns an associative metadata snapshot excluding raw binary blob payload.
     *
     * @return array<string, mixed>
     */
    public function toMetadataArray(): array
    {
        return [
            'cache_key' => $this->cacheKey,
            'tier' => $this->tier,
            'domain' => $this->domain,
            'source_id' => $this->sourceId,
            'source_hash' => $this->sourceHash,
            'entry_path' => $this->entryPath,
            'storage_mode' => $this->storageMode,
            'disk_path' => $this->diskPath,
            'mime_type' => $this->mimeType,
            'etag' => $this->etag,
            'size_bytes' => $this->sizeBytes,
            'created_at' => $this->createdAt,
            'last_accessed_at' => $this->lastAccessedAt,
            'expires_at' => $this->expiresAt,
        ];
    }
}
