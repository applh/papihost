<?php
declare(strict_types=1);

namespace PapiHost\Cache;

/**
 * Multi-domain public front-site cache writer, resolver, and purger.
 *
 * Maps `(host, uri)` safely to `public/cache/public/{sanitizedHost}{normalizedUri}`
 * using `SafePath` so Apache 2.4 `.htaccess` can serve cached public HTML and static
 * assets at native speed while strictly blocking traversal, query strings, dotfiles,
 * symlinks, and executable script extensions (`.php`, `.phtml`, `.phar`, etc.).
 *
 * All writes use a dot-prefixed temporary file inside the target directory followed
 * by an atomic `rename()` so concurrent readers never observe partial files and
 * Apache's dotfile deny rules block direct access to in-flight temp files.
 */
final class PublicPageCache
{
    private const CONTROL_CHAR_REGEX = '/[\x00-\x1F\x7F]/';
    private const STREAM_CHUNK_BYTES = 65536; // 64 KB

    private readonly CacheConfig $config;
    private readonly string $publicCacheDir;

    /**
     * @throws CacheException If the resolved public cache base directory is invalid.
     */
    public function __construct(CacheConfig $config, ?string $publicCacheDir = null)
    {
        $this->config = $config;

        $baseDir = ($publicCacheDir !== null && trim($publicCacheDir) !== '')
            ? trim($publicCacheDir)
            : $config->publicCacheDir;

        if ($baseDir === '' || preg_match(self::CONTROL_CHAR_REGEX, $baseDir) === 1) {
            throw new CacheException('PublicPageCache base directory path is invalid.');
        }

        $trimmed = rtrim($baseDir, '/\\');
        if ($trimmed === '') {
            throw new CacheException('PublicPageCache base directory cannot resolve to an empty root path.');
        }

        $this->publicCacheDir = $trimmed;
    }

    public function config(): CacheConfig
    {
        return $this->config;
    }

    public function publicCacheDir(): string
    {
        return $this->publicCacheDir;
    }

    /**
     * Maps `(host, uri)` to its validated absolute filesystem path under
     * `public/cache/public/{sanitizedHost}{normalizedUri}` without creating files.
     *
     * @throws CacheSecurityException On unsafe host, traversal, query string, dotfile,
     *                                forbidden extension, or symlink confinement violation.
     */
    public function resolveTargetPath(string $host, string $uri): string
    {
        $safeHost = SafePath::sanitizeHost($host);
        $safeUri = SafePath::normalizePublicUri($uri);

        return $this->buildConfinedPath($safeHost, $safeUri);
    }

    /**
     * Atomically writes `$content` to `public/cache/public/{host}{normalizedUri}`.
     *
     * Auto-creates parent directories with mode `0755`, writes to a hidden temp file
     * with `LOCK_EX`, sets mode `0644`, and atomically `rename()`s into place.
     *
     * @return string The absolute path to the written cached file.
     * @throws CacheSecurityException On unsafe host, forbidden URI/extension, or symlink escape.
     * @throws CacheException On directory creation or atomic write I/O failure.
     */
    public function put(string $host, string $uri, string $content): string
    {
        $safeHost = SafePath::sanitizeHost($host);
        $safeUri = SafePath::normalizePublicUri($uri);
        [$targetPath, $parentDir] = $this->prepareTargetDirectory($safeHost, $safeUri);

        $tmpFile = $this->createTempPath($parentDir);

        $written = @file_put_contents($tmpFile, $content, LOCK_EX);
        if ($written === false || $written !== strlen($content)) {
            @unlink($tmpFile);
            throw new CacheException(sprintf("Failed to write temporary public cache file for '%s'.", $safeUri));
        }

        return $this->finalizeAtomicWrite($tmpFile, $targetPath, $safeUri);
    }

    /**
     * Atomically mirrors an existing local file into `public/cache/public/{host}{normalizedUri}`
     * using 64 KB chunked stream copying so large static assets do not spike PHP memory.
     *
     * @return string The absolute path to the written cached file.
     * @throws CacheSecurityException On unsafe host, forbidden URI/extension, symlink source, or escape.
     * @throws CacheException On read/write/rename failure.
     */
    public function putFromFile(string $host, string $uri, string $sourceFilePath): string
    {
        if (
            $sourceFilePath === ''
            || preg_match(self::CONTROL_CHAR_REGEX, $sourceFilePath) === 1
            || is_link($sourceFilePath)
            || !is_file($sourceFilePath)
            || !is_readable($sourceFilePath)
        ) {
            throw new CacheSecurityException('Public cache source file is missing, unreadable, or a symbolic link.');
        }

        $safeHost = SafePath::sanitizeHost($host);
        $safeUri = SafePath::normalizePublicUri($uri);
        [$targetPath, $parentDir] = $this->prepareTargetDirectory($safeHost, $safeUri);

        $src = @fopen($sourceFilePath, 'rb');
        if ($src === false) {
            throw new CacheException('Unable to open source file for public cache mirroring.');
        }

        $tmpFile = $this->createTempPath($parentDir);
        $dst = @fopen($tmpFile, 'wb');
        if ($dst === false) {
            @fclose($src);
            throw new CacheException(sprintf("Unable to open temporary public cache file for '%s'.", $safeUri));
        }

        $totalBytes = 0;
        $maxBytes = $this->config->maxSingleEntryBytes;

        try {
            if (!@flock($dst, LOCK_EX)) {
                throw new CacheException('Unable to lock temporary public cache file.');
            }

            while (!feof($src)) {
                $chunk = fread($src, self::STREAM_CHUNK_BYTES);
                if ($chunk === false) {
                    throw new CacheException('Failed reading source file while populating public cache.');
                }
                if ($chunk === '') {
                    break;
                }

                $chunkLen = strlen($chunk);
                $totalBytes += $chunkLen;
                if ($totalBytes > $maxBytes) {
                    throw new CacheSecurityException(
                        sprintf('Public cache file exceeds maxSingleEntryBytes (%d bytes).', $maxBytes)
                    );
                }

                $offset = 0;
                while ($offset < $chunkLen) {
                    $written = @fwrite($dst, $offset === 0 ? $chunk : substr($chunk, $offset));
                    if ($written === false || $written === 0) {
                        throw new CacheException('Failed writing chunk to temporary public cache file.');
                    }
                    $offset += $written;
                }
            }

            fflush($dst);
            @flock($dst, LOCK_UN);
        } catch (\Throwable $e) {
            @flock($dst, LOCK_UN);
            @fclose($dst);
            @fclose($src);
            @unlink($tmpFile);
            throw $e;
        }

        @fclose($dst);
        @fclose($src);

        return $this->finalizeAtomicWrite($tmpFile, $targetPath, $safeUri);
    }

    /**
     * Atomically streams an open PHP resource (such as a `ZipArchive::getStreamIndex()` handle)
     * into `public/cache/public/{host}{normalizedUri}` using 64 KB chunks, a dot-prefixed temp file
     * with `LOCK_EX`, and atomic `rename()`, enforcing a strict decompressed byte ceiling.
     *
     * Note: Does not close `$stream`; the caller retains ownership of the input resource lifecycle.
     *
     * @param resource $stream Readable PHP stream resource.
     * @return string The absolute path to the written cached file.
     * @throws CacheSecurityException On invalid stream, unsafe host/URI, symlink escape, or byte cap exceeded.
     * @throws CacheException On read/write/rename failure.
     */
    public function putFromStream(string $host, string $uri, mixed $stream, ?int $maxBytes = null): string
    {
        if (!is_resource($stream)) {
            throw new CacheSecurityException('Public cache input stream must be a valid readable resource.');
        }

        $safeHost = SafePath::sanitizeHost($host);
        $safeUri = SafePath::normalizePublicUri($uri);
        [$targetPath, $parentDir] = $this->prepareTargetDirectory($safeHost, $safeUri);

        $tmpFile = $this->createTempPath($parentDir);
        $dst = @fopen($tmpFile, 'wb');
        if ($dst === false) {
            throw new CacheException(sprintf("Unable to open temporary public cache file for '%s'.", $safeUri));
        }

        $totalBytes = 0;
        $effectiveMaxBytes = $maxBytes !== null
            ? max(1, min($this->config->maxSingleEntryBytes, $maxBytes))
            : $this->config->maxSingleEntryBytes;

        try {
            if (!@flock($dst, LOCK_EX)) {
                throw new CacheException('Unable to lock temporary public cache file.');
            }

            while (!feof($stream)) {
                $chunk = fread($stream, self::STREAM_CHUNK_BYTES);
                if ($chunk === false) {
                    throw new CacheException('Failed reading source stream while populating public cache.');
                }
                if ($chunk === '') {
                    break;
                }

                $chunkLen = strlen($chunk);
                $totalBytes += $chunkLen;
                if ($totalBytes > $effectiveMaxBytes) {
                    throw new CacheSecurityException(
                        sprintf('Public cache stream exceeds maximum allowed size (%d bytes).', $effectiveMaxBytes)
                    );
                }

                $offset = 0;
                while ($offset < $chunkLen) {
                    $written = @fwrite($dst, $offset === 0 ? $chunk : substr($chunk, $offset));
                    if ($written === false || $written === 0) {
                        throw new CacheException('Failed writing chunk to temporary public cache file.');
                    }
                    $offset += $written;
                }
            }

            fflush($dst);
            @flock($dst, LOCK_UN);
        } catch (\Throwable $e) {
            @flock($dst, LOCK_UN);
            @fclose($dst);
            @unlink($tmpFile);
            throw $e;
        }

        @fclose($dst);

        return $this->finalizeAtomicWrite($tmpFile, $targetPath, $safeUri);
    }

    /**
     * Returns the confined absolute path of a cached public file if present and readable,
     * or `null` on a cache miss.
     *
     * @throws CacheSecurityException On unsafe host/URI or if a symlink/escape is detected.
     */
    public function getFilePath(string $host, string $uri): ?string
    {
        $safeHost = SafePath::sanitizeHost($host);
        $safeUri = SafePath::normalizePublicUri($uri);
        $targetPath = $this->buildConfinedPath($safeHost, $safeUri);

        clearstatcache(true, $targetPath);
        if (is_link($targetPath)) {
            throw new CacheSecurityException('Public cache target must not be a symbolic link.');
        }

        if (!is_file($targetPath) || !is_readable($targetPath)) {
            return null;
        }

        $realBase = realpath($this->publicCacheDir);
        $realTarget = realpath($targetPath);
        if ($realBase === false || $realTarget === false) {
            return null;
        }

        $hostPrefix = rtrim($realBase, DIRECTORY_SEPARATOR)
            . DIRECTORY_SEPARATOR . $safeHost
            . DIRECTORY_SEPARATOR;

        if (!str_starts_with($realTarget, $hostPrefix)) {
            throw new CacheSecurityException('Resolved public cache file escapes its host directory.');
        }

        return $realTarget;
    }

    /**
     * Deletes a single cached file for `(host, uri)` and prunes empty parent directories
     * within that host's cache directory (never touching `public/cache/public/.htaccess`).
     *
     * @return bool True if the cached file existed and was deleted; false if it was absent.
     * @throws CacheSecurityException On unsafe host/URI or symlink confinement violation.
     */
    public function purgePath(string $host, string $uri): bool
    {
        $safeHost = SafePath::sanitizeHost($host);
        $safeUri = SafePath::normalizePublicUri($uri);
        $targetPath = $this->buildConfinedPath($safeHost, $safeUri);

        clearstatcache(true, $targetPath);
        if (!file_exists($targetPath) && !is_link($targetPath)) {
            return false;
        }

        if (is_link($targetPath)) {
            throw new CacheSecurityException('Refusing to purge symbolic link inside public cache.');
        }

        if (!is_file($targetPath)) {
            return false;
        }

        $realBase = realpath($this->publicCacheDir);
        $realTarget = realpath($targetPath);
        if ($realBase === false || $realTarget === false) {
            return false;
        }

        $realHostDir = rtrim($realBase, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . $safeHost;
        if (!str_starts_with($realTarget, $realHostDir . DIRECTORY_SEPARATOR)) {
            throw new CacheSecurityException('Public cache purge target escapes its host directory.');
        }

        if (!@unlink($realTarget)) {
            return false;
        }

        clearstatcache(true, $realTarget);
        $this->pruneEmptyDirectories(dirname($realTarget), $realHostDir);

        return true;
    }

    /**
     * Deletes all cached files for `$host` whose normalized URI matches `$prefix`
     * (for example `/blog/` purges `/blog/index.html` and every nested page under `/blog/`).
     * Never follows symbolic links or touches sibling domains.
     *
     * @return int Number of deleted cached files.
     * @throws CacheSecurityException On unsafe host/prefix or symlink confinement violation.
     */
    public function purgePrefix(string $host, string $prefix): int
    {
        $safeHost = SafePath::sanitizeHost($host);
        $trimmedPrefix = trim($prefix);
        if ($trimmedPrefix === '' || $trimmedPrefix === '/') {
            return $this->purgeDomain($safeHost);
        }

        if (str_contains($trimmedPrefix, '..') || preg_match('/[\x00-\x1F\x7F\\\\]/', $trimmedPrefix) === 1) {
            throw new CacheSecurityException('Public cache prefix contains unsafe characters or traversal sequences.');
        }

        $cleanPrefix = '/' . trim($trimmedPrefix, '/');
        // Validate prefix segments via SafePath::normalizePublicUri
        SafePath::normalizePublicUri($cleanPrefix . '/index.html');

        clearstatcache(true, $this->publicCacheDir);
        if (is_link($this->publicCacheDir)) {
            throw new CacheSecurityException('Public cache base directory must not be a symbolic link.');
        }

        $realBase = realpath($this->publicCacheDir);
        if ($realBase === false || !is_dir($realBase)) {
            return 0;
        }

        $realHostDir = rtrim($realBase, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . $safeHost;
        clearstatcache(true, $realHostDir);
        if (!file_exists($realHostDir) || is_link($realHostDir) || !is_dir($realHostDir)) {
            return 0;
        }

        $deleted = 0;
        // 1. Direct file match (e.g. /blog -> /blog.html or /blog)
        try {
            if ($this->purgePath($safeHost, $cleanPrefix)) {
                $deleted++;
            }
        } catch (CacheSecurityException) {
            // Ignore non-file prefix leaf
        }

        // 2. Directory subtree match under host cache dir
        $relSegments = explode('/', ltrim($cleanPrefix, '/'));
        $prefixDir = $realHostDir . DIRECTORY_SEPARATOR . implode(DIRECTORY_SEPARATOR, $relSegments);
        clearstatcache(true, $prefixDir);

        if (is_link($prefixDir)) {
            throw new CacheSecurityException('Refusing to purge symbolic link inside public cache.');
        }

        if (is_dir($prefixDir)) {
            $realPrefixDir = realpath($prefixDir);
            if ($realPrefixDir === false || !str_starts_with($realPrefixDir, $realHostDir . DIRECTORY_SEPARATOR)) {
                throw new CacheSecurityException('Public cache prefix target escapes host directory.');
            }
            $deleted += $this->deleteSubtreeConfined($realPrefixDir, $realHostDir);
            $this->pruneEmptyDirectories(dirname($realPrefixDir), $realHostDir);
        }

        return $deleted;
    }

    /**
     * Recursively deletes all regular files and directories inside `$dir` while strictly
     * refusing symlinks and verifying every path stays within `$realHostDir`.
     */
    private function deleteSubtreeConfined(string $dir, string $realHostDir): int
    {
        $deleted = 0;
        $entries = @scandir($dir);
        if (!is_array($entries)) {
            return 0;
        }

        foreach ($entries as $entry) {
            if ($entry === '.' || $entry === '..') {
                continue;
            }
            $child = $dir . DIRECTORY_SEPARATOR . $entry;
            clearstatcache(true, $child);
            if (is_link($child)) {
                throw new CacheSecurityException('Refusing to follow symbolic link inside public cache.');
            }
            $realChild = realpath($child);
            if ($realChild === false || !str_starts_with($realChild, $realHostDir . DIRECTORY_SEPARATOR)) {
                throw new CacheSecurityException('Public cache subtree entry escapes host directory.');
            }
            if (is_dir($realChild)) {
                $deleted += $this->deleteSubtreeConfined($realChild, $realHostDir);
                @rmdir($realChild);
            } elseif (is_file($realChild)) {
                if (@unlink($realChild)) {
                    $deleted++;
                }
            }
        }

        @rmdir($dir);
        return $deleted;
    }

    /**
     * Recursively purges every cached file and subdirectory for `$host` without following
     * symbolic links and without touching sibling domains or `public/cache/public/.htaccess`.
     *
     * @return int Number of deleted cached files.
     * @throws CacheSecurityException On invalid host or symlink confinement violation.
     */
    public function purgeDomain(string $host): int
    {
        $safeHost = SafePath::sanitizeHost($host);

        clearstatcache(true, $this->publicCacheDir);
        if (is_link($this->publicCacheDir)) {
            throw new CacheSecurityException('Public cache base directory must not be a symbolic link.');
        }

        $realBase = realpath($this->publicCacheDir);
        if ($realBase === false || !is_dir($realBase)) {
            return 0;
        }

        $domainDir = rtrim($realBase, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . $safeHost;
        clearstatcache(true, $domainDir);

        if (!file_exists($domainDir) && !is_link($domainDir)) {
            return 0;
        }

        if (is_link($domainDir)) {
            throw new CacheSecurityException('Public cache domain directory must not be a symbolic link.');
        }

        if (!is_dir($domainDir)) {
            return 0;
        }

        $realDomainDir = realpath($domainDir);
        if ($realDomainDir === false || $realDomainDir !== $domainDir) {
            throw new CacheSecurityException('Public cache domain directory failed confinement verification.');
        }

        return $this->deleteDirectoryContents($realDomainDir, true);
    }

    /**
     * Builds the target path and validates that existing ancestors contain no symlinks
     * and stay strictly confined within `$this->publicCacheDir/{$safeHost}`.
     */
    private function buildConfinedPath(string $safeHost, string $safeUri): string
    {
        // Defense-in-depth check in addition to SafePath::normalizePublicUri()
        $segments = explode('/', ltrim($safeUri, '/'));
        foreach ($segments as $segment) {
            if ($segment === '' || $segment === '.' || $segment === '..' || str_starts_with($segment, '.')) {
                throw new CacheSecurityException('Public cache URI contains an invalid or hidden segment.');
            }
            $ext = strtolower((string) pathinfo($segment, PATHINFO_EXTENSION));
            if (in_array($ext, ['php', 'phtml', 'phar'], true)) {
                throw new CacheSecurityException(sprintf("Forbidden public cache extension '.%s'.", $ext));
            }
        }

        if (is_link($this->publicCacheDir)) {
            throw new CacheSecurityException('Public cache base directory must not be a symbolic link.');
        }

        $relativeOsPath = str_replace('/', DIRECTORY_SEPARATOR, $safeUri);
        $hostDir = $this->publicCacheDir . DIRECTORY_SEPARATOR . $safeHost;
        $targetPath = $hostDir . $relativeOsPath;

        // Walk existing directory components inside $hostDir to reject symlinks before any I/O
        if (file_exists($hostDir) || is_link($hostDir)) {
            if (is_link($hostDir)) {
                throw new CacheSecurityException('Public cache host directory must not be a symbolic link.');
            }

            $cursor = $hostDir;
            $dirSegments = array_slice($segments, 0, -1);
            foreach ($dirSegments as $segment) {
                $cursor .= DIRECTORY_SEPARATOR . $segment;
                if (is_link($cursor)) {
                    throw new CacheSecurityException('Public cache subdirectory must not be a symbolic link.');
                }
            }
        }

        return $targetPath;
    }

    /**
     * Ensures base, host, and parent subdirectories exist (mode 0755) and verifies
     * realpath confinement before atomic temp-file creation.
     *
     * @return array{0: string, 1: string} `[targetPath, realParentDir]`
     */
    private function prepareTargetDirectory(string $safeHost, string $safeUri): array
    {
        $targetPath = $this->buildConfinedPath($safeHost, $safeUri);

        if (!is_dir($this->publicCacheDir)) {
            if (is_link($this->publicCacheDir)) {
                throw new CacheSecurityException('Public cache base directory must not be a symbolic link.');
            }
            if (!@mkdir($this->publicCacheDir, 0755, true) && !is_dir($this->publicCacheDir)) {
                throw new CacheException(sprintf("Failed to create public cache directory '%s'.", $this->publicCacheDir));
            }
        }

        $realBase = realpath($this->publicCacheDir);
        if ($realBase === false || !is_dir($realBase)) {
            throw new CacheException('Unable to resolve public cache base directory.');
        }

        $parentDir = dirname($targetPath);
        if (!is_dir($parentDir)) {
            if (is_link($parentDir)) {
                throw new CacheSecurityException('Public cache target directory must not be a symbolic link.');
            }
            if (!@mkdir($parentDir, 0755, true) && !is_dir($parentDir)) {
                throw new CacheException(sprintf("Failed to create public cache subdirectory '%s'.", $parentDir));
            }
        }

        $realParent = realpath($parentDir);
        $expectedHostDir = rtrim($realBase, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . $safeHost;

        if (
            $realParent === false
            || ($realParent !== $expectedHostDir && !str_starts_with($realParent, $expectedHostDir . DIRECTORY_SEPARATOR))
        ) {
            throw new CacheSecurityException('Public cache target directory escapes its host root.');
        }

        $confinedTarget = $realParent . DIRECTORY_SEPARATOR . basename($targetPath);

        clearstatcache(true, $confinedTarget);
        if (is_link($confinedTarget)) {
            throw new CacheSecurityException('Public cache target path must not be a symbolic link.');
        }
        if (is_dir($confinedTarget)) {
            throw new CacheException(sprintf("Public cache target '%s' collides with an existing directory.", $safeUri));
        }

        return [$confinedTarget, $realParent];
    }

    private function createTempPath(string $parentDir): string
    {
        try {
            $suffix = bin2hex(random_bytes(8));
        } catch (\Throwable $e) {
            throw new CacheException('Unable to generate temporary filename entropy.', 0, $e);
        }

        // Dot-prefixed temp file is automatically blocked by public/.htaccess (<FilesMatch "^\.">)
        return $parentDir . DIRECTORY_SEPARATOR . '.tmp.' . $suffix;
    }

    private function finalizeAtomicWrite(string $tmpFile, string $targetPath, string $safeUri): string
    {
        @chmod($tmpFile, 0644);

        if (!@rename($tmpFile, $targetPath)) {
            @unlink($tmpFile);
            throw new CacheException(sprintf("Failed to atomically publish public cache file for '%s'.", $safeUri));
        }

        clearstatcache(true, $targetPath);
        return $targetPath;
    }

    /**
     * Removes empty subdirectories bottom-up from `$startDir` up to and including `$stopDir`.
     */
    private function pruneEmptyDirectories(string $startDir, string $stopDir): void
    {
        $current = rtrim($startDir, DIRECTORY_SEPARATOR);
        $boundary = rtrim($stopDir, DIRECTORY_SEPARATOR);

        while ($current === $boundary || str_starts_with($current, $boundary . DIRECTORY_SEPARATOR)) {
            if (!is_dir($current) || is_link($current)) {
                break;
            }

            $entries = @scandir($current);
            if (!is_array($entries) || count($entries) > 2) {
                break;
            }

            if (!@rmdir($current)) {
                break;
            }

            if ($current === $boundary) {
                break;
            }

            $parent = dirname($current);
            if ($parent === $current) {
                break;
            }
            $current = $parent;
        }
    }

    /**
     * Recursively deletes all files and subdirectories under `$dir` without following symlinks.
     *
     * @return int Count of deleted files.
     */
    private function deleteDirectoryContents(string $dir, bool $removeSelf): int
    {
        $deleted = 0;
        $entries = @scandir($dir);
        if (!is_array($entries)) {
            return 0;
        }

        foreach ($entries as $entry) {
            if ($entry === '.' || $entry === '..') {
                continue;
            }

            $path = $dir . DIRECTORY_SEPARATOR . $entry;
            if (is_link($path)) {
                // Never recurse into a symlink; safely unlink the link entry itself
                @unlink($path);
                continue;
            }

            if (is_dir($path)) {
                $deleted += $this->deleteDirectoryContents($path, true);
            } else {
                if (@unlink($path)) {
                    $deleted++;
                }
            }
        }

        if ($removeSelf) {
            @rmdir($dir);
        }

        return $deleted;
    }
}
