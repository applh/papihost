<?php
declare(strict_types=1);

namespace PapiHost;

use PapiHost\Cache\CacheStore;
use PDO;
use ZipArchive;

/**
 * Isolated per-member virtual workspaces stored outside public/ in storage/workspaces/<member_id>/.
 *
 * Each member workspace contains:
 *  - db/<name>.sqlite        Multiple named SQLite databases with strict query confinement
 *  - vfs/workspace.zip       Atomic ZIP archive serving as a portable virtual filesystem (VFS)
 */
final class WorkspaceManager
{
    private const DEFAULT_MAX_DBS = 10;
    private const DEFAULT_MAX_VFS_ENTRIES = 500;
    private const DEFAULT_MAX_FILE_BYTES = 26214400; // 25 MB
    private const DEFAULT_MAX_IMPORT_ZIP_BYTES = 52428800; // 50 MB

    /** @var array<string, mixed> */
    private array $config;
    private Security $security;
    private ?CacheStore $cacheStore;

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(Security $security, array $config, ?CacheStore $cacheStore = null)
    {
        $this->security = $security;
        $this->config = $config;
        $this->cacheStore = $cacheStore;
        $this->security->ensureDirectory($this->getWorkspacesRoot());
    }

    public function getWorkspacesRoot(): string
    {
        $configured = trim((string) ($this->config['workspaces_dir'] ?? ''));
        if ($configured !== '') {
            return rtrim($configured, DIRECTORY_SEPARATOR);
        }
        if (defined('PAPIHOST_STORAGE_DIR')) {
            return rtrim((string) PAPIHOST_STORAGE_DIR, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'workspaces';
        }
        return dirname(rtrim((string) $this->config['data_dir'], DIRECTORY_SEPARATOR)) . DIRECTORY_SEPARATOR . 'workspaces';
    }

    /**
     * Creates isolated directories, default main.sqlite, and empty workspace.zip for a member.
     */
    public function provisionWorkspace(string $memberId): void
    {
        $dirs = $this->resolveMemberDirs($memberId);
        $this->security->ensureDirectory($dirs['root']);
        $this->security->ensureDirectory($dirs['db']);
        $this->security->ensureDirectory($dirs['vfs']);

        $mainDb = $dirs['db'] . DIRECTORY_SEPARATOR . 'main.sqlite';
        if (!is_file($mainDb) && extension_loaded('pdo_sqlite')) {
            $pdo = new PDO('sqlite:' . $mainDb);
            $pdo->exec('PRAGMA busy_timeout = 5000');
            $pdo->exec('PRAGMA journal_mode = DELETE');
            $pdo = null;
        }

        if (!is_file($dirs['zip']) && class_exists(ZipArchive::class)) {
            $zip = new ZipArchive();
            if ($zip->open($dirs['zip'], ZipArchive::CREATE) === true) {
                $zip->addFromString('.workspace.json', (string) json_encode([
                    'member_id' => $memberId,
                    'created_at' => gmdate('c'),
                ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));
                $zip->close();
            }
        }
    }

    /**
     * Permanently removes a member's isolated workspace directory.
     */
    public function purgeWorkspace(string $memberId): bool
    {
        $dirs = $this->resolveMemberDirs($memberId);
        if (!is_dir($dirs['root'])) {
            return false;
        }
        $this->removeDirectoryRecursive($dirs['root']);
        $this->invalidateWorkspaceCache($memberId);
        return true;
    }

    /**
     * Lightweight usage snapshot included in member listings.
     *
     * @return array<string, mixed>
     */
    public function getUsageMetrics(string $memberId, int $quotaBytes): array
    {
        $dirs = $this->resolveMemberDirs($memberId);
        $dbFiles = $this->scanDatabaseFiles($dirs['db']);
        $dbBytes = 0;
        foreach ($dbFiles as $file) {
            $dbBytes += (int) $file['size_bytes'];
        }

        $vfsInfo = $this->inspectZipStats($dirs['zip']);
        $totalBytes = $dbBytes + $vfsInfo['archive_bytes'];

        return [
            'db_count' => count($dbFiles),
            'max_dbs' => $this->maxDbsPerMember(),
            'db_bytes' => $dbBytes,
            'vfs_entries' => $vfsInfo['entries'],
            'max_vfs_entries' => $this->maxVfsEntries(),
            'vfs_bytes' => $vfsInfo['archive_bytes'],
            'vfs_uncompressed_bytes' => $vfsInfo['uncompressed_bytes'],
            'max_single_file_bytes' => $this->maxSingleFileBytes(),
            'max_import_zip_bytes' => $this->maxImportZipBytes(),
            'total_bytes' => $totalBytes,
            'quota_bytes' => $quotaBytes,
            'usage_percent' => $quotaBytes > 0 ? round(min(100, ($totalBytes / $quotaBytes) * 100), 1) : 0.0,
        ];
    }

    /**
     * Detailed workspace status including database list and VFS summary.
     *
     * @return array<string, mixed>
     */
    public function getWorkspaceStatus(string $memberId, int $quotaBytes): array
    {
        $this->provisionWorkspace($memberId);
        $metrics = $this->getUsageMetrics($memberId, $quotaBytes);
        $dbs = $this->listDatabases($memberId, $quotaBytes);

        return [
            'member_id' => $memberId,
            'quota' => $metrics,
            'databases' => $dbs['databases'],
            'vfs_available' => class_exists(ZipArchive::class),
            'sqlite_available' => extension_loaded('pdo_sqlite'),
        ];
    }

    // -------------------------------------------------------------------------
    // SQLite Databases per Member
    // -------------------------------------------------------------------------

    /**
     * @return array<string, mixed>
     */
    public function listDatabases(string $memberId, int $quotaBytes): array
    {
        $this->provisionWorkspace($memberId);
        $dirs = $this->resolveMemberDirs($memberId);
        $files = $this->scanDatabaseFiles($dirs['db']);

        return [
            'member_id' => $memberId,
            'count' => count($files),
            'max_dbs' => $this->maxDbsPerMember(),
            'databases' => $files,
            'quota' => $this->getUsageMetrics($memberId, $quotaBytes),
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function createDatabase(string $memberId, string $dbName, int $quotaBytes): array
    {
        $this->assertWritable();
        $this->assertSqliteAvailable();
        $this->provisionWorkspace($memberId);

        $cleanName = $this->validateDbName($dbName);
        $dirs = $this->resolveMemberDirs($memberId);
        $existing = $this->scanDatabaseFiles($dirs['db']);

        $dbPath = $dirs['db'] . DIRECTORY_SEPARATOR . $cleanName . '.sqlite';
        if (is_file($dbPath)) {
            throw new \InvalidArgumentException('Database "' . $cleanName . '" already exists in this workspace.');
        }

        if (count($existing) >= $this->maxDbsPerMember()) {
            throw new \RuntimeException(
                sprintf('Maximum number of SQLite databases (%d) reached for this member.', $this->maxDbsPerMember())
            );
        }

        $usage = $this->getUsageMetrics($memberId, $quotaBytes);
        if ((int) $usage['total_bytes'] >= $quotaBytes) {
            throw new \RuntimeException('Member workspace storage quota exceeded. Free space or increase quota first.');
        }

        $pdo = new PDO('sqlite:' . $dbPath);
        $pdo->exec('PRAGMA busy_timeout = 5000');
        $pdo->exec('PRAGMA journal_mode = DELETE');
        $pdo = null;

        return [
            'member_id' => $memberId,
            'db_name' => $cleanName,
            'created' => true,
            'size_bytes' => is_file($dbPath) ? (int) filesize($dbPath) : 0,
            'quota' => $this->getUsageMetrics($memberId, $quotaBytes),
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function dropDatabase(string $memberId, string $dbName, int $quotaBytes): array
    {
        $this->assertWritable();
        $cleanName = $this->validateDbName($dbName);
        $dirs = $this->resolveMemberDirs($memberId);
        $dbPath = $dirs['db'] . DIRECTORY_SEPARATOR . $cleanName . '.sqlite';

        if (!is_file($dbPath)) {
            throw new \InvalidArgumentException('Database "' . $cleanName . '" does not exist.');
        }

        @unlink($dbPath);
        foreach (['-wal', '-shm', '-journal'] as $suffix) {
            if (is_file($dbPath . $suffix)) {
                @unlink($dbPath . $suffix);
            }
        }

        return [
            'member_id' => $memberId,
            'db_name' => $cleanName,
            'dropped' => true,
            'quota' => $this->getUsageMetrics($memberId, $quotaBytes),
        ];
    }

    /**
     * Inspects tables, describes a table, or executes a parameterized SQL query
     * inside one of a member's isolated SQLite databases.
     *
     * @param array<string, mixed> $opts
     * @return array<string, mixed>
     */
    public function queryDatabase(string $memberId, string $dbName, string $mode, array $opts, int $quotaBytes): array
    {
        $this->assertSqliteAvailable();
        $this->provisionWorkspace($memberId);

        $cleanName = $this->validateDbName($dbName !== '' ? $dbName : 'main');
        $dirs = $this->resolveMemberDirs($memberId);
        $dbPath = $dirs['db'] . DIRECTORY_SEPARATOR . $cleanName . '.sqlite';

        if (!is_file($dbPath)) {
            if ($cleanName === 'main') {
                $this->provisionWorkspace($memberId);
            } else {
                throw new \InvalidArgumentException('SQLite database "' . $cleanName . '" does not exist. Create it first.');
            }
        }

        $pdo = new PDO('sqlite:' . $dbPath, null, null, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
        ]);
        $pdo->exec('PRAGMA busy_timeout = 4000');
        $pdo->exec('PRAGMA foreign_keys = ON');

        if ($mode === 'tables') {
            $stmt = $pdo->query("SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name");
            $tables = $stmt !== false ? $stmt->fetchAll() : [];
            return [
                'member_id' => $memberId,
                'db_name' => $cleanName,
                'driver' => 'sqlite',
                'tables' => $tables,
            ];
        }

        if ($mode === 'describe') {
            $table = trim((string) ($opts['table'] ?? ''));
            if (!preg_match('/^[a-zA-Z0-9_]{1,64}$/', $table)) {
                throw new \InvalidArgumentException('Invalid SQLite table identifier.');
            }
            $stmt = $pdo->query('PRAGMA table_info("' . $table . '")');
            $columns = $stmt !== false ? $stmt->fetchAll() : [];
            return [
                'member_id' => $memberId,
                'db_name' => $cleanName,
                'table' => $table,
                'columns' => $columns,
            ];
        }

        // Execute parameterized SQL query
        $sql = ltrim((string) ($opts['sql'] ?? ''));
        if ($sql === '') {
            throw new \InvalidArgumentException('SQL query cannot be empty.');
        }

        $withoutTrailing = rtrim($sql, " \t\n\r;");
        if (str_contains($withoutTrailing, ';')) {
            throw new \InvalidArgumentException('Multiple SQL statements in a single request are not permitted.');
        }

        // Block SQLite directives that could escape the single member DB file
        if (preg_match('/\b(ATTACH|DETACH|LOAD_EXTENSION|VACUUM\s+INTO)\b/i', $withoutTrailing) === 1) {
            throw new \InvalidArgumentException('ATTACH, DETACH, LOAD_EXTENSION, and VACUUM INTO are blocked inside member workspaces.');
        }

        $isReadQuery = (bool) preg_match('/^(SELECT|EXPLAIN|PRAGMA|WITH)\b/i', $withoutTrailing);
        if (preg_match('/^WITH\b/i', $withoutTrailing) === 1 && preg_match('/\b(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP)\b/i', $withoutTrailing) === 1) {
            $isReadQuery = false;
        }
        if (!$isReadQuery) {
            $this->assertWorkspaceDbWritable();
            $usage = $this->getUsageMetrics($memberId, $quotaBytes);
            if ((int) $usage['total_bytes'] >= $quotaBytes) {
                throw new \RuntimeException('Workspace storage quota exceeded. Cannot execute write SQL.');
            }
        } elseif (preg_match('/^PRAGMA\b/i', $withoutTrailing) === 1) {
            if (
                preg_match('/^PRAGMA\s+[a-z0-9_]+\s*=/i', $withoutTrailing) === 1 ||
                !preg_match('/^PRAGMA\s+(table_info|table_xinfo|table_list|index_list|index_info|foreign_key_list|integrity_check|quick_check|page_count|page_size|freelist_count|user_version|schema_version)\b/i', $withoutTrailing)
            ) {
                throw new \InvalidArgumentException('Only read-only inspection PRAGMA statements are permitted.');
            }
        }

        $params = is_array($opts['params'] ?? null) ? $opts['params'] : [];
        $maxRows = max(1, min(500, (int) ($opts['max_rows'] ?? 100)));

        $stmt = $pdo->prepare($withoutTrailing);
        $stmt->execute($params);

        if ($isReadQuery || $stmt->columnCount() > 0) {
            $rows = [];
            $count = 0;
            $truncated = false;
            while ($row = $stmt->fetch(PDO::FETCH_ASSOC)) {
                if ($count >= $maxRows) {
                    $truncated = true;
                    break;
                }
                $rows[] = $row;
                $count++;
            }

            return [
                'member_id' => $memberId,
                'db_name' => $cleanName,
                'type' => 'resultset',
                'row_count' => count($rows),
                'truncated' => $truncated,
                'rows' => $rows,
            ];
        }

        return [
            'member_id' => $memberId,
            'db_name' => $cleanName,
            'type' => 'mutation',
            'affected_rows' => $stmt->rowCount(),
            'last_insert_id' => $pdo->lastInsertId(),
            'quota' => $this->getUsageMetrics($memberId, $quotaBytes),
        ];
    }

    // -------------------------------------------------------------------------
    // ZIP Archive Virtual Filesystem (VFS) per Member
    // -------------------------------------------------------------------------

    /**
     * Lists files stored inside the member's workspace.zip virtual filesystem.
     *
     * @return array<string, mixed>
     */
    public function listVfs(string $memberId, string $prefix, string $search, int $quotaBytes): array
    {
        $this->assertZipAvailable();
        $this->provisionWorkspace($memberId);
        $dirs = $this->resolveMemberDirs($memberId);

        $cleanPrefix = $prefix !== '' ? $this->normalizeVirtualPath($prefix, true) : '';
        $needle = strtolower(trim($search));

        return $this->withVfsLock($dirs['lock'], function () use ($dirs, $memberId, $cleanPrefix, $needle, $quotaBytes): array {
            $zip = new ZipArchive();
            $entries = [];

            if (is_file($dirs['zip']) && $zip->open($dirs['zip']) === true) {
                for ($i = 0; $i < $zip->numFiles; $i++) {
                    $stat = $zip->statIndex($i);
                    if (!is_array($stat)) {
                        continue;
                    }
                    $name = str_replace('\\', '/', (string) $stat['name']);
                    if (str_ends_with($name, '/')) {
                        continue;
                    }
                    if ($cleanPrefix !== '' && !str_starts_with($name, $cleanPrefix . '/') && $name !== $cleanPrefix) {
                        continue;
                    }
                    if ($needle !== '' && !str_contains(strtolower($name), $needle)) {
                        continue;
                    }

                    $entries[] = [
                        'path' => $name,
                        'size' => (int) ($stat['size'] ?? 0),
                        'compressed_size' => (int) ($stat['comp_size'] ?? 0),
                        'mtime' => isset($stat['mtime']) ? gmdate('c', (int) $stat['mtime']) : null,
                        'crc' => sprintf('%08x', (int) ($stat['crc'] ?? 0)),
                    ];
                }
                $zip->close();
            }

            usort($entries, static fn(array $a, array $b): int => strcmp((string) $a['path'], (string) $b['path']));

            return [
                'member_id' => $memberId,
                'prefix' => $cleanPrefix,
                'count' => count($entries),
                'entries' => $entries,
                'quota' => $this->getUsageMetrics($memberId, $quotaBytes),
            ];
        });
    }

    /**
     * Reads a file from the member's workspace.zip archive.
     *
     * @return array<string, mixed>
     */
    public function readVfsFile(string $memberId, string $virtualPath): array
    {
        $this->assertZipAvailable();
        $this->provisionWorkspace($memberId);
        $cleanPath = $this->normalizeVirtualPath($virtualPath, false);
        $dirs = $this->resolveMemberDirs($memberId);

        return $this->withVfsLock($dirs['lock'], function () use ($dirs, $memberId, $cleanPath): array {
            $zip = new ZipArchive();
            if (!is_file($dirs['zip']) || $zip->open($dirs['zip']) !== true) {
                throw new \RuntimeException('Member workspace ZIP archive could not be opened.');
            }

            try {
                $stat = $zip->statName($cleanPath);
                if (!is_array($stat)) {
                    throw new \InvalidArgumentException('File not found in workspace ZIP: ' . $cleanPath);
                }

                $size = (int) ($stat['size'] ?? 0);
                if ($size < 0 || $size > $this->maxSingleFileBytes()) {
                    throw new \RuntimeException('File exceeds maximum readable single-file size limit.');
                }

                $content = $this->readZipEntryStreamBounded(
                    $zip,
                    $cleanPath,
                    isset($stat['index']) ? (int) $stat['index'] : null,
                    $this->maxSingleFileBytes()
                );

                $isBinary = str_contains($content, "\0") || !mb_check_encoding($content, 'UTF-8');

                return [
                    'member_id' => $memberId,
                    'path' => $cleanPath,
                    'size' => strlen($content),
                    'compressed_size' => (int) ($stat['comp_size'] ?? 0),
                    'mime_type' => $this->guessMimeType($cleanPath),
                    'encoding' => $isBinary ? 'base64' : 'utf-8',
                    'content' => $isBinary ? base64_encode($content) : $content,
                    'sha256' => hash('sha256', $content),
                    'mtime' => isset($stat['mtime']) ? gmdate('c', (int) $stat['mtime']) : null,
                ];
            } finally {
                $zip->close();
            }
        });
    }

    /**
     * Atomically creates or updates a file inside the member's workspace.zip archive.
     *
     * @return array<string, mixed>
     */
    public function writeVfsFile(
        string $memberId,
        string $virtualPath,
        string $content,
        bool $isBase64,
        int $quotaBytes
    ): array {
        $this->assertWritable();
        $this->assertZipAvailable();
        $this->provisionWorkspace($memberId);

        $cleanPath = $this->normalizeVirtualPath($virtualPath, false);
        $bytes = $isBase64 ? base64_decode($content, true) : $content;
        if (!is_string($bytes)) {
            throw new \InvalidArgumentException('Invalid base64 content payload.');
        }

        if (strlen($bytes) > $this->maxSingleFileBytes()) {
            throw new \InvalidArgumentException(
                sprintf('File exceeds maximum single-file limit (%d bytes).', $this->maxSingleFileBytes())
            );
        }

        $dirs = $this->resolveMemberDirs($memberId);

        return $this->withVfsLock($dirs['lock'], function () use ($dirs, $memberId, $cleanPath, $bytes, $quotaBytes): array {
            $usageBefore = $this->getUsageMetrics($memberId, $quotaBytes);
            $zip = new ZipArchive();
            if ($zip->open($dirs['zip'], ZipArchive::CREATE) !== true) {
                throw new \RuntimeException('Unable to open member workspace ZIP archive for writing.');
            }

            try {
                $existingStat = $zip->statName($cleanPath);
                $existingSize = is_array($existingStat) ? (int) ($existingStat['size'] ?? 0) : 0;
                $isNewEntry = !is_array($existingStat);

                if ($isNewEntry && $zip->numFiles >= $this->maxVfsEntries()) {
                    throw new \RuntimeException(
                        sprintf('Workspace ZIP entry limit reached (%d files max).', $this->maxVfsEntries())
                    );
                }

                $projectedUncompressed = (int) $usageBefore['vfs_uncompressed_bytes'] - $existingSize + strlen($bytes);
                if ((int) $usageBefore['db_bytes'] + $projectedUncompressed > $quotaBytes) {
                    throw new \RuntimeException('Write rejected: workspace storage quota would be exceeded.');
                }

                if (!$zip->addFromString($cleanPath, $bytes)) {
                    throw new \RuntimeException('Failed to write entry into workspace ZIP archive.');
                }
            } finally {
                $zip->close();
            }

            $this->invalidateWorkspaceCache($memberId);

            return [
                'member_id' => $memberId,
                'path' => $cleanPath,
                'size' => strlen($bytes),
                'sha256' => hash('sha256', $bytes),
                'written' => true,
                'quota' => $this->getUsageMetrics($memberId, $quotaBytes),
            ];
        });
    }

    /**
     * Deletes a file or virtual folder prefix inside workspace.zip.
     *
     * @return array<string, mixed>
     */
    public function deleteVfsPath(string $memberId, string $virtualPath, bool $recursive, int $quotaBytes): array
    {
        $this->assertWritable();
        $this->assertZipAvailable();
        $this->provisionWorkspace($memberId);

        $cleanPath = $this->normalizeVirtualPath($virtualPath, false);
        $dirs = $this->resolveMemberDirs($memberId);

        return $this->withVfsLock($dirs['lock'], function () use ($dirs, $memberId, $cleanPath, $recursive, $quotaBytes): array {
            $zip = new ZipArchive();
            if (!is_file($dirs['zip']) || $zip->open($dirs['zip']) !== true) {
                throw new \RuntimeException('Unable to open member workspace ZIP archive.');
            }

            $deleted = [];
            try {
                if ($zip->locateName($cleanPath) !== false) {
                    $zip->deleteName($cleanPath);
                    $deleted[] = $cleanPath;
                } elseif ($recursive) {
                    $prefix = $cleanPath . '/';
                    for ($i = $zip->numFiles - 1; $i >= 0; $i--) {
                        $name = $zip->getNameIndex($i);
                        if (is_string($name) && str_starts_with(str_replace('\\', '/', $name), $prefix)) {
                            $zip->deleteIndex($i);
                            $deleted[] = $name;
                        }
                    }
                }
            } finally {
                $zip->close();
            }

            if (count($deleted) === 0) {
                throw new \InvalidArgumentException('No matching file or folder found in workspace ZIP: ' . $cleanPath);
            }

            $this->invalidateWorkspaceCache($memberId);

            return [
                'member_id' => $memberId,
                'deleted_count' => count($deleted),
                'deleted' => $deleted,
                'quota' => $this->getUsageMetrics($memberId, $quotaBytes),
            ];
        });
    }

    /**
     * Exports the member's entire workspace.zip as base64 for download or migration.
     *
     * @return array<string, mixed>
     */
    public function exportVfsZip(string $memberId, int $quotaBytes): array
    {
        $this->assertZipAvailable();
        $this->provisionWorkspace($memberId);
        $dirs = $this->resolveMemberDirs($memberId);

        return $this->withVfsLock($dirs['lock'], function () use ($dirs, $memberId, $quotaBytes): array {
            if (!is_file($dirs['zip'])) {
                throw new \RuntimeException('Workspace ZIP archive does not exist yet.');
            }
            $raw = @file_get_contents($dirs['zip']);
            if (!is_string($raw)) {
                throw new \RuntimeException('Unable to read workspace ZIP archive.');
            }
            $stats = $this->inspectZipStats($dirs['zip']);

            return [
                'member_id' => $memberId,
                'filename' => $memberId . '-workspace.zip',
                'size_bytes' => strlen($raw),
                'entries' => $stats['entries'],
                'sha256' => hash('sha256', $raw),
                'zip_base64' => base64_encode($raw),
                'quota' => $this->getUsageMetrics($memberId, $quotaBytes),
            ];
        });
    }

    /**
     * Imports a base64-encoded ZIP archive into the member's workspace VFS
     * with full Zip-Slip, symlink, entry-count, and uncompressed quota validation.
     *
     * @return array<string, mixed>
     */
    public function importVfsZip(string $memberId, string $zipBase64, string $mode, int $quotaBytes): array
    {
        $this->assertWritable();
        $this->assertZipAvailable();
        $this->provisionWorkspace($memberId);

        if (!in_array($mode, ['replace', 'merge'], true)) {
            throw new \InvalidArgumentException('Import mode must be "replace" or "merge".');
        }

        $rawZip = base64_decode($zipBase64, true);
        if (!is_string($rawZip) || strlen($rawZip) < 22) {
            throw new \InvalidArgumentException('Invalid base64 ZIP archive payload.');
        }

        if (strlen($rawZip) > $this->maxImportZipBytes()) {
            throw new \InvalidArgumentException('Uploaded ZIP archive exceeds the maximum import size limit.');
        }

        $dirs = $this->resolveMemberDirs($memberId);

        return $this->withVfsLock($dirs['lock'], function () use ($dirs, $memberId, $rawZip, $mode, $quotaBytes): array {
            $tmpUpload = $dirs['vfs'] . DIRECTORY_SEPARATOR . '.import_' . bin2hex(random_bytes(6)) . '.zip';
            $tmpClean = $dirs['vfs'] . DIRECTORY_SEPARATOR . '.clean_' . bin2hex(random_bytes(6)) . '.zip';

            try {
                if (@file_put_contents($tmpUpload, $rawZip) === false) {
                    throw new \RuntimeException('Could not stage uploaded ZIP archive.');
                }

                $src = new ZipArchive();
                if ($src->open($tmpUpload) !== true) {
                    throw new \InvalidArgumentException('Uploaded payload is not a valid ZIP archive.');
                }

                $validatedEntries = [];
                $totalIncomingBytes = 0;

                try {
                    for ($i = 0; $i < $src->numFiles; $i++) {
                        $stat = $src->statIndex($i);
                        if (!is_array($stat)) {
                            continue;
                        }
                        $rawName = (string) $stat['name'];
                        if (str_ends_with(str_replace('\\', '/', $rawName), '/')) {
                            continue;
                        }

                        // Reject POSIX symlinks and non-regular file types stored in ZIP external attributes
                        $opsys = 0;
                        $attr = 0;
                        if ($src->getExternalAttributesIndex($i, $opsys, $attr)) {
                            $posixMode = ($attr >> 16) & 0170000;
                            if ($posixMode === 0120000) {
                                throw new \InvalidArgumentException('Symbolic links inside imported ZIP archives are not allowed.');
                            }
                            if ($posixMode !== 0 && $posixMode !== 0100000) {
                                throw new \InvalidArgumentException('Non-regular file entries inside imported ZIP archives are not allowed.');
                            }
                        }

                        $cleanPath = $this->normalizeVirtualPath($rawName, false);
                        $uncompressedSize = (int) ($stat['size'] ?? 0);
                        if ($uncompressedSize < 0 || $uncompressedSize > $this->maxSingleFileBytes()) {
                            throw new \InvalidArgumentException(
                                sprintf('Imported file "%s" exceeds single-file size limit.', $cleanPath)
                            );
                        }

                        $remainingQuota = max(0, $quotaBytes - $totalIncomingBytes);
                        $entryByteCap = min($this->maxSingleFileBytes(), $remainingQuota);
                        $data = $this->readZipEntryStreamBounded($src, $rawName, $i, $entryByteCap);

                        $actualSize = strlen($data);
                        $totalIncomingBytes += $actualSize;
                        $validatedEntries[$cleanPath] = $data;

                        if (count($validatedEntries) > $this->maxVfsEntries()) {
                            throw new \InvalidArgumentException(
                                sprintf('Imported ZIP exceeds maximum file count (%d).', $this->maxVfsEntries())
                            );
                        }
                    }
                } finally {
                    $src->close();
                }

                $usage = $this->getUsageMetrics($memberId, $quotaBytes);
                $dbBytes = (int) $usage['db_bytes'];

                // Merge existing entries when mode === 'merge'
                $finalEntries = [];
                if ($mode === 'merge' && is_file($dirs['zip'])) {
                    $existingZip = new ZipArchive();
                    if ($existingZip->open($dirs['zip']) === true) {
                        try {
                            for ($i = 0; $i < $existingZip->numFiles; $i++) {
                                $name = $existingZip->getNameIndex($i);
                                if (!is_string($name) || str_ends_with($name, '/')) {
                                    continue;
                                }
                                $data = $existingZip->getFromIndex($i);
                                if (is_string($data)) {
                                    $finalEntries[$name] = $data;
                                }
                            }
                        } finally {
                            $existingZip->close();
                        }
                    }
                }

                foreach ($validatedEntries as $path => $bytes) {
                    $finalEntries[$path] = $bytes;
                }

                if (count($finalEntries) > $this->maxVfsEntries()) {
                    throw new \RuntimeException(
                        sprintf('Combined workspace files (%d) exceed max entry limit (%d).', count($finalEntries), $this->maxVfsEntries())
                    );
                }

                $finalTotalBytes = 0;
                foreach ($finalEntries as $bytes) {
                    $finalTotalBytes += strlen($bytes);
                }
                if ($dbBytes + $finalTotalBytes > $quotaBytes) {
                    throw new \RuntimeException('Import rejected: resulting workspace would exceed member storage quota.');
                }

                // Re-pack cleanly into a fresh ZIP archive and swap atomically
                $dest = new ZipArchive();
                if ($dest->open($tmpClean, ZipArchive::CREATE | ZipArchive::OVERWRITE) !== true) {
                    throw new \RuntimeException('Could not build clean workspace ZIP archive.');
                }
                foreach ($finalEntries as $path => $bytes) {
                    $dest->addFromString($path, $bytes);
                }
                $dest->close();

                if (!@rename($tmpClean, $dirs['zip'])) {
                    throw new \RuntimeException('Could not commit imported workspace ZIP archive.');
                }

                $this->invalidateWorkspaceCache($memberId);

                return [
                    'member_id' => $memberId,
                    'mode' => $mode,
                    'imported_entries' => count($validatedEntries),
                    'total_entries' => count($finalEntries),
                    'quota' => $this->getUsageMetrics($memberId, $quotaBytes),
                ];
            } finally {
                if (is_file($tmpUpload)) {
                    @unlink($tmpUpload);
                }
                if (is_file($tmpClean)) {
                    @unlink($tmpClean);
                }
            }
        });
    }

    // -------------------------------------------------------------------------
    // Helpers & Guardrails
    // -------------------------------------------------------------------------

    /**
     * @return array{root: string, db: string, vfs: string, zip: string, lock: string}
     */
    private function resolveMemberDirs(string $memberId): array
    {
        $cleanId = strtolower(trim($memberId));
        if (!preg_match('/^[a-z0-9][a-z0-9_-]{1,47}$/', $cleanId)) {
            throw new \InvalidArgumentException('Invalid member ID.');
        }

        $base = $this->getWorkspacesRoot();
        $root = $base . DIRECTORY_SEPARATOR . $cleanId;
        $vfsDir = $root . DIRECTORY_SEPARATOR . 'vfs';

        return [
            'root' => $root,
            'db' => $root . DIRECTORY_SEPARATOR . 'db',
            'vfs' => $vfsDir,
            'zip' => $vfsDir . DIRECTORY_SEPARATOR . 'workspace.zip',
            'lock' => $vfsDir . DIRECTORY_SEPARATOR . '.vfs.lock',
        ];
    }

    private function validateDbName(string $raw): string
    {
        $name = strtolower(trim($raw));
        $name = preg_replace('/\.sqlite3?$/i', '', $name) ?? $name;
        if (!preg_match('/^[a-z0-9][a-z0-9_-]{0,39}$/', $name)) {
            throw new \InvalidArgumentException(
                'Database name must be 1-40 lowercase letters, digits, underscores, or hyphens.'
            );
        }
        return $name;
    }

    private function normalizeVirtualPath(string $raw, bool $allowEmpty): string
    {
        if (str_contains($raw, "\0") || preg_match('/[\x00-\x1f\x7f]/', $raw) === 1) {
            throw new \InvalidArgumentException('Virtual path contains forbidden control characters.');
        }

        $normalized = str_replace('\\', '/', trim($raw));
        if (preg_match('/^[a-zA-Z]:/', $normalized) === 1) {
            throw new \InvalidArgumentException('Absolute drive paths are not allowed inside workspace ZIP.');
        }
        $normalized = trim($normalized, '/');

        if ($normalized === '') {
            if ($allowEmpty) {
                return '';
            }
            throw new \InvalidArgumentException('Virtual file path cannot be empty.');
        }

        if (strlen($normalized) > 240) {
            throw new \InvalidArgumentException('Virtual path exceeds 240 characters.');
        }

        $segments = explode('/', $normalized);
        $cleanSegments = [];
        foreach ($segments as $segment) {
            if ($segment === '' || $segment === '.') {
                continue;
            }
            if ($segment === '..') {
                throw new \InvalidArgumentException('Directory traversal ("..") is blocked inside workspace ZIP.');
            }
            $cleanSegments[] = $segment;
        }

        if (count($cleanSegments) === 0) {
            if ($allowEmpty) {
                return '';
            }
            throw new \InvalidArgumentException('Virtual file path is invalid.');
        }

        return implode('/', $cleanSegments);
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    private function scanDatabaseFiles(string $dbDir): array
    {
        if (!is_dir($dbDir)) {
            return [];
        }
        $items = @scandir($dbDir);
        if (!is_array($items)) {
            return [];
        }

        $result = [];
        foreach ($items as $item) {
            if (!str_ends_with($item, '.sqlite')) {
                continue;
            }
            $full = $dbDir . DIRECTORY_SEPARATOR . $item;
            if (!is_file($full)) {
                continue;
            }
            $name = substr($item, 0, -7);
            $result[] = [
                'name' => $name,
                'filename' => $item,
                'size_bytes' => (int) filesize($full),
                'modified_at' => gmdate('c', (int) filemtime($full)),
            ];
        }

        usort($result, static fn(array $a, array $b): int => strcmp((string) $a['name'], (string) $b['name']));
        return $result;
    }

    /**
     * @return array{entries: int, archive_bytes: int, uncompressed_bytes: int}
     */
    private function inspectZipStats(string $zipPath): array
    {
        if (!is_file($zipPath)) {
            return ['entries' => 0, 'archive_bytes' => 0, 'uncompressed_bytes' => 0];
        }
        $archiveBytes = (int) filesize($zipPath);
        if (!class_exists(ZipArchive::class)) {
            return ['entries' => 0, 'archive_bytes' => $archiveBytes, 'uncompressed_bytes' => 0];
        }

        $zip = new ZipArchive();
        if ($zip->open($zipPath) !== true) {
            return ['entries' => 0, 'archive_bytes' => $archiveBytes, 'uncompressed_bytes' => 0];
        }

        $entries = 0;
        $uncompressed = 0;
        for ($i = 0; $i < $zip->numFiles; $i++) {
            $stat = $zip->statIndex($i);
            if (!is_array($stat)) {
                continue;
            }
            if (str_ends_with(str_replace('\\', '/', (string) $stat['name']), '/')) {
                continue;
            }
            $entries++;
            $uncompressed += (int) ($stat['size'] ?? 0);
        }
        $zip->close();

        return [
            'entries' => $entries,
            'archive_bytes' => $archiveBytes,
            'uncompressed_bytes' => $uncompressed,
        ];
    }

    /**
     * @template T
     * @param callable(): T $callback
     * @return T
     */
    private function withVfsLock(string $lockFile, callable $callback): mixed
    {
        $fp = @fopen($lockFile, 'c+');
        if ($fp === false) {
            return $callback();
        }
        flock($fp, LOCK_EX);
        try {
            return $callback();
        } finally {
            flock($fp, LOCK_UN);
            fclose($fp);
        }
    }

    private function removeDirectoryRecursive(string $dir): void
    {
        $items = @scandir($dir);
        if (!is_array($items)) {
            return;
        }
        foreach ($items as $item) {
            if ($item === '.' || $item === '..') {
                continue;
            }
            $path = $dir . DIRECTORY_SEPARATOR . $item;
            if (is_dir($path) && !is_link($path)) {
                $this->removeDirectoryRecursive($path);
            } else {
                @unlink($path);
            }
        }
        @rmdir($dir);
    }

    private function maxDbsPerMember(): int
    {
        $ws = is_array($this->config['workspaces'] ?? null) ? $this->config['workspaces'] : [];
        return max(1, min(50, (int) ($ws['max_dbs_per_member'] ?? self::DEFAULT_MAX_DBS)));
    }

    private function maxVfsEntries(): int
    {
        $ws = is_array($this->config['workspaces'] ?? null) ? $this->config['workspaces'] : [];
        return max(10, min(5000, (int) ($ws['max_vfs_entries'] ?? self::DEFAULT_MAX_VFS_ENTRIES)));
    }

    private function maxSingleFileBytes(): int
    {
        $ws = is_array($this->config['workspaces'] ?? null) ? $this->config['workspaces'] : [];
        return max(65536, (int) ($ws['max_single_file_bytes'] ?? self::DEFAULT_MAX_FILE_BYTES));
    }

    private function maxImportZipBytes(): int
    {
        $ws = is_array($this->config['workspaces'] ?? null) ? $this->config['workspaces'] : [];
        return max(1048576, (int) ($ws['max_import_zip_bytes'] ?? self::DEFAULT_MAX_IMPORT_ZIP_BYTES));
    }

    private function assertWritable(): void
    {
        if ($this->security->isReadOnly()) {
            throw new \RuntimeException('Host is in read_only mode. Workspace mutations are disabled.');
        }
    }

    private function assertWorkspaceDbWritable(): void
    {
        $this->assertWritable();
        $ws = is_array($this->config['workspaces'] ?? null) ? $this->config['workspaces'] : [];
        if (($ws['allow_db_writes'] ?? true) === false) {
            throw new \RuntimeException('Member workspace SQLite writes are disabled in config/config.php.');
        }
    }

    private function assertZipAvailable(): void
    {
        if (!class_exists(ZipArchive::class)) {
            throw new \RuntimeException('PHP zip extension (ZipArchive) is required for member virtual filesystems.');
        }
    }

    private function assertSqliteAvailable(): void
    {
        if (!extension_loaded('pdo_sqlite')) {
            throw new \RuntimeException('PHP pdo_sqlite extension is required for member SQLite databases.');
        }
    }

    /**
     * Streams a ZIP entry in 64 KB chunks while enforcing an actual decompressed byte cap
     * so forged-header Zip Bombs abort immediately without exhausting PHP memory.
     */
    private function readZipEntryStreamBounded(ZipArchive $zip, string $entryName, ?int $index, int $maxBytes): string
    {
        $stream = ($index !== null && method_exists($zip, 'getStreamIndex'))
            ? $zip->getStreamIndex($index)
            : $zip->getStream($entryName);

        if (!is_resource($stream)) {
            throw new \RuntimeException('Could not open stream for ZIP entry "' . $entryName . '".');
        }

        $buffer = '';
        $total = 0;

        try {
            while (!feof($stream)) {
                $chunk = fread($stream, 65536);
                if ($chunk === false) {
                    throw new \RuntimeException('Failed reading stream for ZIP entry "' . $entryName . '".');
                }
                if ($chunk === '') {
                    $meta = stream_get_meta_data($stream);
                    if ($meta['eof']) {
                        break;
                    }
                    continue;
                }

                $total += strlen($chunk);
                if ($total > $maxBytes) {
                    throw new \InvalidArgumentException(
                        sprintf('ZIP entry "%s" exceeded maximum allowed decompressed size (%d bytes).', $entryName, $maxBytes)
                    );
                }

                $buffer .= $chunk;
            }
        } finally {
            @fclose($stream);
        }

        return $buffer;
    }

    private function invalidateWorkspaceCache(string $memberId): void
    {
        if ($this->cacheStore === null) {
            return;
        }

        $cleanId = strtolower(trim($memberId));
        if ($cleanId === '') {
            return;
        }

        try {
            $this->cacheStore->invalidateBySource('workspace:' . $cleanId);
        } catch (\Throwable) {
            // Best-effort proactive cleanup: versioned sourceHash keys still prevent stale reads.
        }
    }

    private function guessMimeType(string $virtualPath): string
    {
        $ext = strtolower(pathinfo($virtualPath, PATHINFO_EXTENSION));
        return match ($ext) {
            'png' => 'image/png',
            'jpg', 'jpeg' => 'image/jpeg',
            'webp' => 'image/webp',
            'gif' => 'image/gif',
            'avif' => 'image/avif',
            'bmp' => 'image/bmp',
            'ico' => 'image/x-icon',
            'svg' => 'image/svg+xml',
            'mp4', 'm4v' => 'video/mp4',
            'webm' => 'video/webm',
            'mov' => 'video/quicktime',
            'ogv' => 'video/ogg',
            'mp3' => 'audio/mpeg',
            'wav' => 'audio/wav',
            'ogg' => 'audio/ogg',
            'm4a' => 'audio/mp4',
            'aac' => 'audio/aac',
            'flac' => 'audio/flac',
            'opus' => 'audio/opus',
            'pdf' => 'application/pdf',
            'json' => 'application/json',
            'md', 'markdown' => 'text/markdown',
            'csv' => 'text/csv',
            'txt', 'log' => 'text/plain',
            default => 'application/octet-stream',
        };
    }
}
