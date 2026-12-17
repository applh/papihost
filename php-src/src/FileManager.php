<?php
declare(strict_types=1);

namespace PapiHost;

final class FileManager
{
    private Security $security;
    /** @var array<string, mixed> */
    private array $config;

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(Security $security, array $config)
    {
        $this->security = $security;
        $this->config = $config;
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    public function listDirectory(string $relativePath = '', bool $recursive = false, int $maxDepth = 2): array
    {
        $target = $this->security->resolveSafePath($relativePath, true);
        if (!is_dir($target)) {
            throw new \RuntimeException('Requested path is not a directory.');
        }

        $root = $this->security->getSiteRoot();
        $results = [];
        $this->scanDir($target, $root, $recursive, $maxDepth, 0, $results);

        usort($results, static function (array $a, array $b): int {
            if ($a['type'] !== $b['type']) {
                return $a['type'] === 'dir' ? -1 : 1;
            }
            return strcmp((string) $a['path'], (string) $b['path']);
        });

        return $results;
    }

    /**
     * @param array<int, array<string, mixed>> $results
     */
    private function scanDir(string $dir, string $root, bool $recursive, int $maxDepth, int $depth, array &$results): void
    {
        $entries = @scandir($dir);
        if (!is_array($entries)) {
            return;
        }

        foreach ($entries as $entry) {
            if ($entry === '.' || $entry === '..') {
                continue;
            }
            if (in_array(strtolower($entry), ['config.php', '.env', '.htpasswd', '.papihost-data', '.papihost-backups'], true)) {
                continue;
            }

            $fullPath = $dir . DIRECTORY_SEPARATOR . $entry;
            if (is_link($fullPath)) {
                continue;
            }

            $rel = ltrim(str_replace('\\', '/', substr($fullPath, strlen($root))), '/');
            $isDir = is_dir($fullPath);

            $results[] = [
                'name' => $entry,
                'path' => $rel,
                'type' => $isDir ? 'dir' : 'file',
                'size' => $isDir ? 0 : (int) (@filesize($fullPath) ?: 0),
                'mtime' => gmdate('c', (int) (@filemtime($fullPath) ?: time())),
                'perms' => substr(sprintf('%o', @fileperms($fullPath) ?: 0), -4),
            ];

            if ($recursive && $isDir && $depth < $maxDepth && count($results) < 500) {
                $this->scanDir($fullPath, $root, true, $maxDepth, $depth + 1, $results);
            }
        }
    }

    /**
     * @return array<string, mixed>
     */
    public function readFile(string $relativePath): array
    {
        $target = $this->security->resolveSafePath($relativePath, true);
        if (!is_file($target)) {
            throw new \RuntimeException('Requested path is not a file.');
        }

        $maxBytes = (int) ($this->config['max_file_bytes'] ?? 5 * 1024 * 1024);
        $size = (int) (@filesize($target) ?: 0);
        if ($size > $maxBytes) {
            throw new \RuntimeException('File exceeds configured max_file_bytes limit.');
        }

        $bytes = file_get_contents($target);
        if ($bytes === false) {
            throw new \RuntimeException('Unable to read file.');
        }

        $isBinary = str_contains($bytes, "\0");
        return [
            'path' => ltrim(str_replace('\\', '/', $relativePath), '/'),
            'size' => $size,
            'sha256' => hash('sha256', $bytes),
            'mtime' => gmdate('c', (int) (@filemtime($target) ?: time())),
            'encoding' => $isBinary ? 'base64' : 'utf-8',
            'content' => $isBinary ? base64_encode($bytes) : $bytes,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function writeFile(string $relativePath, string $content, bool $isBase64 = false, bool $createBackup = true): array
    {
        if ($this->security->isReadOnly()) {
            throw new \RuntimeException('Agent is running in read-only mode.');
        }

        $bytes = $isBase64 ? base64_decode($content, true) : $content;
        if ($bytes === false) {
            throw new \RuntimeException('Invalid base64 file content.');
        }

        $maxBytes = (int) ($this->config['max_file_bytes'] ?? 5 * 1024 * 1024);
        if (strlen($bytes) > $maxBytes) {
            throw new \RuntimeException('File exceeds configured max_file_bytes limit.');
        }

        $target = $this->security->resolveSafePath($relativePath, false);
        $parent = dirname($target);
        if (!is_dir($parent)) {
            mkdir($parent, 0755, true);
        }

        $backupId = null;
        if ($createBackup && is_file($target)) {
            $backupId = $this->backupSingleFile($relativePath, $target);
        }

        $tmpFile = $target . '.papihost.tmp.' . bin2hex(random_bytes(6));
        if (file_put_contents($tmpFile, $bytes, LOCK_EX) === false) {
            throw new \RuntimeException('Failed to write temporary file.');
        }

        if (!rename($tmpFile, $target)) {
            @unlink($tmpFile);
            throw new \RuntimeException('Failed to atomically replace target file.');
        }

        if (function_exists('opcache_invalidate') && str_ends_with(strtolower($target), '.php')) {
            @opcache_invalidate($target, true);
        }

        return [
            'path' => ltrim(str_replace('\\', '/', $relativePath), '/'),
            'size' => strlen($bytes),
            'sha256' => hash('sha256', $bytes),
            'backup_id' => $backupId,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function deletePath(string $relativePath, bool $recursive = false): array
    {
        if ($this->security->isReadOnly()) {
            throw new \RuntimeException('Agent is running in read-only mode.');
        }

        $target = $this->security->resolveSafePath($relativePath, true);
        if ($target === $this->security->getSiteRoot()) {
            throw new \RuntimeException('Cannot delete site root directory.');
        }

        $backupId = null;
        if (is_file($target)) {
            $backupId = $this->backupSingleFile($relativePath, $target);
            if (!unlink($target)) {
                throw new \RuntimeException('Failed to delete file.');
            }
            return ['deleted' => $relativePath, 'type' => 'file', 'backup_id' => $backupId];
        }

        if (is_dir($target)) {
            if ($recursive) {
                $this->deleteDirectoryRecursive($target);
            } else {
                if (!@rmdir($target)) {
                    throw new \RuntimeException('Directory is not empty. Set recursive=true to remove.');
                }
            }
            return ['deleted' => $relativePath, 'type' => 'dir', 'backup_id' => null];
        }

        throw new \RuntimeException('Target path could not be removed.');
    }

    public function makeDirectory(string $relativePath): array
    {
        if ($this->security->isReadOnly()) {
            throw new \RuntimeException('Agent is running in read-only mode.');
        }

        $target = $this->security->resolveSafePath($relativePath, false);
        if (!is_dir($target) && !mkdir($target, 0755, true)) {
            throw new \RuntimeException('Failed to create directory.');
        }
        return ['created' => ltrim(str_replace('\\', '/', $relativePath), '/')];
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    public function searchFiles(string $query, string $basePath = '', int $maxResults = 40): array
    {
        $query = trim($query);
        if ($query === '') {
            return [];
        }

        $entries = $this->listDirectory($basePath, true, 4);
        $matches = [];
        $needle = strtolower($query);

        foreach ($entries as $entry) {
            if ($entry['type'] !== 'file') {
                continue;
            }
            if (str_contains(strtolower((string) $entry['path']), $needle)) {
                $matches[] = ['path' => $entry['path'], 'match' => 'filename', 'size' => $entry['size']];
            } elseif ((int) $entry['size'] < 262144) {
                try {
                    $file = $this->readFile((string) $entry['path']);
                    if ($file['encoding'] === 'utf-8' && stripos((string) $file['content'], $query) !== false) {
                        $matches[] = ['path' => $entry['path'], 'match' => 'content', 'size' => $entry['size']];
                    }
                } catch (\Throwable) {
                    // Ignore unreadable files
                }
            }

            if (count($matches) >= $maxResults) {
                break;
            }
        }

        return $matches;
    }

    private function backupSingleFile(string $relativePath, string $fullPath): string
    {
        $snapshotId = 'file_' . gmdate('Ymd_His') . '_' . bin2hex(random_bytes(4));
        $backupBase = rtrim((string) $this->config['backup_dir'], DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . $snapshotId;
        $cleanRel = ltrim(str_replace('\\', '/', $relativePath), '/');
        $dest = $backupBase . DIRECTORY_SEPARATOR . 'files' . DIRECTORY_SEPARATOR . $cleanRel;

        $this->security->ensureDirectory(dirname($dest));
        copy($fullPath, $dest);

        $manifest = [
            'id' => $snapshotId,
            'created_at' => gmdate('c'),
            'label' => 'Auto-backup before modifying ' . $cleanRel,
            'files' => [$cleanRel],
        ];
        file_put_contents($backupBase . DIRECTORY_SEPARATOR . 'manifest.json', json_encode($manifest, JSON_PRETTY_PRINT));

        return $snapshotId;
    }

    private function deleteDirectoryRecursive(string $dir): void
    {
        $items = scandir($dir);
        if (!is_array($items)) {
            return;
        }
        foreach ($items as $item) {
            if ($item === '.' || $item === '..') {
                continue;
            }
            $path = $dir . DIRECTORY_SEPARATOR . $item;
            if (is_dir($path) && !is_link($path)) {
                $this->deleteDirectoryRecursive($path);
            } else {
                @unlink($path);
            }
        }
        @rmdir($dir);
    }
}
