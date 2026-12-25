<?php
declare(strict_types=1);

namespace PapiHost\Core;

/**
 * Confinement-checked directory resolution and atomic file persistence helper.
 *
 * Prevents directory traversal and symlink escapes across private storage trees
 * (`storage/domains/`, `storage/data/`, etc.) and writes files via exclusive-locked
 * temp files + atomic `rename()`.
 */
final class AtomicFileStore
{
    private const CONTROL_CHAR_REGEX = '/[\x00-\x1F\x7F]/';

    private function __construct()
    {
    }

    /**
     * Ensures `$baseDir` and each relative subdirectory segment exist without symlinks
     * and remain strictly confined inside the realpath of `$baseDir`.
     *
     * @param string[] $segments Relative subdirectory segments (e.g. `[$safeHost, 'forms']`).
     */
    public static function ensureConfinedDir(string $baseDir, array $segments = [], int $dirMode = 0750): string
    {
        $trimmedBase = rtrim(trim($baseDir), '/\\');
        if ($trimmedBase === '' || preg_match(self::CONTROL_CHAR_REGEX, $trimmedBase) === 1) {
            throw new \InvalidArgumentException('Invalid storage base directory.');
        }

        if (!is_dir($trimmedBase)) {
            if (is_link($trimmedBase)) {
                throw new \RuntimeException('Storage base directory must not be a symbolic link.');
            }
            if (!@mkdir($trimmedBase, $dirMode, true) && !is_dir($trimmedBase)) {
                throw new \RuntimeException('Failed to create private storage directory.');
            }
        }

        $realBase = realpath($trimmedBase);
        if ($realBase === false || !is_dir($realBase) || is_link($trimmedBase)) {
            throw new \RuntimeException('Invalid private storage directory.');
        }
        $realBase = rtrim($realBase, DIRECTORY_SEPARATOR);

        $current = $realBase;
        foreach ($segments as $segment) {
            $clean = trim($segment);
            if (
                $clean === ''
                || $clean === '.'
                || $clean === '..'
                || str_contains($clean, '/')
                || str_contains($clean, '\\')
                || preg_match(self::CONTROL_CHAR_REGEX, $clean) === 1
            ) {
                throw new \InvalidArgumentException('Invalid storage subdirectory segment.');
            }

            $next = $current . DIRECTORY_SEPARATOR . $clean;
            if (!is_dir($next)) {
                if (is_link($next)) {
                    throw new \RuntimeException('Storage path must not be a symbolic link.');
                }
                if (!@mkdir($next, $dirMode, true) && !is_dir($next)) {
                    throw new \RuntimeException(sprintf("Failed to create storage directory '%s'.", $clean));
                }
            }

            $realNext = realpath($next);
            if ($realNext === false || is_link($next) || !str_starts_with($realNext, $realBase . DIRECTORY_SEPARATOR)) {
                throw new \RuntimeException('Storage directory failed confinement verification.');
            }

            $current = $realNext;
        }

        return $current;
    }

    /**
     * Resolves an existing regular file strictly confined inside `$baseDir/<subDir>/`.
     * Rejects symlinks, unreadable paths, and escapes outside the host subdirectory.
     */
    public static function resolveConfinedFile(
        string $baseDir,
        string $subDir,
        ?string $explicitPath,
        string $defaultFilename
    ): ?string {
        $realBase = realpath($baseDir);
        if ($realBase === false || !is_dir($realBase) || is_link($baseDir)) {
            return null;
        }
        $realBase = rtrim($realBase, DIRECTORY_SEPARATOR);

        $candidate = is_string($explicitPath) && trim($explicitPath) !== ''
            ? trim($explicitPath)
            : ($realBase . DIRECTORY_SEPARATOR . $subDir . DIRECTORY_SEPARATOR . $defaultFilename);

        clearstatcache(true, $candidate);
        if (is_link($candidate) || !is_file($candidate) || !is_readable($candidate)) {
            return null;
        }

        $realFile = realpath($candidate);
        $expectedPrefix = $realBase . DIRECTORY_SEPARATOR . $subDir . DIRECTORY_SEPARATOR;
        if ($realFile === false || !str_starts_with($realFile, $expectedPrefix)) {
            return null;
        }

        return $realFile;
    }

    /**
     * Atomically writes `$content` to `$directory/$filename` using a locked temp file + rename.
     */
    public static function writeAtomic(
        string $directory,
        string $filename,
        string $content,
        int $fileMode = 0640
    ): string {
        $cleanDir = rtrim($directory, '/\\');
        $cleanName = trim($filename);
        if (
            $cleanName === ''
            || $cleanName === '.'
            || $cleanName === '..'
            || str_contains($cleanName, '/')
            || str_contains($cleanName, '\\')
            || preg_match(self::CONTROL_CHAR_REGEX, $cleanName) === 1
        ) {
            throw new \InvalidArgumentException('Invalid target filename for atomic write.');
        }

        $targetPath = $cleanDir . DIRECTORY_SEPARATOR . $cleanName;
        if (is_link($targetPath)) {
            throw new \RuntimeException('Target file must not be a symbolic link.');
        }

        $tmpPath = $cleanDir . DIRECTORY_SEPARATOR . '.' . $cleanName . '.' . bin2hex(random_bytes(8)) . '.tmp';
        $expectedSize = strlen($content);
        $written = @file_put_contents($tmpPath, $content, LOCK_EX);
        if ($written === false || $written !== $expectedSize) {
            @unlink($tmpPath);
            throw new \RuntimeException(sprintf("Failed to write temporary file for '%s'.", $cleanName));
        }

        @chmod($tmpPath, $fileMode);
        if (!@rename($tmpPath, $targetPath)) {
            @unlink($tmpPath);
            throw new \RuntimeException(sprintf("Failed to atomically publish '%s'.", $cleanName));
        }

        clearstatcache(true, $targetPath);
        return $targetPath;
    }
}
