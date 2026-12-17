<?php
declare(strict_types=1);

namespace PapiHost;

final class Deployer
{
    private Security $security;
    private FileManager $fileManager;
    /** @var array<string, mixed> */
    private array $config;

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(Security $security, FileManager $fileManager, array $config)
    {
        $this->security = $security;
        $this->fileManager = $fileManager;
        $this->config = $config;
    }

    /**
     * Atomically deploys multiple files in one call with a unified rollback snapshot.
     *
     * @param array<int, array{path: string, content: string, encoding?: string}> $files
     * @return array<string, mixed>
     */
    public function deployBundle(array $files, string $label = '', bool $clearOpcache = true): array
    {
        if ($this->security->isReadOnly()) {
            throw new \RuntimeException('Agent is running in read-only mode.');
        }

        if (count($files) === 0 || count($files) > 200) {
            throw new \RuntimeException('Deploy bundle must contain between 1 and 200 files.');
        }

        // Pre-validate every path before touching disk
        $validated = [];
        foreach ($files as $item) {
            $relPath = (string) ($item['path'] ?? '');
            $content = (string) ($item['content'] ?? '');
            $isBase64 = (($item['encoding'] ?? 'utf-8') === 'base64');
            if ($relPath === '') {
                throw new \RuntimeException('Every bundle file requires a non-empty path.');
            }
            $resolved = $this->security->resolveSafePath($relPath, false);
            $validated[] = [
                'rel' => ltrim(str_replace('\\', '/', $relPath), '/'),
                'abs' => $resolved,
                'content' => $content,
                'is_base64' => $isBase64,
            ];
        }

        $snapshotId = 'rel_' . gmdate('Ymd_His') . '_' . bin2hex(random_bytes(4));
        $backupBase = rtrim((string) $this->config['backup_dir'], DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . $snapshotId;
        $this->security->ensureDirectory($backupBase . DIRECTORY_SEPARATOR . 'files');

        $backedUp = [];
        $createdNew = [];
        foreach ($validated as $entry) {
            if (is_file($entry['abs'])) {
                $dest = $backupBase . DIRECTORY_SEPARATOR . 'files' . DIRECTORY_SEPARATOR . $entry['rel'];
                $this->security->ensureDirectory(dirname($dest));
                copy($entry['abs'], $dest);
                $backedUp[] = $entry['rel'];
            } else {
                $createdNew[] = $entry['rel'];
            }
        }

        $manifest = [
            'id' => $snapshotId,
            'created_at' => gmdate('c'),
            'label' => $label !== '' ? $label : 'Bundle deployment',
            'files' => $backedUp,
            'created_files' => $createdNew,
        ];
        file_put_contents($backupBase . DIRECTORY_SEPARATOR . 'manifest.json', json_encode($manifest, JSON_PRETTY_PRINT));

        $deployed = [];
        foreach ($validated as $entry) {
            $res = $this->fileManager->writeFile($entry['rel'], $entry['content'], $entry['is_base64'], false);
            $deployed[] = $res;
        }

        $opcacheCleared = false;
        if ($clearOpcache && function_exists('opcache_reset')) {
            $opcacheCleared = @opcache_reset();
        }

        return [
            'snapshot_id' => $snapshotId,
            'label' => $manifest['label'],
            'deployed_count' => count($deployed),
            'backed_up_count' => count($backedUp),
            'opcache_cleared' => $opcacheCleared,
            'files' => $deployed,
        ];
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    public function listBackups(): array
    {
        $backupDir = rtrim((string) $this->config['backup_dir'], DIRECTORY_SEPARATOR);
        $entries = @scandir($backupDir);
        if (!is_array($entries)) {
            return [];
        }

        $snapshots = [];
        foreach ($entries as $entry) {
            if ($entry === '.' || $entry === '..') {
                continue;
            }
            $manifestPath = $backupDir . DIRECTORY_SEPARATOR . $entry . DIRECTORY_SEPARATOR . 'manifest.json';
            if (is_file($manifestPath)) {
                $data = json_decode((string) file_get_contents($manifestPath), true);
                if (is_array($data)) {
                    $snapshots[] = $data;
                }
            }
        }

        usort($snapshots, static fn(array $a, array $b): int => strcmp((string) ($b['created_at'] ?? ''), (string) ($a['created_at'] ?? '')));
        return array_slice($snapshots, 0, 50);
    }

    /**
     * @return array<string, mixed>
     */
    public function rollback(string $snapshotId): array
    {
        if ($this->security->isReadOnly()) {
            throw new \RuntimeException('Agent is running in read-only mode.');
        }

        if (!preg_match('/^[a-zA-Z0-9_-]{4,80}$/', $snapshotId)) {
            throw new \RuntimeException('Invalid snapshot identifier.');
        }

        $backupBase = rtrim((string) $this->config['backup_dir'], DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . $snapshotId;
        $manifestPath = $backupBase . DIRECTORY_SEPARATOR . 'manifest.json';
        if (!is_file($manifestPath)) {
            throw new \RuntimeException('Backup snapshot not found.');
        }

        $manifest = json_decode((string) file_get_contents($manifestPath), true);
        if (!is_array($manifest)) {
            throw new \RuntimeException('Corrupt snapshot manifest.');
        }

        $restored = [];
        foreach (($manifest['files'] ?? []) as $relPath) {
            $relStr = (string) $relPath;
            $source = $backupBase . DIRECTORY_SEPARATOR . 'files' . DIRECTORY_SEPARATOR . $relStr;
            if (is_file($source)) {
                $target = $this->security->resolveSafePath($relStr, false);
                $this->security->ensureDirectory(dirname($target));
                copy($source, $target);
                $restored[] = $relStr;
            }
        }

        if (function_exists('opcache_reset')) {
            @opcache_reset();
        }

        return [
            'snapshot_id' => $snapshotId,
            'restored_count' => count($restored),
            'restored_files' => $restored,
        ];
    }
}
