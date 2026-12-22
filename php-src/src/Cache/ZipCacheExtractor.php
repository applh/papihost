<?php
declare(strict_types=1);

namespace PapiHost\Cache;

/**
 * Secure lazy single-entry ZIP extractor backed by CacheStore.
 *
 * Designed for IONOS shared hosting with large (~100 MB+) member workspace ZIPs:
 * - Fast path: computes versioned sourceHash (realpath + filemtime + filesize) and
 *   returns CacheStore::get($cacheKey) without ever opening ZipArchive.
 * - Miss path: acquires per-key flock() via CacheStore::withLock(), double-checks
 *   CacheStore::get(), opens ZipArchive::RDONLY, rejects POSIX symlinks and
 *   non-regular entries, streams via ZipArchive::getStream() into
 *   CacheStore::putFromStream() enforcing maxSingleEntryBytes (Zip Bomb guard),
 *   and invalidates older sourceHash entries for the same source_id.
 */
final class ZipCacheExtractor
{
    private const MEMBER_ID_REGEX = '/^[a-z0-9][a-z0-9_-]{1,47}$/D';
    private const CONTROL_CHAR_REGEX = '/[\x00-\x1F\x7F]/';
    private const MIME_TYPE_REGEX = '/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i';

    private const POSIX_TYPE_MASK = 0170000;
    private const POSIX_TYPE_REGULAR = 0100000;
    private const POSIX_TYPE_SYMLINK = 0120000;

    private const FINFO_SNIFF_BYTES = 8192;

    /**
     * Authoritative extension-to-MIME map for web assets and common workspace files.
     * Takes precedence over finfo, which commonly misidentifies .css/.js/.mjs/.svg/.woff2.
     *
     * @var array<string, string>
     */
    private const EXTENSION_MIME_MAP = [
        // Web documents & scripts
        'html' => 'text/html',
        'htm' => 'text/html',
        'xhtml' => 'application/xhtml+xml',
        'css' => 'text/css',
        'js' => 'application/javascript',
        'mjs' => 'application/javascript',
        'cjs' => 'application/javascript',
        'json' => 'application/json',
        'map' => 'application/json',
        'webmanifest' => 'application/manifest+json',
        'xml' => 'application/xml',
        'wasm' => 'application/wasm',

        // Text & structured documents
        'txt' => 'text/plain',
        'log' => 'text/plain',
        'md' => 'text/markdown',
        'markdown' => 'text/markdown',
        'csv' => 'text/csv',
        'tsv' => 'text/tab-separated-values',
        'ics' => 'text/calendar',
        'vtt' => 'text/vtt',
        'yaml' => 'application/yaml',
        'yml' => 'application/yaml',
        'pdf' => 'application/pdf',

        // Images
        'svg' => 'image/svg+xml',
        'png' => 'image/png',
        'jpg' => 'image/jpeg',
        'jpeg' => 'image/jpeg',
        'gif' => 'image/gif',
        'webp' => 'image/webp',
        'avif' => 'image/avif',
        'bmp' => 'image/bmp',
        'ico' => 'image/x-icon',
        'tif' => 'image/tiff',
        'tiff' => 'image/tiff',

        // Fonts
        'woff2' => 'font/woff2',
        'woff' => 'font/woff',
        'ttf' => 'font/ttf',
        'otf' => 'font/otf',
        'eot' => 'application/vnd.ms-fontobject',

        // Video & audio
        'mp4' => 'video/mp4',
        'm4v' => 'video/mp4',
        'webm' => 'video/webm',
        'ogv' => 'video/ogg',
        'mov' => 'video/quicktime',
        'mp3' => 'audio/mpeg',
        'wav' => 'audio/wav',
        'ogg' => 'audio/ogg',
        'oga' => 'audio/ogg',
        'm4a' => 'audio/mp4',
        'aac' => 'audio/aac',
        'flac' => 'audio/flac',
        'opus' => 'audio/opus',

        // Archives
        'zip' => 'application/zip',
        'gz' => 'application/gzip',
        'tar' => 'application/x-tar',
    ];

    private readonly CacheStore $store;
    private readonly CacheConfig $config;

    /** @var string[] */
    private readonly array $allowedRoots;

    /**
     * @param string[]|null $allowedRoots Optional list of directories ZIP paths must remain confined inside.
     *                                    Defaults to `[CacheConfig::$workspacesDir]`.
     * @throws CacheException If `$allowedRoots` contains invalid entries.
     */
    public function __construct(CacheStore $store, ?CacheConfig $config = null, ?array $allowedRoots = null)
    {
        $this->store = $store;
        $this->config = $config ?? $store->config();

        $roots = $allowedRoots ?? [$this->config->workspacesDir];
        $validatedRoots = [];
        foreach ($roots as $root) {
            if (!is_string($root)) {
                throw new CacheException('Allowed ZIP root directories must be strings.');
            }
            $trimmed = rtrim(trim($root), '/\\');
            if ($trimmed === '' || preg_match(self::CONTROL_CHAR_REGEX, $trimmed) === 1) {
                throw new CacheException('Allowed ZIP root directory path is invalid.');
            }
            $validatedRoots[] = $trimmed;
        }

        if ($validatedRoots === []) {
            throw new CacheException('ZipCacheExtractor requires at least one allowed root directory.');
        }

        $this->allowedRoots = $validatedRoots;
    }

    public function store(): CacheStore
    {
        return $this->store;
    }

    public function config(): CacheConfig
    {
        return $this->config;
    }

    /**
     * Fetches a single entry from a member's `storage/workspaces/<member_id>/vfs/workspace.zip`
     * archive matching PapiHost\WorkspaceManager conventions.
     *
     * @throws CacheSecurityException On invalid member ID, Zip Slip, symlink, or Zip Bomb violation.
     * @throws CacheNotFoundException If the workspace ZIP or requested entry does not exist.
     * @throws CacheException On I/O, ZipArchive, or storage errors.
     */
    public function fetchWorkspaceEntry(string $memberId, string $entryPath, ?string $domain = null): CacheEntry
    {
        $cleanMemberId = self::sanitizeMemberId($memberId);
        $zipPath = rtrim($this->config->workspacesDir, '/\\')
            . DIRECTORY_SEPARATOR . $cleanMemberId
            . DIRECTORY_SEPARATOR . 'vfs'
            . DIRECTORY_SEPARATOR . 'workspace.zip';

        return $this->fetchZipEntry(
            $zipPath,
            'workspace:' . $cleanMemberId,
            $entryPath,
            $domain
        );
    }

    /**
     * Fetches a single entry from a confined ZIP archive using versioned cache keys.
     *
     * @throws CacheSecurityException On path escape, Zip Slip, symlink, or Zip Bomb violation.
     * @throws CacheNotFoundException If the ZIP archive or requested entry does not exist.
     * @throws CacheException On I/O, ZipArchive, or storage errors.
     */
    public function fetchZipEntry(
        string $zipPath,
        string $sourceId,
        string $entryPath,
        ?string $domain = null
    ): CacheEntry {
        $normalizedEntry = SafePath::normalizeZipEntry($entryPath);
        $cleanSourceId = self::validateSourceId($sourceId);
        $cleanDomain = ($domain !== null && $domain !== '') ? SafePath::sanitizeHost($domain) : null;

        $realZipPath = $this->resolveConfinedZipPath($zipPath);
        $sourceHash = self::computeSourceHash($realZipPath);
        $cacheKey = self::buildCacheKey($cleanSourceId, $sourceHash, $normalizedEntry);

        // Fast path: return cached entry without opening ZipArchive
        $cached = $this->store->get($cacheKey);
        if ($cached !== null) {
            return $cached;
        }

        // Miss path: serialize concurrent extractors per cache key
        /** @var CacheEntry $entry */
        $entry = $this->store->withLock(
            $cacheKey,
            function () use ($cacheKey, $realZipPath, $cleanSourceId, $sourceHash, $normalizedEntry, $cleanDomain): CacheEntry {
                // Double-checked cache lookup after acquiring exclusive lock
                $warm = $this->store->get($cacheKey);
                if ($warm !== null) {
                    return $warm;
                }

                $extracted = $this->extractAndStoreEntry(
                    $cacheKey,
                    $realZipPath,
                    $cleanSourceId,
                    $sourceHash,
                    $normalizedEntry,
                    $cleanDomain
                );

                // Proactively evict older source_hash versions for this source_id
                $this->store->invalidateBySource($cleanSourceId, $sourceHash);

                return $extracted;
            }
        );

        return $entry;
    }

    /**
     * Computes a deterministic version hash for an existing ZIP archive from its
     * canonical path, modification timestamp, and file size.
     *
     * @throws CacheException If the archive cannot be stat'd.
     */
    public static function computeSourceHash(string $realZipPath): string
    {
        clearstatcache(true, $realZipPath);
        $mtime = @filemtime($realZipPath);
        $size = @filesize($realZipPath);

        if ($mtime === false || $size === false) {
            throw new CacheException(sprintf("Unable to stat ZIP archive '%s'.", basename($realZipPath)));
        }

        return hash('sha256', $realZipPath . '|' . $mtime . '|' . $size);
    }

    /**
     * Builds the versioned SHA-256 cache key for a private ZIP archive entry.
     */
    public static function buildCacheKey(string $sourceId, string $sourceHash, string $normalizedEntryPath): string
    {
        return hash(
            'sha256',
            CacheEntry::TIER_PRIVATE_ZIP . '|' . $sourceId . '|' . $sourceHash . '|' . $normalizedEntryPath
        );
    }

    /**
     * Detects an accurate MIME type using the web-asset extension map first,
     * falling back to PHP's finfo extension against raw sample bytes or a disk file.
     */
    public static function detectMimeType(
        string $entryPath,
        ?string $sampleBytes = null,
        ?string $filePath = null
    ): string {
        $mapped = self::mimeFromExtension($entryPath);
        if ($mapped !== null) {
            return $mapped;
        }

        if (class_exists(\finfo::class)) {
            $finfo = new \finfo(FILEINFO_MIME_TYPE);
            $detected = false;

            if ($sampleBytes !== null) {
                $slice = strlen($sampleBytes) > self::FINFO_SNIFF_BYTES
                    ? substr($sampleBytes, 0, self::FINFO_SNIFF_BYTES)
                    : $sampleBytes;
                $detected = @$finfo->buffer($slice);
            } elseif ($filePath !== null && is_file($filePath) && is_readable($filePath)) {
                $detected = @$finfo->file($filePath);
            }

            if (is_string($detected)) {
                $clean = self::sanitizeDetectedMime($detected);
                if ($clean !== null) {
                    return $clean;
                }
            }
        }

        return 'application/octet-stream';
    }

    /**
     * Extracts a single entry lazily from `$realZipPath` via `ZipArchive::getStream()`,
     * validates security constraints, stores it via `CacheStore::putFromStream()`,
     * and refines unknown MIME types via `finfo` without buffering large streams.
     */
    private function extractAndStoreEntry(
        string $cacheKey,
        string $realZipPath,
        string $sourceId,
        string $sourceHash,
        string $normalizedEntry,
        ?string $domain
    ): CacheEntry {
        if (!class_exists(\ZipArchive::class)) {
            throw new CacheException('The PHP zip extension (ZipArchive) is required for ZipCacheExtractor.');
        }

        $zip = new \ZipArchive();
        $openResult = $zip->open($realZipPath, \ZipArchive::RDONLY);
        if ($openResult !== true) {
            throw new CacheException(
                sprintf(
                    "Unable to open ZIP archive '%s' in read-only mode (code %d).",
                    basename($realZipPath),
                    is_int($openResult) ? $openResult : -1
                )
            );
        }

        $extensionMime = self::mimeFromExtension($normalizedEntry);
        $initialMime = $extensionMime ?? 'application/octet-stream';

        try {
            $index = $zip->locateName($normalizedEntry);
            if ($index === false) {
                throw new CacheNotFoundException(
                    sprintf("ZIP entry '%s' not found in archive.", $normalizedEntry)
                );
            }

            $stat = $zip->statIndex($index);
            if (!is_array($stat)) {
                throw new CacheNotFoundException(
                    sprintf("Unable to inspect metadata for ZIP entry '%s'.", $normalizedEntry)
                );
            }

            $rawName = (string) ($stat['name'] ?? '');
            if (str_ends_with(str_replace('\\', '/', $rawName), '/')) {
                throw new CacheNotFoundException(
                    sprintf("ZIP entry '%s' is a directory, not a regular file.", $normalizedEntry)
                );
            }

            // Defense-in-depth: ensure the archive's stored name matches our normalized safe path
            if (SafePath::normalizeZipEntry($rawName) !== $normalizedEntry) {
                throw new CacheSecurityException(
                    sprintf("ZIP entry name mismatch detected for '%s'.", $normalizedEntry)
                );
            }

            // Reject POSIX symlinks and non-regular file types stored in external attributes
            $opsys = 0;
            $attr = 0;
            if ($zip->getExternalAttributesIndex($index, $opsys, $attr)) {
                $posixMode = ($attr >> 16) & self::POSIX_TYPE_MASK;
                if ($posixMode === self::POSIX_TYPE_SYMLINK) {
                    throw new CacheSecurityException(
                        sprintf("Symbolic link ZIP entry '%s' is not allowed.", $normalizedEntry)
                    );
                }
                if ($posixMode !== 0 && $posixMode !== self::POSIX_TYPE_REGULAR) {
                    throw new CacheSecurityException(
                        sprintf("Non-regular ZIP entry '%s' (POSIX mode 0%o) is not allowed.", $normalizedEntry, $posixMode)
                    );
                }
            }

            // Early reject if header already declares size > maxSingleEntryBytes
            // (streaming byte counter inside CacheStore::putFromStream() still enforces
            // the true decompressed byte ceiling against forged/crafted headers)
            $reportedSize = (int) ($stat['size'] ?? 0);
            if ($reportedSize < 0) {
                throw new CacheSecurityException(
                    sprintf("ZIP entry '%s' reported an invalid negative size.", $normalizedEntry)
                );
            }
            if ($reportedSize > $this->config->maxSingleEntryBytes) {
                throw new CacheSecurityException(
                    sprintf(
                        "ZIP entry '%s' exceeds maximum allowed entry size (%d bytes).",
                        $normalizedEntry,
                        $this->config->maxSingleEntryBytes
                    )
                );
            }

            // Prefer index-bound getStreamIndex() (PHP 8.2+) so the extracted stream is strictly
            // bound to the exact central-directory index validated above (defeats duplicate-name smuggling).
            $stream = method_exists($zip, 'getStreamIndex')
                ? $zip->getStreamIndex($index)
                : $zip->getStream($normalizedEntry);
            if (!is_resource($stream)) {
                throw new CacheException(
                    sprintf("Unable to open stream for ZIP entry '%s'.", $normalizedEntry)
                );
            }

            try {
                $entry = $this->store->putFromStream(
                    $cacheKey,
                    [
                        'tier' => CacheEntry::TIER_PRIVATE_ZIP,
                        'domain' => $domain,
                        'source_id' => $sourceId,
                        'source_hash' => $sourceHash,
                        'entry_path' => $normalizedEntry,
                        'mime_type' => $initialMime,
                        'expires_at' => null,
                    ],
                    $stream,
                    $this->config->maxSingleEntryBytes
                );
            } finally {
                @fclose($stream);
            }
        } finally {
            $zip->close();
        }

        // Fallback to finfo when extension was unknown, without buffering large streams
        if ($extensionMime === null && $entry->sizeBytes > 0) {
            $refinedMime = $entry->isBlob()
                ? self::detectMimeType($normalizedEntry, $entry->blobData, null)
                : self::detectMimeType($normalizedEntry, null, $this->store->resolveAbsoluteDiskPath($entry));

            if ($refinedMime !== $entry->mimeType) {
                $entry = $this->updateStoredMimeType($entry, $refinedMime);
            }
        }

        return $entry;
    }

    /**
     * Updates the persisted `mime_type` column when `finfo` refines an unknown extension.
     */
    private function updateStoredMimeType(CacheEntry $entry, string $mimeType): CacheEntry
    {
        try {
            $stmt = $this->store->pdo()->prepare(
                'UPDATE cache_entries SET mime_type = :mime_type WHERE cache_key = :cache_key'
            );
            $stmt->bindValue(':mime_type', $mimeType, \PDO::PARAM_STR);
            $stmt->bindValue(':cache_key', $entry->cacheKey, \PDO::PARAM_STR);
            $stmt->execute();
        } catch (\PDOException) {
            // Keep extracted entry usable even if metadata refinement hits transient contention
            return $entry;
        }

        return new CacheEntry(
            cacheKey: $entry->cacheKey,
            tier: $entry->tier,
            domain: $entry->domain,
            sourceId: $entry->sourceId,
            sourceHash: $entry->sourceHash,
            entryPath: $entry->entryPath,
            storageMode: $entry->storageMode,
            blobData: $entry->blobData,
            diskPath: $entry->diskPath,
            mimeType: $mimeType,
            etag: $entry->etag,
            sizeBytes: $entry->sizeBytes,
            createdAt: $entry->createdAt,
            lastAccessedAt: $entry->lastAccessedAt,
            expiresAt: $entry->expiresAt
        );
    }

    /**
     * Resolves `$zipPath` via `realpath()` and strictly confines it within `$allowedRoots`.
     *
     * @throws CacheSecurityException On traversal, symlinks, or root escape.
     * @throws CacheNotFoundException If the ZIP file does not exist inside an allowed root.
     * @throws CacheException If the file exists but cannot be read.
     */
    private function resolveConfinedZipPath(string $zipPath): string
    {
        $trimmed = trim($zipPath);
        if ($trimmed === '' || str_contains($trimmed, "\0") || preg_match(self::CONTROL_CHAR_REGEX, $trimmed) === 1) {
            throw new CacheSecurityException('ZIP path is empty or contains invalid control characters.');
        }

        if (is_link($trimmed)) {
            throw new CacheSecurityException('ZIP archive path must not be a symbolic link.');
        }

        $resolvedRoots = [];
        foreach ($this->allowedRoots as $root) {
            $realRoot = realpath($root);
            if ($realRoot !== false && is_dir($realRoot)) {
                $resolvedRoots[] = rtrim($realRoot, DIRECTORY_SEPARATOR);
            }
        }

        $realZip = realpath($trimmed);
        if ($realZip === false) {
            // Reject explicit traversal attempts as security violations even when target is missing
            if (preg_match('#(?:^|[/\\\\])\.\.(?:[/\\\\]|$)#', $trimmed) === 1) {
                throw new CacheSecurityException('ZIP archive path traversal is not permitted.');
            }

            if ($resolvedRoots !== [] && !$this->isDeepestAncestorConfined($trimmed, $resolvedRoots)) {
                throw new CacheSecurityException('ZIP archive path escapes allowed root directories.');
            }

            throw new CacheNotFoundException('ZIP archive does not exist.');
        }

        if ($resolvedRoots === []) {
            throw new CacheSecurityException('No allowed ZIP root directories exist on disk.');
        }

        if (!$this->isPathConfined($realZip, $resolvedRoots)) {
            throw new CacheSecurityException('ZIP archive path escapes allowed root directories.');
        }

        // Defense-in-depth: reject intermediate symlinks inside an allowed root
        // (prevents cross-member symlink redirection such as ada-dev/vfs -> bob-dev/vfs)
        $this->assertNoSymlinkSegmentsWithinRoots($trimmed, $resolvedRoots);

        if (!is_file($realZip)) {
            throw new CacheNotFoundException('Resolved ZIP path is not a regular file.');
        }

        if (!is_readable($realZip)) {
            throw new CacheException('ZIP archive is not readable.');
        }

        return $realZip;
    }

    /**
     * Rejects any symbolic link component inside an allowed root along `$candidatePath`.
     *
     * @param string[] $resolvedRoots
     * @throws CacheSecurityException
     */
    private function assertNoSymlinkSegmentsWithinRoots(string $candidatePath, array $resolvedRoots): void
    {
        $normalizedCandidate = str_replace(['/', '\\'], DIRECTORY_SEPARATOR, $candidatePath);

        foreach ($this->allowedRoots as $rawRoot) {
            $realRoot = realpath($rawRoot);
            if ($realRoot === false || !in_array(rtrim($realRoot, DIRECTORY_SEPARATOR), $resolvedRoots, true)) {
                continue;
            }

            $prefixes = array_unique([
                rtrim(str_replace(['/', '\\'], DIRECTORY_SEPARATOR, $rawRoot), DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR,
                rtrim($realRoot, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR,
            ]);

            foreach ($prefixes as $prefix) {
                if (!str_starts_with($normalizedCandidate, $prefix)) {
                    continue;
                }

                $relative = substr($normalizedCandidate, strlen($prefix));
                $segments = array_values(array_filter(
                    explode(DIRECTORY_SEPARATOR, $relative),
                    static fn(string $seg): bool => $seg !== '' && $seg !== '.'
                ));

                $cursor = rtrim($prefix, DIRECTORY_SEPARATOR);
                foreach ($segments as $segment) {
                    if ($segment === '..') {
                        throw new CacheSecurityException('ZIP archive path traversal is not permitted.');
                    }
                    $cursor .= DIRECTORY_SEPARATOR . $segment;
                    if (is_link($cursor)) {
                        throw new CacheSecurityException('ZIP archive path must not traverse symbolic links.');
                    }
                }

                return;
            }
        }
    }

    /**
     * @param string[] $resolvedRoots
     */
    private function isPathConfined(string $realPath, array $resolvedRoots): bool
    {
        foreach ($resolvedRoots as $realRoot) {
            $prefix = $realRoot . DIRECTORY_SEPARATOR;
            if (str_starts_with($realPath, $prefix)) {
                return true;
            }
        }

        return false;
    }

    /**
     * Checks whether the deepest existing ancestor of a missing path stays within `$resolvedRoots`.
     *
     * @param string[] $resolvedRoots
     */
    private function isDeepestAncestorConfined(string $candidatePath, array $resolvedRoots): bool
    {
        $probe = $candidatePath;
        while (!file_exists($probe)) {
            $parent = dirname($probe);
            if ($parent === $probe) {
                return false;
            }
            $probe = $parent;
        }

        $realAncestor = realpath($probe);
        if ($realAncestor === false) {
            return false;
        }

        foreach ($resolvedRoots as $realRoot) {
            if ($realAncestor === $realRoot || str_starts_with($realAncestor, $realRoot . DIRECTORY_SEPARATOR)) {
                return true;
            }
        }

        return false;
    }

    private static function sanitizeMemberId(string $memberId): string
    {
        $cleanId = strtolower(trim($memberId));
        if (preg_match(self::MEMBER_ID_REGEX, $cleanId) !== 1) {
            throw new CacheSecurityException('Invalid workspace member ID.');
        }

        return $cleanId;
    }

    private static function validateSourceId(string $sourceId): string
    {
        $trimmed = trim($sourceId);
        if ($trimmed === '' || preg_match(self::CONTROL_CHAR_REGEX, $trimmed) === 1) {
            throw new CacheSecurityException('ZIP sourceId must be a non-empty string without control characters.');
        }

        return $trimmed;
    }

    private static function mimeFromExtension(string $entryPath): ?string
    {
        $ext = strtolower((string) pathinfo($entryPath, PATHINFO_EXTENSION));
        if ($ext === '') {
            return null;
        }

        return self::EXTENSION_MIME_MAP[$ext] ?? null;
    }

    private static function sanitizeDetectedMime(string $rawMime): ?string
    {
        $primary = strtolower(trim(explode(';', $rawMime, 2)[0]));
        if (
            $primary === ''
            || $primary === 'inode/x-empty'
            || $primary === 'application/x-empty'
            || preg_match(self::CONTROL_CHAR_REGEX, $primary) === 1
            || preg_match(self::MIME_TYPE_REGEX, $primary) !== 1
        ) {
            return null;
        }

        return $primary;
    }
}
