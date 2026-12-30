<?php
declare(strict_types=1);

namespace PapiHost;

use ZipArchive;

final class Deployer
{
    private const DEFAULT_MAX_ZIP_BYTES = 52428800; // 50 MB compressed archive
    private const DEFAULT_MAX_UNCOMPRESSED_BYTES = 157286400; // 150 MB extracted total
    private const DEFAULT_MAX_SINGLE_FILE_BYTES = 20971520; // 20 MB single file
    private const DEFAULT_MAX_ZIP_FILES = 3000;
    private const MAX_STAGE_CHUNKS = 200;
    private const STAGED_TTL_SECONDS = 3600;
    private const MAX_URL_REDIRECTS = 5;

    /** @var string[] */
    private const DEFAULT_ALLOWED_ZIP_HOSTS = [
        'github.com',
        'codeload.github.com',
        'objects.githubusercontent.com',
        'release-assets.githubusercontent.com',
        'gitlab.com',
    ];

    /** @var string[] */
    private const ALLOWED_AGENT_EXACT_PATHS = [
        'bootstrap.php',
        'README.md',
        'public/index.php',
        'public/.htaccess',
        'public/cache/public/.htaccess',
        'config/config.example.php',
        'config/.htaccess',
        'storage/.htaccess',
    ];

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
            'type' => 'bundle',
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
     * Stages a base64 chunk of a large project release ZIP archive outside public/
     * for subsequent full-project upgrade via deployZip().
     *
     * @param array<string, mixed> $params
     * @return array<string, mixed>
     */
    public function stageZipChunk(array $params): array
    {
        if ($this->security->isReadOnly()) {
            throw new \RuntimeException('Agent is running in read-only mode.');
        }

        if (!class_exists(ZipArchive::class)) {
            throw new \RuntimeException('PHP zip extension (ZipArchive) is required for ZIP release upgrades.');
        }

        $chunkIndex = (int) ($params['chunk_index'] ?? -1);
        $totalChunks = (int) ($params['total_chunks'] ?? 0);
        $chunkBase64 = (string) ($params['chunk_base64'] ?? '');
        $expectedSha256 = strtolower(trim((string) ($params['sha256'] ?? '')));

        if ($totalChunks < 1 || $totalChunks > self::MAX_STAGE_CHUNKS) {
            throw new \InvalidArgumentException(
                sprintf('total_chunks must be between 1 and %d.', self::MAX_STAGE_CHUNKS)
            );
        }

        if ($chunkIndex < 0 || $chunkIndex >= $totalChunks) {
            throw new \InvalidArgumentException('chunk_index must be between 0 and total_chunks - 1.');
        }

        if ($chunkBase64 === '') {
            throw new \InvalidArgumentException('chunk_base64 cannot be empty.');
        }

        $chunkBytes = base64_decode($chunkBase64, true);
        if (!is_string($chunkBytes) || strlen($chunkBytes) === 0) {
            throw new \InvalidArgumentException('Invalid base64 chunk payload.');
        }

        $stageDir = $this->getUploadsStageDir();
        $this->pruneStaleStagedUploads($stageDir);

        $rawUploadId = trim((string) ($params['upload_id'] ?? ''));
        if ($chunkIndex === 0 && $rawUploadId === '') {
            $uploadId = 'up_' . bin2hex(random_bytes(8));
        } else {
            $uploadId = $this->validateUploadId($rawUploadId);
        }

        $zipPath = $stageDir . DIRECTORY_SEPARATOR . $uploadId . '.zip';
        $metaPath = $stageDir . DIRECTORY_SEPARATOR . $uploadId . '.json';

        if ($chunkIndex === 0) {
            $meta = [
                'upload_id' => $uploadId,
                'total_chunks' => $totalChunks,
                'next_chunk' => 0,
                'received_bytes' => 0,
                'complete' => false,
                'created_at' => gmdate('c'),
                'updated_at' => gmdate('c'),
            ];
            if (is_file($zipPath)) {
                @unlink($zipPath);
            }
        } else {
            if (!is_file($metaPath) || !is_file($zipPath)) {
                throw new \InvalidArgumentException('Staged upload not found. Start from chunk_index 0.');
            }
            $decoded = json_decode((string) file_get_contents($metaPath), true);
            if (!is_array($decoded)) {
                throw new \RuntimeException('Corrupt staged upload metadata.');
            }
            $meta = $decoded;
            if ((int) ($meta['total_chunks'] ?? 0) !== $totalChunks) {
                throw new \InvalidArgumentException('total_chunks does not match initial chunk.');
            }
            if ((int) ($meta['next_chunk'] ?? -1) !== $chunkIndex) {
                throw new \InvalidArgumentException(
                    sprintf('Out-of-order chunk: expected chunk_index %d, received %d.', (int) ($meta['next_chunk'] ?? 0), $chunkIndex)
                );
            }
        }

        $maxZipBytes = $this->maxZipBytes();
        $newTotalBytes = (int) $meta['received_bytes'] + strlen($chunkBytes);
        if ($newTotalBytes > $maxZipBytes) {
            @unlink($zipPath);
            @unlink($metaPath);
            throw new \InvalidArgumentException(
                sprintf('Uploaded ZIP archive exceeds maximum allowed size (%d MB).', intdiv($maxZipBytes, 1048576))
            );
        }

        $flags = $chunkIndex === 0 ? LOCK_EX : (FILE_APPEND | LOCK_EX);
        if (@file_put_contents($zipPath, $chunkBytes, $flags) === false) {
            throw new \RuntimeException('Failed to write staged ZIP chunk.');
        }

        $complete = ($chunkIndex + 1) === $totalChunks;
        $actualSha256 = $complete ? (string) hash_file('sha256', $zipPath) : null;

        if ($complete && $expectedSha256 !== '') {
            if (!preg_match('/^[a-f0-9]{64}$/', $expectedSha256)) {
                throw new \InvalidArgumentException('Expected sha256 must be a 64-character hex digest.');
            }
            if (!hash_equals($expectedSha256, (string) $actualSha256)) {
                @unlink($zipPath);
                @unlink($metaPath);
                throw new \InvalidArgumentException('Staged ZIP SHA-256 checksum mismatch.');
            }
        }

        $meta['next_chunk'] = $chunkIndex + 1;
        $meta['received_bytes'] = $newTotalBytes;
        $meta['complete'] = $complete;
        $meta['sha256'] = $actualSha256;
        $meta['updated_at'] = gmdate('c');
        file_put_contents($metaPath, (string) json_encode($meta, JSON_PRETTY_PRINT));

        return [
            'upload_id' => $uploadId,
            'chunk_index' => $chunkIndex,
            'total_chunks' => $totalChunks,
            'received_bytes' => $newTotalBytes,
            'complete' => $complete,
            'sha256' => $actualSha256,
        ];
    }

    /**
     * Downloads a release ZIP archive directly from an allowlisted HTTPS URL
     * (with SSRF IP checks, redirect validation, streaming size cap, and optional SHA-256 check)
     * and runs the full-project upgrade pipeline.
     *
     * @param array<string, mixed> $params
     * @return array<string, mixed>
     */
    public function deployZipFromUrl(array $params): array
    {
        if ($this->security->isReadOnly()) {
            throw new \RuntimeException('Agent is running in read-only mode.');
        }

        if (!class_exists(ZipArchive::class)) {
            throw new \RuntimeException('PHP zip extension (ZipArchive) is required for ZIP release upgrades.');
        }

        $url = trim((string) ($params['url'] ?? ''));
        if ($url === '') {
            throw new \InvalidArgumentException('A release archive HTTPS "url" is required.');
        }

        $expectedSha256 = strtolower(trim((string) ($params['sha256'] ?? '')));
        if ($expectedSha256 !== '' && !preg_match('/^[a-f0-9]{64}$/', $expectedSha256)) {
            throw new \InvalidArgumentException('Optional sha256 must be a 64-character hex digest.');
        }

        $stageDir = $this->getUploadsStageDir();
        $this->pruneStaleStagedUploads($stageDir);

        $uploadId = 'up_' . bin2hex(random_bytes(8));
        $zipPath = $stageDir . DIRECTORY_SEPARATOR . $uploadId . '.zip';
        $metaPath = $stageDir . DIRECTORY_SEPARATOR . $uploadId . '.json';

        try {
            $downloadInfo = $this->downloadSafeReleaseZip($url, $zipPath);
            $actualSha256 = (string) hash_file('sha256', $zipPath);

            if ($expectedSha256 !== '' && !hash_equals($expectedSha256, $actualSha256)) {
                throw new \InvalidArgumentException(
                    sprintf('Downloaded ZIP SHA-256 mismatch (expected %s, got %s).', $expectedSha256, $actualSha256)
                );
            }

            $meta = [
                'upload_id' => $uploadId,
                'source_url' => $downloadInfo['final_url'],
                'total_chunks' => 1,
                'next_chunk' => 1,
                'received_bytes' => $downloadInfo['bytes'],
                'complete' => true,
                'sha256' => $actualSha256,
                'created_at' => gmdate('c'),
                'updated_at' => gmdate('c'),
            ];
            file_put_contents($metaPath, (string) json_encode($meta, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));

            $forward = $params;
            unset($forward['url'], $forward['zip_base64']);
            $forward['upload_id'] = $uploadId;
            $forward['source_url'] = $downloadInfo['final_url'];

            $result = $this->deployZip($forward);
            $result['source_url'] = $downloadInfo['final_url'];
            $result['upload_id'] = !empty($params['dry_run']) ? $uploadId : null;
            return $result;
        } catch (\Throwable $e) {
            if (is_file($zipPath)) {
                @unlink($zipPath);
            }
            if (is_file($metaPath)) {
                @unlink($metaPath);
            }
            throw $e;
        }
    }

    /**
     * Upgrades the entire project codebase inside site_root from an uploaded ZIP archive.
     *
     * Supports:
     * - Inline base64 ZIP (`zip_base64`) or pre-staged multi-chunk archive (`upload_id`)
     * - Full replacement (`mode = 'replace'`, default) or overlay (`mode = 'merge'`)
     * - Automatic single top-level directory stripping (`strip_root = true`, default)
     * - Preserved relative paths (`preserve_paths`, e.g. uploads, media, .well-known)
     * - Dry-run diff preview (`dry_run = true`) before mutating disk
     * - Optional `.maintenance` lock file during extraction (`maintenance_mode`)
     * - Optional post-upgrade HTTP smoke check (`health_check_url`) with automatic rollback (`auto_rollback`)
     * - Full pre-upgrade rollback snapshot + OPcache reset
     *
     * @param array<string, mixed> $params
     * @return array<string, mixed>
     */
    public function deployZip(array $params): array
    {
        if ($this->security->isReadOnly()) {
            throw new \RuntimeException('Agent is running in read-only mode.');
        }

        if (!class_exists(ZipArchive::class)) {
            throw new \RuntimeException('PHP zip extension (ZipArchive) is required for ZIP release upgrades.');
        }

        $mode = strtolower(trim((string) ($params['mode'] ?? 'replace')));
        if (!in_array($mode, ['replace', 'merge'], true)) {
            throw new \InvalidArgumentException('Upgrade mode must be "replace" or "merge".');
        }

        $version = $this->sanitizeLabel((string) ($params['version'] ?? ''), 64);
        $label = $this->sanitizeLabel((string) ($params['label'] ?? ''), 120);
        if ($label === '') {
            $label = $version !== '' ? ('ZIP upgrade ' . $version) : 'Full project ZIP upgrade';
        }

        $stripRoot = array_key_exists('strip_root', $params) ? (bool) $params['strip_root'] : true;
        $dryRun = (bool) ($params['dry_run'] ?? false);
        $clearOpcache = array_key_exists('clear_opcache', $params) ? (bool) $params['clear_opcache'] : true;
        $maintenanceMode = (bool) ($params['maintenance_mode'] ?? false);
        $healthCheckUrl = trim((string) ($params['health_check_url'] ?? ''));
        $autoRollback = array_key_exists('auto_rollback', $params) ? (bool) $params['auto_rollback'] : true;
        $expectedHealthStatus = max(200, min(399, (int) ($params['health_check_expected_status'] ?? 200)));
        $sourceUrl = trim((string) ($params['source_url'] ?? ''));
        $preservePaths = $this->parsePreservePaths($params['preserve_paths'] ?? []);

        if ($healthCheckUrl !== '') {
            $this->validatePublicHttpsUrl($healthCheckUrl, null, 'health_check_url');
        }

        $stageDir = $this->getUploadsStageDir();
        $this->pruneStaleStagedUploads($stageDir);

        $uploadId = trim((string) ($params['upload_id'] ?? ''));
        $zipBase64 = (string) ($params['zip_base64'] ?? '');

        $zipPath = '';
        $stagedMetaPath = '';
        $cleanupInlineTmp = false;

        if ($uploadId !== '') {
            $validId = $this->validateUploadId($uploadId);
            $zipPath = $stageDir . DIRECTORY_SEPARATOR . $validId . '.zip';
            $stagedMetaPath = $stageDir . DIRECTORY_SEPARATOR . $validId . '.json';
            if (!is_file($zipPath) || !is_file($stagedMetaPath)) {
                throw new \InvalidArgumentException('Staged upload_id not found or expired.');
            }
            $meta = json_decode((string) file_get_contents($stagedMetaPath), true);
            if (!is_array($meta) || empty($meta['complete'])) {
                throw new \InvalidArgumentException('Staged ZIP upload is not complete yet.');
            }
        } elseif ($zipBase64 !== '') {
            $rawZip = base64_decode($zipBase64, true);
            if (!is_string($rawZip) || strlen($rawZip) < 22) {
                throw new \InvalidArgumentException('Invalid base64 ZIP archive payload.');
            }
            if (strlen($rawZip) > $this->maxZipBytes()) {
                throw new \InvalidArgumentException(
                    sprintf('ZIP archive exceeds maximum allowed size (%d MB).', intdiv($this->maxZipBytes(), 1048576))
                );
            }
            $zipPath = $stageDir . DIRECTORY_SEPARATOR . 'inline_' . bin2hex(random_bytes(8)) . '.zip';
            if (@file_put_contents($zipPath, $rawZip) === false) {
                throw new \RuntimeException('Could not stage ZIP archive for inspection.');
            }
            $cleanupInlineTmp = true;
        } else {
            throw new \InvalidArgumentException('Provide either "zip_base64" or a completed "upload_id".');
        }

        try {
            $archiveSha256 = (string) hash_file('sha256', $zipPath);
            $archiveBytes = (int) filesize($zipPath);
            $parsed = $this->inspectAndValidateReleaseZip($zipPath, $stripRoot);

            $entries = $parsed['entries'];
            $strippedRoot = $parsed['stripped_root'];
            $totalUncompressedBytes = $parsed['uncompressed_bytes'];

            $siteRoot = $this->security->getSiteRoot();
            $existingFiles = $this->scanSiteRootFiles($siteRoot);
            $existingSet = array_fill_keys($existingFiles, true);

            $toCreate = [];
            $toUpdate = [];
            $skippedProtected = [];
            $preservedMatches = [];
            $deployPlan = [];

            foreach ($entries as $item) {
                $relPath = $item['rel'];

                if ($this->isPreservedPath($relPath, $preservePaths)) {
                    $preservedMatches[] = $relPath;
                    continue;
                }

                if ($this->isProtectedUpgradeTarget($relPath, $siteRoot)) {
                    $skippedProtected[] = $relPath;
                    continue;
                }

                // Final safety check through Security::resolveSafePath
                try {
                    $absTarget = $this->security->resolveSafePath($relPath, false);
                } catch (\RuntimeException $e) {
                    $skippedProtected[] = $relPath;
                    continue;
                }

                $isFirstOccurrence = !isset($deployPlan[$relPath]);
                $deployPlan[$relPath] = [
                    'index' => $item['index'],
                    'rel' => $relPath,
                    'abs' => $absTarget,
                    'size' => $item['size'],
                ];

                if ($isFirstOccurrence) {
                    if (isset($existingSet[$relPath])) {
                        $toUpdate[] = $relPath;
                    } else {
                        $toCreate[] = $relPath;
                    }
                }
            }

            if (count($deployPlan) === 0) {
                throw new \InvalidArgumentException('No deployable project files were found in the ZIP archive.');
            }

            $toDelete = [];
            if ($mode === 'replace') {
                foreach ($existingFiles as $existingRel) {
                    if (isset($deployPlan[$existingRel])) {
                        continue;
                    }
                    if ($existingRel === '.maintenance') {
                        continue;
                    }
                    if ($this->isPreservedPath($existingRel, $preservePaths)) {
                        $preservedMatches[] = $existingRel;
                        continue;
                    }
                    if ($this->isProtectedUpgradeTarget($existingRel, $siteRoot)) {
                        $skippedProtected[] = $existingRel;
                        continue;
                    }
                    $toDelete[] = $existingRel;
                }
            }

            sort($toCreate);
            sort($toUpdate);
            sort($toDelete);
            $preservedMatches = array_values(array_unique($preservedMatches));
            $skippedProtected = array_values(array_unique($skippedProtected));
            sort($preservedMatches);
            sort($skippedProtected);

            if ($dryRun) {
                return [
                    'dry_run' => true,
                    'mode' => $mode,
                    'version' => $version !== '' ? $version : null,
                    'label' => $label,
                    'archive_sha256' => $archiveSha256,
                    'archive_bytes' => $archiveBytes,
                    'uncompressed_bytes' => $totalUncompressedBytes,
                    'stripped_root' => $strippedRoot,
                    'file_count' => count($deployPlan),
                    'to_create_count' => count($toCreate),
                    'to_update_count' => count($toUpdate),
                    'to_delete_count' => count($toDelete),
                    'preserved_count' => count($preservedMatches),
                    'skipped_protected_count' => count($skippedProtected),
                    'to_create' => array_slice($toCreate, 0, 150),
                    'to_update' => array_slice($toUpdate, 0, 150),
                    'to_delete' => array_slice($toDelete, 0, 150),
                    'preserved' => array_slice($preservedMatches, 0, 100),
                    'skipped_protected' => array_slice($skippedProtected, 0, 100),
                ];
            }

            // 1. Create full pre-upgrade rollback snapshot (covers overwritten + removed files)
            $snapshotId = 'zip_' . gmdate('Ymd_His') . '_' . bin2hex(random_bytes(4));
            $backupBase = rtrim((string) $this->config['backup_dir'], DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . $snapshotId;
            $backupFilesRoot = $backupBase . DIRECTORY_SEPARATOR . 'files';
            $this->security->ensureDirectory($backupFilesRoot);

            $backedUp = [];
            $filesToSnapshot = array_values(array_unique(array_merge($toUpdate, $toDelete)));
            foreach ($filesToSnapshot as $relPath) {
                $srcAbs = $siteRoot . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $relPath);
                if (is_file($srcAbs) && !is_link($srcAbs)) {
                    $destAbs = $backupFilesRoot . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $relPath);
                    $this->security->ensureDirectory(dirname($destAbs));
                    if (!@copy($srcAbs, $destAbs)) {
                        throw new \RuntimeException('Failed to snapshot existing file before upgrade: ' . $relPath);
                    }
                    $backedUp[] = $relPath;
                }
            }

            $manifest = [
                'id' => $snapshotId,
                'type' => 'zip_upgrade',
                'version' => $version !== '' ? $version : null,
                'mode' => $mode,
                'created_at' => gmdate('c'),
                'label' => $label,
                'archive_sha256' => $archiveSha256,
                'source_url' => $sourceUrl !== '' ? $sourceUrl : null,
                'stripped_root' => $strippedRoot,
                'preserve_paths' => $preservePaths,
                'files' => $backedUp,
                'created_files' => $toCreate,
                'removed_files' => $toDelete,
            ];
            file_put_contents(
                $backupBase . DIRECTORY_SEPARATOR . 'manifest.json',
                (string) json_encode($manifest, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES)
            );

            // Optional maintenance flag during file replacement
            $maintenanceFile = $siteRoot . DIRECTORY_SEPARATOR . '.maintenance';
            $maintenanceCreated = false;
            if ($maintenanceMode && !is_file($maintenanceFile)) {
                $flagPayload = json_encode([
                    'started_at' => gmdate('c'),
                    'version' => $version !== '' ? $version : null,
                    'label' => $label,
                ], JSON_UNESCAPED_SLASHES);
                if (@file_put_contents($maintenanceFile, is_string($flagPayload) ? $flagPayload : '1', LOCK_EX) !== false) {
                    $maintenanceCreated = true;
                }
            }

            $writtenCount = 0;
            $deletedCount = 0;
            $opcacheCleared = false;

            try {
                // 2. Write all new and updated files atomically from the validated ZIP archive
                $zip = new ZipArchive();
                if ($zip->open($zipPath) !== true) {
                    throw new \RuntimeException('Could not re-open validated ZIP archive for extraction.');
                }

                $actualExtractedBytes = 0;
                $maxSingle = $this->maxSingleFileBytes();
                $maxUncompressed = $this->maxUncompressedBytes();
                try {
                    foreach ($deployPlan as $planItem) {
                        $bytes = $zip->getFromIndex($planItem['index']);
                        if (!is_string($bytes)) {
                            throw new \RuntimeException('Failed reading ZIP entry during upgrade: ' . $planItem['rel']);
                        }
                        $byteLen = strlen($bytes);
                        if ($byteLen > $maxSingle) {
                            throw new \RuntimeException('Extracted entry exceeds maximum single-file size: ' . $planItem['rel']);
                        }
                        $actualExtractedBytes += $byteLen;
                        if ($actualExtractedBytes > $maxUncompressed) {
                            throw new \RuntimeException('Extracted archive exceeds maximum uncompressed size limit.');
                        }
                        $targetAbs = $planItem['abs'];
                        $targetDir = dirname($targetAbs);
                        $this->security->ensureDirectory($targetDir);

                        $tmpOut = $targetDir . DIRECTORY_SEPARATOR . '.papihost_up_' . bin2hex(random_bytes(6));
                        if (@file_put_contents($tmpOut, $bytes) === false) {
                            throw new \RuntimeException('Failed writing temporary upgrade file for: ' . $planItem['rel']);
                        }
                        if (!@rename($tmpOut, $targetAbs)) {
                            @unlink($tmpOut);
                            throw new \RuntimeException('Failed replacing target file during upgrade: ' . $planItem['rel']);
                        }
                        $writtenCount++;
                    }
                } finally {
                    $zip->close();
                }

                // 3. In full-replacement mode, delete obsolete files and prune empty directories
                foreach ($toDelete as $relPath) {
                    $targetAbs = $siteRoot . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $relPath);
                    if (is_file($targetAbs) && !is_link($targetAbs)) {
                        if (@unlink($targetAbs)) {
                            $deletedCount++;
                            $this->pruneEmptyParentDirs(dirname($targetAbs), $siteRoot);
                        }
                    }
                }

                // 4. Clear OPcache so PHP executes the new release immediately
                if ($clearOpcache && function_exists('opcache_reset')) {
                    $opcacheCleared = @opcache_reset();
                }
            } finally {
                if ($maintenanceCreated && is_file($maintenanceFile)) {
                    @unlink($maintenanceFile);
                }
            }

            // 5. Optional post-upgrade HTTP smoke check with automatic rollback on failure
            $healthCheckResult = null;
            $autoRolledBack = false;
            $rollbackDetails = null;
            if ($healthCheckUrl !== '') {
                $healthCheckResult = $this->runPostUpgradeHealthCheck($healthCheckUrl, $expectedHealthStatus);
                if (!$healthCheckResult['ok'] && $autoRollback) {
                    $rollbackDetails = $this->rollback($snapshotId, false);
                    $autoRolledBack = true;
                }
            }

            // 6. Record release history outside public/
            $this->recordReleaseHistory([
                'snapshot_id' => $snapshotId,
                'type' => 'zip_upgrade',
                'status' => $autoRolledBack ? 'auto_rolled_back' : 'active',
                'version' => $version !== '' ? $version : null,
                'label' => $label,
                'mode' => $mode,
                'source_url' => $sourceUrl !== '' ? $sourceUrl : null,
                'archive_sha256' => $archiveSha256,
                'deployed_count' => $writtenCount,
                'created_count' => count($toCreate),
                'updated_count' => count($toUpdate),
                'deleted_count' => $deletedCount,
                'backed_up_count' => count($backedUp),
                'maintenance_mode' => $maintenanceMode,
                'health_check' => $healthCheckResult,
                'ts' => gmdate('c'),
            ]);

            // Remove consumed staged upload after live deployment finishes
            if ($uploadId !== '') {
                if (is_file($zipPath)) {
                    @unlink($zipPath);
                }
                if ($stagedMetaPath !== '' && is_file($stagedMetaPath)) {
                    @unlink($stagedMetaPath);
                }
            }

            return [
                'dry_run' => false,
                'status' => $autoRolledBack ? 'auto_rolled_back' : 'upgraded',
                'snapshot_id' => $snapshotId,
                'version' => $version !== '' ? $version : null,
                'label' => $label,
                'mode' => $mode,
                'archive_sha256' => $archiveSha256,
                'archive_bytes' => $archiveBytes,
                'uncompressed_bytes' => $totalUncompressedBytes,
                'stripped_root' => $strippedRoot,
                'deployed_count' => $writtenCount,
                'created_count' => count($toCreate),
                'updated_count' => count($toUpdate),
                'deleted_count' => $deletedCount,
                'backed_up_count' => count($backedUp),
                'preserved_count' => count($preservedMatches),
                'skipped_protected_count' => count($skippedProtected),
                'skipped_protected' => array_slice($skippedProtected, 0, 50),
                'maintenance_used' => $maintenanceCreated,
                'opcache_cleared' => $opcacheCleared,
                'health_check' => $healthCheckResult,
                'auto_rolled_back' => $autoRolledBack,
                'rollback' => $rollbackDetails,
            ];
        } finally {
            if ($cleanupInlineTmp && $zipPath !== '' && is_file($zipPath)) {
                @unlink($zipPath);
            }
        }
    }

    /**
     * Lists recent versioned releases and rollbacks from storage/data/releases.jsonl
     * along with the inferred currently active release.
     *
     * @return array<string, mixed>
     */
    public function listReleases(int $limit = 30): array
    {
        $limit = max(1, min(100, $limit));
        $logFile = rtrim((string) $this->config['data_dir'], DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'releases.jsonl';
        $entries = [];

        if (is_file($logFile) && is_readable($logFile)) {
            $lines = @file($logFile, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES);
            if (is_array($lines)) {
                $slice = array_slice($lines, -$limit);
                foreach (array_reverse($slice) as $line) {
                    $decoded = json_decode($line, true);
                    if (is_array($decoded)) {
                        $entries[] = $decoded;
                    }
                }
            }
        }

        $activeRelease = null;
        foreach ($entries as $entry) {
            if (($entry['type'] ?? '') === 'zip_upgrade' && ($entry['status'] ?? 'active') === 'active') {
                $activeRelease = $entry;
                break;
            }
            if (($entry['type'] ?? '') === 'rollback') {
                $activeRelease = [
                    'type' => 'rollback',
                    'snapshot_id' => $entry['snapshot_id'] ?? null,
                    'version' => $entry['restored_from_version'] ?? 'Previous snapshot',
                    'label' => 'Rolled back to ' . (string) ($entry['snapshot_id'] ?? ''),
                    'ts' => $entry['ts'] ?? null,
                ];
                break;
            }
        }

        return [
            'active_release' => $activeRelease,
            'count' => count($entries),
            'releases' => $entries,
        ];
    }

    /**
     * Self-upgrades the PapiHost PHP agent runtime files in PAPIHOST_ROOT while strictly
     * preserving config/config.php and all confidential data under storage/.
     *
     * @param array<string, mixed> $params
     * @return array<string, mixed>
     */
    public function upgradeAgent(array $params): array
    {
        if ($this->security->isReadOnly()) {
            throw new \RuntimeException('Agent is running in read-only mode.');
        }

        if (!defined('PAPIHOST_ROOT')) {
            throw new \RuntimeException('PAPIHOST_ROOT is not defined; agent self-upgrade is unavailable.');
        }

        $files = is_array($params['files'] ?? null) ? $params['files'] : [];
        if (count($files) === 0 || count($files) > 200) {
            throw new \InvalidArgumentException('Agent upgrade payload must contain between 1 and 200 files.');
        }

        $dryRun = (bool) ($params['dry_run'] ?? false);
        $clearOpcache = array_key_exists('clear_opcache', $params) ? (bool) $params['clear_opcache'] : true;
        $autoRollback = array_key_exists('auto_rollback', $params) ? (bool) $params['auto_rollback'] : true;
        $expectedPlanHash = strtolower(trim((string) ($params['expected_plan_hash'] ?? '')));
        $healthCheckUrl = trim((string) ($params['health_check_url'] ?? ''));
        $expectedHealthStatus = max(100, min(599, (int) ($params['health_check_status'] ?? 200)));

        if ($healthCheckUrl !== '') {
            $this->validatePublicHttpsUrl($healthCheckUrl, null, 'health_check_url');
        }

        $agentRoot = rtrim((string) realpath((string) PAPIHOST_ROOT), DIRECTORY_SEPARATOR);
        if ($agentRoot === '') {
            throw new \RuntimeException('Could not resolve PAPIHOST_ROOT directory.');
        }

        $validated = [];
        $toCreate = [];
        $toUpdate = [];
        $unchanged = [];
        $syntaxCheckedCount = 0;

        foreach ($files as $item) {
            if (!is_array($item)) {
                throw new \InvalidArgumentException('Invalid agent file entry.');
            }
            $rel = trim(str_replace('\\', '/', (string) ($item['path'] ?? '')), '/');
            if (!$this->isAllowedAgentRuntimePath($rel)) {
                throw new \InvalidArgumentException('Path is not permitted for agent self-upgrade: ' . $rel);
            }

            $content = (string) ($item['content'] ?? '');
            $isBase64 = (($item['encoding'] ?? 'utf-8') === 'base64');
            $bytes = $isBase64 ? base64_decode($content, true) : $content;
            if (!is_string($bytes)) {
                throw new \InvalidArgumentException('Invalid base64 encoding for agent file: ' . $rel);
            }
            if (strlen($bytes) > 2 * 1024 * 1024) {
                throw new \InvalidArgumentException('Agent file exceeds 2 MB limit: ' . $rel);
            }

            $expectedHash = strtolower(trim((string) ($item['sha256'] ?? '')));
            $actualHash = hash('sha256', $bytes);
            if ($expectedHash !== '' && !hash_equals($expectedHash, $actualHash)) {
                throw new \InvalidArgumentException('SHA-256 mismatch for agent file: ' . $rel);
            }

            // Pre-flight native PHP syntax & BOM validation before any disk mutation
            if (str_ends_with(strtolower($rel), '.php')) {
                $this->validatePhpFileBytes($rel, $bytes);
                $syntaxCheckedCount++;
            }

            $absTarget = $agentRoot . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $rel);
            if (is_file($absTarget)) {
                $existingHash = (string) hash_file('sha256', $absTarget);
                if (hash_equals($existingHash, $actualHash)) {
                    $unchanged[] = $rel;
                    continue;
                }
                $toUpdate[] = $rel;
            } else {
                $toCreate[] = $rel;
            }

            $validated[] = [
                'rel' => $rel,
                'abs' => $absTarget,
                'bytes' => $bytes,
                'sha256' => $actualHash,
            ];
        }

        sort($toCreate);
        sort($toUpdate);
        sort($unchanged);

        $planLines = array_map(
            static fn(array $entry): string => (string) $entry['rel'] . ':' . (string) $entry['sha256'],
            $validated
        );
        sort($planLines);
        $planHash = hash('sha256', implode("\n", $planLines));

        if ($dryRun || count($validated) === 0) {
            return [
                'dry_run' => $dryRun,
                'up_to_date' => count($validated) === 0,
                'plan_hash' => $planHash,
                'syntax_checked_count' => $syntaxCheckedCount,
                'syntax_valid' => true,
                'to_create_count' => count($toCreate),
                'to_update_count' => count($toUpdate),
                'unchanged_count' => count($unchanged),
                'to_create' => $toCreate,
                'to_update' => $toUpdate,
                'unchanged' => $unchanged,
                'config_preserved' => true,
            ];
        }

        if ($expectedPlanHash !== '' && !hash_equals($expectedPlanHash, $planHash)) {
            throw new \InvalidArgumentException(
                'Upgrade plan_hash mismatch; re-run with dry_run: true and pass the latest plan_hash.'
            );
        }

        // Write core dispatchers/entrypoint last so live requests stay consistent
        usort($validated, static function (array $a, array $b): int {
            $order = static function (string $rel): int {
                if ($rel === 'public/index.php') {
                    return 3;
                }
                if ($rel === 'src/Application.php' || $rel === 'src/McpServer.php' || $rel === 'src/Deployer.php') {
                    return 2;
                }
                return 1;
            };
            $cmp = $order((string) $a['rel']) <=> $order((string) $b['rel']);
            return $cmp !== 0 ? $cmp : strcmp((string) $a['rel'], (string) $b['rel']);
        });

        // Snapshot existing agent files prior to self-upgrade
        $snapshotId = 'agent_' . gmdate('Ymd_His') . '_' . bin2hex(random_bytes(4));
        $backupBase = rtrim((string) $this->config['backup_dir'], DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . $snapshotId;
        $backupFilesRoot = $backupBase . DIRECTORY_SEPARATOR . 'files';
        $this->security->ensureDirectory($backupFilesRoot);

        $backedUp = [];
        foreach ($validated as $entry) {
            if (is_file($entry['abs']) && !is_link($entry['abs'])) {
                $dest = $backupFilesRoot . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $entry['rel']);
                $this->security->ensureDirectory(dirname($dest));
                if (!@copy($entry['abs'], $dest)) {
                    throw new \RuntimeException('Failed to snapshot existing agent file before upgrade: ' . $entry['rel']);
                }
                $backedUp[] = $entry['rel'];
            }
        }

        file_put_contents(
            $backupBase . DIRECTORY_SEPARATOR . 'manifest.json',
            (string) json_encode([
                'id' => $snapshotId,
                'type' => 'agent_upgrade',
                'created_at' => gmdate('c'),
                'label' => 'PapiHost PHP agent self-upgrade',
                'plan_hash' => $planHash,
                'files' => $backedUp,
                'created_files' => $toCreate,
            ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES)
        );

        try {
            foreach ($validated as $entry) {
                $dir = dirname($entry['abs']);
                $this->security->ensureDirectory($dir);
                $tmpOut = $dir . DIRECTORY_SEPARATOR . '.papihost_agent_' . bin2hex(random_bytes(6));
                if (@file_put_contents($tmpOut, $entry['bytes']) === false) {
                    throw new \RuntimeException('Failed writing temporary agent file: ' . $entry['rel']);
                }
                if (!@rename($tmpOut, $entry['abs'])) {
                    @unlink($tmpOut);
                    throw new \RuntimeException('Failed replacing agent file: ' . $entry['rel']);
                }
            }
        } catch (\Throwable $writeErr) {
            if ($autoRollback) {
                try {
                    $this->rollback($snapshotId, false, true);
                } catch (\Throwable) {
                    // Best-effort rollback on disk write failure
                }
            }
            throw new \RuntimeException(
                sprintf('Agent self-upgrade write failed%s: %s', $autoRollback ? ' (rolled back to ' . $snapshotId . ')' : '', $writeErr->getMessage()),
                0,
                $writeErr
            );
        }

        $opcacheCleared = false;
        if ($clearOpcache && function_exists('opcache_reset')) {
            $opcacheCleared = @opcache_reset();
        }

        // Post-upgrade integrity verification on core PHP entrypoints
        $coreEntrypoints = ['public/index.php', 'src/Application.php', 'src/Deployer.php', 'src/McpServer.php'];
        $integrityError = null;
        foreach ($coreEntrypoints as $coreRel) {
            $coreAbs = $agentRoot . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $coreRel);
            if (!is_file($coreAbs)) {
                continue;
            }
            $coreBytes = @file_get_contents($coreAbs);
            if (!is_string($coreBytes) || $coreBytes === '') {
                $integrityError = 'Core file missing or empty after upgrade: ' . $coreRel;
                break;
            }
            try {
                $this->validatePhpFileBytes($coreRel, $coreBytes);
            } catch (\Throwable $parseErr) {
                $integrityError = $parseErr->getMessage();
                break;
            }
        }

        $healthCheckResult = null;
        if ($integrityError === null && $healthCheckUrl !== '') {
            $healthCheckResult = $this->runPostUpgradeHealthCheck($healthCheckUrl, $expectedHealthStatus);
            if (!$healthCheckResult['ok']) {
                $integrityError = (string) ($healthCheckResult['error'] ?? 'Post-upgrade health check failed.');
            }
        }

        if ($integrityError !== null) {
            $rolledBack = false;
            if ($autoRollback) {
                $this->rollback($snapshotId, true, true);
                $rolledBack = true;
            }
            throw new \RuntimeException(
                sprintf(
                    'Post-upgrade verification failed (%s)%s.',
                    $integrityError,
                    $rolledBack ? '; automatically rolled back to snapshot ' . $snapshotId : ''
                )
            );
        }

        $this->recordReleaseHistory([
            'snapshot_id' => $snapshotId,
            'type' => 'agent_upgrade',
            'status' => 'active',
            'label' => 'PHP agent upgraded (' . count($validated) . ' files updated)',
            'plan_hash' => $planHash,
            'deployed_count' => count($validated),
            'created_count' => count($toCreate),
            'updated_count' => count($toUpdate),
            'ts' => gmdate('c'),
        ]);

        return [
            'dry_run' => false,
            'up_to_date' => false,
            'snapshot_id' => $snapshotId,
            'plan_hash' => $planHash,
            'syntax_checked_count' => $syntaxCheckedCount,
            'syntax_valid' => true,
            'updated_count' => count($toUpdate),
            'created_count' => count($toCreate),
            'unchanged_count' => count($unchanged),
            'updated_files' => $toUpdate,
            'created_files' => $toCreate,
            'config_preserved' => true,
            'opcache_cleared' => $opcacheCleared,
            'auto_rollback' => $autoRollback,
            'health_check' => $healthCheckResult,
        ];
    }

    /**
     * Rolls back an `agent_upgrade` snapshot specifically (used by papihost_agent_rollback).
     *
     * @return array<string, mixed>
     */
    public function rollbackAgent(string $snapshotId): array
    {
        if (!preg_match('/^[a-zA-Z0-9_-]{4,80}$/', $snapshotId)) {
            throw new \InvalidArgumentException('Invalid snapshot identifier.');
        }

        $backupBase = rtrim((string) $this->config['backup_dir'], DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . $snapshotId;
        $manifestPath = $backupBase . DIRECTORY_SEPARATOR . 'manifest.json';
        if (!is_file($manifestPath)) {
            throw new \RuntimeException('Agent backup snapshot not found: ' . $snapshotId);
        }

        $manifest = json_decode((string) file_get_contents($manifestPath), true);
        if (!is_array($manifest) || ($manifest['type'] ?? '') !== 'agent_upgrade') {
            throw new \InvalidArgumentException('Snapshot "' . $snapshotId . '" is not an agent_upgrade snapshot.');
        }

        return $this->rollback($snapshotId, true, true);
    }

    /**
     * Native in-PHP syntax & header guard for PHP agent files (no exec/php-cli required).
     */
    private function validatePhpFileBytes(string $relPath, string $bytes): void
    {
        if ($bytes === '') {
            throw new \InvalidArgumentException('PHP agent file cannot be empty: ' . $relPath);
        }
        if (str_starts_with($bytes, "\xEF\xBB\xBF")) {
            throw new \InvalidArgumentException('PHP agent file must not contain a UTF-8 BOM: ' . $relPath);
        }
        $trimmedStart = ltrim($bytes, "\r\n");
        if (!str_starts_with($trimmedStart, '<?php') && !str_starts_with($trimmedStart, '#!')) {
            throw new \InvalidArgumentException('PHP agent file must start with a <?php tag: ' . $relPath);
        }
        if (function_exists('token_get_all') && defined('TOKEN_PARSE')) {
            try {
                \token_get_all($bytes, \TOKEN_PARSE);
            } catch (\ParseError $e) {
                throw new \InvalidArgumentException(
                    sprintf('PHP syntax error in %s (line %d): %s', $relPath, $e->getLine(), $e->getMessage()),
                    0,
                    $e
                );
            }
        }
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
     * Restores a previous bundle, full ZIP upgrade, or agent self-upgrade snapshot.
     * For ZIP upgrade and agent self-upgrade snapshots, also removes newly created files from the failed release.
     *
     * @return array<string, mixed>
     */
    public function rollback(string $snapshotId, bool $logToHistory = true, bool $allowAgentSnapshots = true): array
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

        $type = (string) ($manifest['type'] ?? 'bundle');
        $siteRoot = $this->security->getSiteRoot();
        $restored = [];
        $removedCreated = [];

        if ($type === 'agent_upgrade') {
            if (!$allowAgentSnapshots) {
                throw new \RuntimeException(
                    'Access denied: rolling back an agent_upgrade snapshot requires root_admin or an allow_agent_upgrade token policy.'
                );
            }
            if (!defined('PAPIHOST_ROOT')) {
                throw new \RuntimeException('PAPIHOST_ROOT is not defined; cannot roll back agent snapshot.');
            }
            $agentRoot = rtrim((string) realpath((string) PAPIHOST_ROOT), DIRECTORY_SEPARATOR);
            foreach (($manifest['files'] ?? []) as $relPath) {
                $relStr = (string) $relPath;
                if (!$this->isAllowedAgentRuntimePath($relStr)) {
                    continue;
                }
                $source = $backupBase . DIRECTORY_SEPARATOR . 'files' . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $relStr);
                if (is_file($source)) {
                    $target = $agentRoot . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $relStr);
                    $targetDir = dirname($target);
                    $this->security->ensureDirectory($targetDir);
                    $tmpOut = $targetDir . DIRECTORY_SEPARATOR . '.papihost_rollback_' . bin2hex(random_bytes(6));
                    if (@copy($source, $tmpOut) && @rename($tmpOut, $target)) {
                        $restored[] = $relStr;
                    } else {
                        @unlink($tmpOut);
                    }
                }
            }

            if (is_array($manifest['created_files'] ?? null)) {
                foreach ($manifest['created_files'] as $createdRel) {
                    $relStr = (string) $createdRel;
                    if (!$this->isAllowedAgentRuntimePath($relStr)) {
                        continue;
                    }
                    $target = $agentRoot . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $relStr);
                    if (is_file($target) && !is_link($target)) {
                        if (@unlink($target)) {
                            $removedCreated[] = $relStr;
                            $this->pruneEmptyParentDirs(dirname($target), $agentRoot);
                        }
                    }
                }
            }
        } else {
            foreach (($manifest['files'] ?? []) as $relPath) {
                $relStr = (string) $relPath;
                $source = $backupBase . DIRECTORY_SEPARATOR . 'files' . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $relStr);
                if (is_file($source)) {
                    $target = $this->security->resolveSafePath($relStr, false);
                    $this->security->ensureDirectory(dirname($target));
                    copy($source, $target);
                    $restored[] = $relStr;
                }
            }

            if ($type === 'zip_upgrade' && is_array($manifest['created_files'] ?? null)) {
                foreach ($manifest['created_files'] as $createdRel) {
                    $relStr = (string) $createdRel;
                    try {
                        $target = $this->security->resolveSafePath($relStr, false);
                    } catch (\RuntimeException $e) {
                        continue;
                    }
                    if (is_file($target) && !is_link($target) && !$this->isProtectedUpgradeTarget($relStr, $siteRoot)) {
                        if (@unlink($target)) {
                            $removedCreated[] = $relStr;
                            $this->pruneEmptyParentDirs(dirname($target), $siteRoot);
                        }
                    }
                }
            }
        }

        if (function_exists('opcache_reset')) {
            @opcache_reset();
        }

        if ($logToHistory) {
            $this->recordReleaseHistory([
                'snapshot_id' => $snapshotId,
                'type' => 'rollback',
                'status' => 'rolled_back',
                'restored_from_version' => $manifest['version'] ?? null,
                'label' => 'Rolled back snapshot ' . $snapshotId,
                'restored_count' => count($restored),
                'removed_created_count' => count($removedCreated),
                'ts' => gmdate('c'),
            ]);
        }

        return [
            'snapshot_id' => $snapshotId,
            'type' => $type,
            'version' => $manifest['version'] ?? null,
            'restored_count' => count($restored),
            'removed_created_count' => count($removedCreated),
            'restored_files' => array_slice($restored, 0, 150),
            'removed_created_files' => array_slice($removedCreated, 0, 150),
        ];
    }

    // -------------------------------------------------------------------------
    // Safe Remote Download & Health Check Helpers (SSRF-Hardened)
    // -------------------------------------------------------------------------

    /**
     * @return array{final_url: string, bytes: int}
     */
    private function downloadSafeReleaseZip(string $initialUrl, string $destPath): array
    {
        $allowedHosts = $this->allowedZipHosts();
        $currentUrl = $initialUrl;
        $maxBytes = $this->maxZipBytes();

        for ($hop = 0; $hop <= self::MAX_URL_REDIRECTS; $hop++) {
            $this->validatePublicHttpsUrl($currentUrl, $allowedHosts, 'url');

            if (function_exists('curl_init')) {
                $fp = @fopen($destPath, 'wb');
                if ($fp === false) {
                    throw new \RuntimeException('Could not open staging file for release download.');
                }

                $writtenBytes = 0;
                $sizeExceeded = false;
                $locationHeader = '';

                $ch = curl_init($currentUrl);
                if ($ch === false) {
                    fclose($fp);
                    throw new \RuntimeException('Could not initialize cURL for release download.');
                }

                curl_setopt_array($ch, [
                    CURLOPT_RETURNTRANSFER => false,
                    CURLOPT_FOLLOWLOCATION => false,
                    CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
                    CURLOPT_REDIR_PROTOCOLS => CURLPROTO_HTTPS,
                    CURLOPT_SSL_VERIFYPEER => true,
                    CURLOPT_SSL_VERIFYHOST => 2,
                    CURLOPT_CONNECTTIMEOUT => 15,
                    CURLOPT_TIMEOUT => 45,
                    CURLOPT_USERAGENT => 'PapiHost-Agent/1.1',
                    CURLOPT_HEADERFUNCTION => static function ($curl, string $headerLine) use (&$locationHeader): int {
                        if (stripos($headerLine, 'location:') === 0) {
                            $locationHeader = trim(substr($headerLine, 9));
                        }
                        return strlen($headerLine);
                    },
                    CURLOPT_WRITEFUNCTION => static function ($curl, string $chunk) use ($fp, &$writtenBytes, &$sizeExceeded, $maxBytes): int {
                        $len = strlen($chunk);
                        if ($writtenBytes + $len > $maxBytes) {
                            $sizeExceeded = true;
                            return 0;
                        }
                        $res = fwrite($fp, $chunk);
                        if ($res === false) {
                            return 0;
                        }
                        $writtenBytes += $res;
                        return $res;
                    },
                ]);

                $execOk = curl_exec($ch);
                $statusCode = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
                $curlErr = curl_error($ch);
                unset($ch);
                fclose($fp);

                if ($sizeExceeded) {
                    @unlink($destPath);
                    throw new \InvalidArgumentException(
                        sprintf('Remote ZIP archive exceeds maximum allowed size (%d MB).', intdiv($maxBytes, 1048576))
                    );
                }

                if (in_array($statusCode, [301, 302, 303, 307, 308], true) && $locationHeader !== '') {
                    @unlink($destPath);
                    $currentUrl = $this->resolveRedirectUrl($currentUrl, $locationHeader);
                    continue;
                }

                if ($execOk === false || $statusCode < 200 || $statusCode >= 300) {
                    @unlink($destPath);
                    throw new \RuntimeException(
                        sprintf('Failed downloading release ZIP (HTTP %d%s).', $statusCode, $curlErr !== '' ? ': ' . $curlErr : '')
                    );
                }

                if ($writtenBytes < 22) {
                    @unlink($destPath);
                    throw new \InvalidArgumentException('Downloaded release file is empty or not a valid ZIP archive.');
                }

                return ['final_url' => $currentUrl, 'bytes' => $writtenBytes];
            }

            // Stream fallback when cURL is not available
            $context = stream_context_create([
                'http' => [
                    'method' => 'GET',
                    'follow_location' => 0,
                    'ignore_errors' => true,
                    'timeout' => 45,
                    'header' => "User-Agent: PapiHost-Agent/1.1\r\n",
                ],
                'ssl' => [
                    'verify_peer' => true,
                    'verify_peer_name' => true,
                    'allow_self_signed' => false,
                ],
            ]);

            $stream = @fopen($currentUrl, 'rb', false, $context);
            if ($stream === false) {
                throw new \RuntimeException('Unable to connect to remote release URL.');
            }

            $meta = stream_get_meta_data($stream);
            $wrapperHeaders = is_array($meta['wrapper_data'] ?? null) ? $meta['wrapper_data'] : [];
            $statusCode = 0;
            $locationHeader = '';
            foreach ($wrapperHeaders as $line) {
                if (preg_match('/^HTTP\/\S+\s+(\d{3})/', (string) $line, $m) === 1) {
                    $statusCode = (int) $m[1];
                } elseif (stripos((string) $line, 'location:') === 0) {
                    $locationHeader = trim(substr((string) $line, 9));
                }
            }

            if (in_array($statusCode, [301, 302, 303, 307, 308], true) && $locationHeader !== '') {
                fclose($stream);
                $currentUrl = $this->resolveRedirectUrl($currentUrl, $locationHeader);
                continue;
            }

            $fp = @fopen($destPath, 'wb');
            if ($fp === false) {
                fclose($stream);
                throw new \RuntimeException('Could not open staging file for release download.');
            }

            $writtenBytes = 0;
            try {
                while (!feof($stream)) {
                    $chunk = fread($stream, 65536);
                    if ($chunk === false) {
                        break;
                    }
                    if ($chunk === '') {
                        continue;
                    }
                    $writtenBytes += strlen($chunk);
                    if ($writtenBytes > $maxBytes) {
                        throw new \InvalidArgumentException(
                            sprintf('Remote ZIP archive exceeds maximum allowed size (%d MB).', intdiv($maxBytes, 1048576))
                        );
                    }
                    fwrite($fp, $chunk);
                }
            } finally {
                fclose($stream);
                fclose($fp);
            }

            if ($statusCode < 200 || $statusCode >= 300 || $writtenBytes < 22) {
                @unlink($destPath);
                throw new \RuntimeException(sprintf('Failed downloading release ZIP (HTTP %d).', $statusCode));
            }

            return ['final_url' => $currentUrl, 'bytes' => $writtenBytes];
        }

        throw new \InvalidArgumentException('Too many redirects while downloading release ZIP.');
    }

    /**
     * Runs a post-upgrade HTTPS smoke check against a public URL.
     *
     * @return array{ok: bool, url: string, status_code: int, expected_status: int, latency_ms: int, error?: string}
     */
    private function runPostUpgradeHealthCheck(string $url, int $expectedStatus): array
    {
        $started = microtime(true);
        try {
            $this->validatePublicHttpsUrl($url, null, 'health_check_url');

            $statusCode = 0;
            $errorMsg = null;

            if (function_exists('curl_init')) {
                $ch = curl_init($url);
                if ($ch === false) {
                    throw new \RuntimeException('Could not initialize cURL for smoke check.');
                }
                curl_setopt_array($ch, [
                    CURLOPT_RETURNTRANSFER => true,
                    CURLOPT_FOLLOWLOCATION => false,
                    CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
                    CURLOPT_SSL_VERIFYPEER => true,
                    CURLOPT_SSL_VERIFYHOST => 2,
                    CURLOPT_CONNECTTIMEOUT => 8,
                    CURLOPT_TIMEOUT => 12,
                    CURLOPT_USERAGENT => 'PapiHost-SmokeCheck/1.1',
                ]);
                $res = curl_exec($ch);
                $statusCode = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
                if ($res === false) {
                    $errorMsg = curl_error($ch) ?: 'Health check request failed.';
                }
                unset($ch);
            } else {
                $context = stream_context_create([
                    'http' => [
                        'method' => 'GET',
                        'follow_location' => 0,
                        'ignore_errors' => true,
                        'timeout' => 12,
                        'header' => "User-Agent: PapiHost-SmokeCheck/1.1\r\n",
                    ],
                    'ssl' => [
                        'verify_peer' => true,
                        'verify_peer_name' => true,
                        'allow_self_signed' => false,
                    ],
                ]);
                $body = @file_get_contents($url, false, $context);
                if ($body === false) {
                    $errorMsg = 'Health check request failed.';
                }
                if (isset($http_response_header) && is_array($http_response_header)) {
                    foreach ($http_response_header as $line) {
                        if (preg_match('/^HTTP\/\S+\s+(\d{3})/', (string) $line, $m) === 1) {
                            $statusCode = (int) $m[1];
                        }
                    }
                }
            }

            $latencyMs = (int) round((microtime(true) - $started) * 1000);
            $ok = $errorMsg === null && $statusCode === $expectedStatus;

            return [
                'ok' => $ok,
                'url' => $url,
                'status_code' => $statusCode,
                'expected_status' => $expectedStatus,
                'latency_ms' => $latencyMs,
                'error' => $ok ? null : ($errorMsg ?? sprintf('Expected HTTP %d, received HTTP %d.', $expectedStatus, $statusCode)),
            ];
        } catch (\Throwable $e) {
            return [
                'ok' => false,
                'url' => $url,
                'status_code' => 0,
                'expected_status' => $expectedStatus,
                'latency_ms' => (int) round((microtime(true) - $started) * 1000),
                'error' => $e->getMessage(),
            ];
        }
    }

    /**
     * Validates an HTTPS URL against an optional host allowlist and rejects private/loopback/reserved IPs.
     *
     * @param string[]|null $allowedHosts
     */
    private function validatePublicHttpsUrl(string $url, ?array $allowedHosts, string $fieldName): void
    {
        if (strlen($url) > 2048 || preg_match('/[\r\n\0\x00-\x1f\x7f]/', $url) === 1) {
            throw new \InvalidArgumentException('Invalid characters in ' . $fieldName . '.');
        }

        $parts = parse_url($url);
        if (!is_array($parts)) {
            throw new \InvalidArgumentException('Malformed ' . $fieldName . '.');
        }

        $scheme = strtolower((string) ($parts['scheme'] ?? ''));
        if ($scheme !== 'https') {
            throw new \InvalidArgumentException($fieldName . ' must use HTTPS.');
        }

        if (isset($parts['user']) || isset($parts['pass'])) {
            throw new \InvalidArgumentException('Embedded credentials are not allowed in ' . $fieldName . '.');
        }

        $host = strtolower(trim((string) ($parts['host'] ?? ''), '.'));
        if ($host === '' || $host === 'localhost' || str_ends_with($host, '.local') || str_ends_with($host, '.internal')) {
            throw new \InvalidArgumentException('Private or local hosts are blocked for ' . $fieldName . '.');
        }

        if (is_array($allowedHosts) && count($allowedHosts) > 0) {
            $matched = false;
            foreach ($allowedHosts as $allowed) {
                $cleanAllowed = strtolower(trim($allowed));
                if ($cleanAllowed === '') {
                    continue;
                }
                if (str_starts_with($cleanAllowed, '.')) {
                    if (str_ends_with($host, $cleanAllowed)) {
                        $matched = true;
                        break;
                    }
                } elseif ($host === $cleanAllowed) {
                    $matched = true;
                    break;
                }
            }
            if (!$matched) {
                throw new \InvalidArgumentException(
                    sprintf(
                        'Host "%s" is not in deploy.allowed_zip_hosts (%s).',
                        $host,
                        implode(', ', $allowedHosts)
                    )
                );
            }
        }

        // Resolve DNS and block loopback, private, and link-local IP addresses
        $ips = [];
        if (filter_var($host, FILTER_VALIDATE_IP) !== false) {
            $ips[] = $host;
        } else {
            $ipv4 = @gethostbynamel($host);
            if (is_array($ipv4)) {
                $ips = array_merge($ips, $ipv4);
            }
            if (function_exists('dns_get_record')) {
                $aaaa = @dns_get_record($host, DNS_AAAA);
                if (is_array($aaaa)) {
                    foreach ($aaaa as $rec) {
                        if (isset($rec['ipv6']) && is_string($rec['ipv6'])) {
                            $ips[] = $rec['ipv6'];
                        }
                    }
                }
            }
        }

        $ips = array_values(array_unique($ips));
        if (count($ips) === 0) {
            throw new \InvalidArgumentException('Could not resolve DNS for host: ' . $host);
        }

        foreach ($ips as $ip) {
            if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false) {
                throw new \InvalidArgumentException('Resolved IP address is private or reserved and blocked.');
            }
        }
    }

    private function resolveRedirectUrl(string $baseUrl, string $location): string
    {
        if (preg_match('/^https?:\/\//i', $location) === 1) {
            return $location;
        }
        $base = parse_url($baseUrl);
        if (!is_array($base) || empty($base['scheme']) || empty($base['host'])) {
            throw new \InvalidArgumentException('Invalid redirect location.');
        }
        $port = isset($base['port']) ? ':' . (int) $base['port'] : '';
        if (str_starts_with($location, '//')) {
            return $base['scheme'] . ':' . $location;
        }
        $path = str_starts_with($location, '/') ? $location : ('/' . ltrim($location, '/'));
        return $base['scheme'] . '://' . $base['host'] . $port . $path;
    }

    /**
     * @return string[]
     */
    private function allowedZipHosts(): array
    {
        $cfg = is_array($this->config['deploy'] ?? null) ? $this->config['deploy'] : [];
        $configured = $cfg['allowed_zip_hosts'] ?? null;
        if (is_string($configured)) {
            $configured = array_map('trim', explode(',', $configured));
        }
        if (is_array($configured) && count($configured) > 0) {
            $hosts = [];
            foreach ($configured as $item) {
                if (is_string($item) && trim($item) !== '') {
                    $hosts[] = strtolower(trim($item));
                }
            }
            if (count($hosts) > 0) {
                return array_values(array_unique($hosts));
            }
        }
        return self::DEFAULT_ALLOWED_ZIP_HOSTS;
    }

    private function isAllowedAgentRuntimePath(string $rel): bool
    {
        if (
            $rel === '' ||
            str_contains($rel, '..') ||
            str_contains($rel, "\0") ||
            str_contains($rel, '\\') ||
            str_contains($rel, '//')
        ) {
            return false;
        }
        if (in_array($rel, self::ALLOWED_AGENT_EXACT_PATHS, true)) {
            return true;
        }
        if (preg_match('/^src\/(?:[A-Za-z0-9_]{1,64}\/){0,3}[A-Za-z0-9_]{1,64}\.php$/', $rel) === 1) {
            return true;
        }
        if (preg_match('/^bin\/(?:[A-Za-z0-9_]{1,64}\/){0,2}[A-Za-z0-9_]{1,64}\.php$/', $rel) === 1) {
            return true;
        }
        return false;
    }

    // -------------------------------------------------------------------------
    // ZIP Inspection, Path Safety, and Cleanup Helpers
    // -------------------------------------------------------------------------

    /**
     * @return array{
     *   entries: array<int, array{index: int, rel: string, size: int}>,
     *   stripped_root: string|null,
     *   uncompressed_bytes: int
     * }
     */
    private function inspectAndValidateReleaseZip(string $zipPath, bool $stripRoot): array
    {
        $zip = new ZipArchive();
        if ($zip->open($zipPath) !== true) {
            throw new \InvalidArgumentException('Uploaded payload is not a valid ZIP archive.');
        }

        $maxFiles = $this->maxZipFiles();
        $maxSingle = $this->maxSingleFileBytes();
        $maxUncompressed = $this->maxUncompressedBytes();

        $rawEntries = [];
        $totalUncompressed = 0;

        try {
            for ($i = 0; $i < $zip->numFiles; $i++) {
                $stat = $zip->statIndex($i);
                if (!is_array($stat)) {
                    continue;
                }

                $rawName = (string) ($stat['name'] ?? '');
                $normalizedRaw = str_replace('\\', '/', $rawName);
                if (str_ends_with($normalizedRaw, '/')) {
                    continue;
                }

                // Reject POSIX symlinks encoded in ZIP external attributes
                $opsys = 0;
                $attr = 0;
                if ($zip->getExternalAttributesIndex($i, $opsys, $attr)) {
                    $posixMode = ($attr >> 16) & 0170000;
                    if ($posixMode === 0120000) {
                        throw new \InvalidArgumentException('Symbolic links inside release ZIP archives are not allowed.');
                    }
                }

                $cleanPath = $this->normalizeZipEntryPath($rawName);

                // Ignore macOS archive metadata files
                if (
                    str_starts_with($cleanPath, '__MACOSX/') ||
                    $cleanPath === '.DS_Store' ||
                    str_ends_with($cleanPath, '/.DS_Store')
                ) {
                    continue;
                }

                $size = (int) ($stat['size'] ?? 0);
                if ($size < 0 || $size > $maxSingle) {
                    throw new \InvalidArgumentException(
                        sprintf('ZIP entry "%s" exceeds maximum single-file size (%d MB).', $cleanPath, intdiv($maxSingle, 1048576))
                    );
                }

                $totalUncompressed += $size;
                if ($totalUncompressed > $maxUncompressed) {
                    throw new \InvalidArgumentException(
                        sprintf('ZIP uncompressed size exceeds maximum limit (%d MB).', intdiv($maxUncompressed, 1048576))
                    );
                }

                $rawEntries[] = [
                    'index' => $i,
                    'rel' => $cleanPath,
                    'size' => $size,
                ];

                if (count($rawEntries) > $maxFiles) {
                    throw new \InvalidArgumentException(
                        sprintf('ZIP archive exceeds maximum file count (%d files).', $maxFiles)
                    );
                }
            }
        } finally {
            $zip->close();
        }

        if (count($rawEntries) === 0) {
            throw new \InvalidArgumentException('ZIP archive contains no files.');
        }

        // Detect and optionally strip a single common wrapper directory (e.g. my-project-v2.0/)
        $strippedRoot = null;
        if ($stripRoot) {
            $firstSegments = [];
            $allNested = true;
            foreach ($rawEntries as $entry) {
                $slashPos = strpos($entry['rel'], '/');
                if ($slashPos === false) {
                    $allNested = false;
                    break;
                }
                $firstSegments[substr($entry['rel'], 0, $slashPos)] = true;
                if (count($firstSegments) > 1) {
                    $allNested = false;
                    break;
                }
            }

            if ($allNested && count($firstSegments) === 1) {
                $rootName = (string) array_key_first($firstSegments);
                $prefix = $rootName . '/';
                $strippedRoot = $rootName;
                foreach ($rawEntries as &$entry) {
                    $entry['rel'] = substr($entry['rel'], strlen($prefix));
                }
                unset($entry);
            }
        }

        return [
            'entries' => $rawEntries,
            'stripped_root' => $strippedRoot,
            'uncompressed_bytes' => $totalUncompressed,
        ];
    }

    private function normalizeZipEntryPath(string $raw): string
    {
        if (str_contains($raw, "\0") || preg_match('/[\x00-\x1f\x7f]/', $raw) === 1) {
            throw new \InvalidArgumentException('ZIP entry path contains forbidden control characters.');
        }

        $normalized = str_replace('\\', '/', trim($raw));
        if (preg_match('/^[a-zA-Z]:/', $normalized) === 1) {
            throw new \InvalidArgumentException('Absolute drive paths are blocked in release ZIP archives.');
        }
        $normalized = ltrim($normalized, '/');

        $segments = explode('/', $normalized);
        $clean = [];
        foreach ($segments as $segment) {
            if ($segment === '' || $segment === '.') {
                continue;
            }
            if ($segment === '..') {
                throw new \InvalidArgumentException('Directory traversal ("..") is blocked in release ZIP archives.');
            }
            $clean[] = $segment;
        }

        if (count($clean) === 0) {
            throw new \InvalidArgumentException('ZIP entry has an empty or invalid path.');
        }

        $result = implode('/', $clean);
        if (strlen($result) > 300) {
            throw new \InvalidArgumentException('ZIP entry path exceeds 300 characters.');
        }

        return $result;
    }

    /**
     * Scans all regular files currently inside site_root, skipping protected PapiHost internals.
     *
     * @return string[]
     */
    private function scanSiteRootFiles(string $siteRoot): array
    {
        if (!is_dir($siteRoot)) {
            return [];
        }

        $results = [];
        $walk = function (string $dir, string $relPrefix) use (&$walk, &$results): void {
            $items = @scandir($dir);
            if (!is_array($items)) {
                return;
            }
            foreach ($items as $item) {
                if ($item === '.' || $item === '..') {
                    continue;
                }
                $abs = $dir . DIRECTORY_SEPARATOR . $item;
                $rel = $relPrefix === '' ? $item : ($relPrefix . '/' . $item);

                if (is_link($abs)) {
                    continue;
                }
                if ($this->security->isProtectedInternalPath($abs)) {
                    continue;
                }
                if (is_dir($abs)) {
                    $walk($abs, $rel);
                } elseif (is_file($abs)) {
                    $results[] = $rel;
                }
            }
        };

        $walk($siteRoot, '');
        return $results;
    }

    private function isProtectedUpgradeTarget(string $relPath, string $siteRoot): bool
    {
        foreach (explode('/', $relPath) as $segment) {
            if ($this->security->isBlockedSegment($segment)) {
                return true;
            }
        }

        $absCandidate = $siteRoot . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $relPath);
        if ($this->security->isProtectedInternalPath($absCandidate)) {
            return true;
        }

        // Never overwrite or delete the running PapiHost agent front controller (public/index.php)
        $scriptFile = isset($_SERVER['SCRIPT_FILENAME']) ? realpath((string) $_SERVER['SCRIPT_FILENAME']) : false;
        if (is_string($scriptFile) && $scriptFile !== '') {
            $normalizedScript = str_replace('\\', '/', $scriptFile);
            $realCandidate = realpath($absCandidate);
            $normalizedCandidate = str_replace('\\', '/', $realCandidate !== false ? $realCandidate : $absCandidate);
            if ($normalizedCandidate === $normalizedScript) {
                return true;
            }
        }

        return false;
    }

    /**
     * @return string[]
     */
    private function parsePreservePaths(mixed $raw): array
    {
        if (is_string($raw)) {
            $raw = array_map('trim', explode(',', $raw));
        }
        if (!is_array($raw)) {
            return [];
        }

        $clean = [];
        foreach ($raw as $item) {
            if (!is_string($item)) {
                continue;
            }
            $trimmed = trim(str_replace('\\', '/', $item), '/');
            if ($trimmed === '' || str_contains($trimmed, '..') || str_contains($trimmed, "\0")) {
                continue;
            }
            $clean[] = $trimmed;
        }

        return array_values(array_unique($clean));
    }

    /**
     * @param string[] $preservePaths
     */
    private function isPreservedPath(string $relPath, array $preservePaths): bool
    {
        foreach ($preservePaths as $prefix) {
            if ($relPath === $prefix || str_starts_with($relPath, $prefix . '/')) {
                return true;
            }
        }
        return false;
    }

    private function pruneEmptyParentDirs(string $dir, string $stopAtRoot): void
    {
        $realStop = realpath($stopAtRoot);
        $stop = $realStop !== false ? rtrim($realStop, DIRECTORY_SEPARATOR) : rtrim($stopAtRoot, DIRECTORY_SEPARATOR);

        $current = $dir;
        while ($current !== '' && $current !== $stop && str_starts_with($current, $stop . DIRECTORY_SEPARATOR)) {
            if ($this->security->isProtectedInternalPath($current)) {
                break;
            }
            $items = @scandir($current);
            if (!is_array($items) || count($items) > 2) {
                break;
            }
            if (!@rmdir($current)) {
                break;
            }
            $current = dirname($current);
        }
    }

    private function getUploadsStageDir(): string
    {
        $dir = rtrim((string) $this->config['data_dir'], DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'uploads';
        $this->security->ensureDirectory($dir);
        return $dir;
    }

    private function validateUploadId(string $raw): string
    {
        if (!preg_match('/^up_[a-f0-9]{12,32}$/', $raw)) {
            throw new \InvalidArgumentException('Invalid upload_id format.');
        }
        return $raw;
    }

    private function pruneStaleStagedUploads(string $stageDir): void
    {
        $items = @scandir($stageDir);
        if (!is_array($items)) {
            return;
        }
        $cutoff = time() - self::STAGED_TTL_SECONDS;
        foreach ($items as $item) {
            if ($item === '.' || $item === '..') {
                continue;
            }
            $full = $stageDir . DIRECTORY_SEPARATOR . $item;
            if (is_file($full) && (int) filemtime($full) < $cutoff) {
                @unlink($full);
            }
        }
    }

    /**
     * @param array<string, mixed> $entry
     */
    private function recordReleaseHistory(array $entry): void
    {
        $logFile = rtrim((string) $this->config['data_dir'], DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'releases.jsonl';
        $line = json_encode($entry, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        if (is_string($line)) {
            @file_put_contents($logFile, $line . "\n", FILE_APPEND | LOCK_EX);
        }
    }

    private function sanitizeLabel(string $raw, int $maxLength): string
    {
        $clean = preg_replace('/[\r\n\0\x00-\x1f\x7f]+/', ' ', $raw);
        $trimmed = trim(is_string($clean) ? $clean : '');
        return mb_substr($trimmed, 0, $maxLength, 'UTF-8');
    }

    private function maxZipBytes(): int
    {
        $cfg = is_array($this->config['deploy'] ?? null) ? $this->config['deploy'] : [];
        return max(1048576, (int) ($cfg['max_zip_bytes'] ?? self::DEFAULT_MAX_ZIP_BYTES));
    }

    private function maxUncompressedBytes(): int
    {
        $cfg = is_array($this->config['deploy'] ?? null) ? $this->config['deploy'] : [];
        return max(5242880, (int) ($cfg['max_uncompressed_bytes'] ?? self::DEFAULT_MAX_UNCOMPRESSED_BYTES));
    }

    private function maxSingleFileBytes(): int
    {
        $cfg = is_array($this->config['deploy'] ?? null) ? $this->config['deploy'] : [];
        return max(524288, (int) ($cfg['max_single_file_bytes'] ?? self::DEFAULT_MAX_SINGLE_FILE_BYTES));
    }

    private function maxZipFiles(): int
    {
        $cfg = is_array($this->config['deploy'] ?? null) ? $this->config['deploy'] : [];
        return max(50, min(10000, (int) ($cfg['max_zip_files'] ?? self::DEFAULT_MAX_ZIP_FILES)));
    }
}
