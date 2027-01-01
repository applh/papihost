<?php
declare(strict_types=1);

namespace PapiHost;

use PapiHost\Cache\CacheStore;
use PapiHost\Core\BinaryUploadValidator;
use PapiHost\Core\SqlGuard;
use PapiHost\Core\SqliteConnectionFactory;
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
    private const DEFAULT_MAX_BATCH_FILES = 100;
    private const DEFAULT_MAX_FILE_BYTES = 26214400; // 25 MB
    private const DEFAULT_MAX_IMPORT_ZIP_BYTES = 52428800; // 50 MB
    public const MAX_BATCH_OPERATIONS = 50;
    public const MAX_CHANGES_LIMIT = 200;

    /**
     * Strict MIME allowlist permitted for optional `disposition=inline` preview downloads.
     * Script-capable formats (HTML, SVG, XML, JS) are never allowed inline.
     *
     * @var array<string, true>
     */
    public const SAFE_INLINE_PREVIEW_MIMES = [
        'image/png' => true,
        'image/jpeg' => true,
        'image/webp' => true,
        'application/pdf' => true,
    ];

    /**
     * Returns true strictly for static image/PDF types safe for sandboxed inline preview.
     */
    public static function isSafeInlinePreviewMime(string $mimeType): bool
    {
        $primary = strtolower(trim(explode(';', $mimeType, 2)[0]));
        return $primary !== '' && isset(self::SAFE_INLINE_PREVIEW_MIMES[$primary]);
    }

    /**
     * Validates and normalizes download disposition (`attachment` | `inline`) against resolved MIME type.
     */
    public static function normalizeDownloadDisposition(?string $disposition, string $mimeType): string
    {
        $clean = strtolower(trim((string) ($disposition ?? 'attachment')));
        if ($clean === '' || $clean === 'attachment') {
            return 'attachment';
        }
        if ($clean !== 'inline') {
            throw new McpException(
                McpException::VALIDATION_ERROR,
                'disposition must be "attachment" or "inline".',
                ['disposition' => $clean],
                400
            );
        }
        if (!self::isSafeInlinePreviewMime($mimeType)) {
            throw new McpException(
                McpException::VALIDATION_ERROR,
                sprintf(
                    'Inline preview disposition is only permitted for PNG, JPEG, WEBP, and PDF files (resolved MIME: %s).',
                    $mimeType
                ),
                ['mime_type' => $mimeType],
                400
            );
        }
        return 'inline';
    }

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
     * Host-level workspace upload limit defaults (useful for admin callers reading mcp://quotas
     * without a bound member workspace).
     *
     * @return array<string, mixed>
     */
    public function getUploadLimits(?int $quotaBytes = null): array
    {
        $resolvedQuota = $quotaBytes ?? MemberManager::DEFAULT_QUOTA_BYTES;
        return [
            'max_single_file_bytes' => $this->maxSingleFileBytes(),
            'max_import_zip_bytes' => $this->maxImportZipBytes(),
            'max_vfs_entries' => $this->maxVfsEntries(),
            'workspace_quota_bytes' => $resolvedQuota,
            'disallowed_extensions' => BinaryUploadValidator::disallowedExtensions(),
        ];
    }

    /**
     * Lightweight usage snapshot included in member listings, workspace.status, and mcp://quotas.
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
        $freeBytes = max(0, $quotaBytes - $totalBytes);
        $activeFileCount = $this->countActiveVfsEntries($dirs, $vfsInfo['entries']);
        $maxSingleFileBytes = $this->maxSingleFileBytes();
        $disallowedExtensions = BinaryUploadValidator::disallowedExtensions();

        return [
            'db_count' => count($dbFiles),
            'max_dbs' => $this->maxDbsPerMember(),
            'db_bytes' => $dbBytes,
            'vfs_entries' => $vfsInfo['entries'],
            'active_file_count' => $activeFileCount,
            'max_vfs_entries' => $this->maxVfsEntries(),
            'vfs_bytes' => $vfsInfo['archive_bytes'],
            'vfs_uncompressed_bytes' => $vfsInfo['uncompressed_bytes'],
            'max_single_file_bytes' => $maxSingleFileBytes,
            'max_import_zip_bytes' => $this->maxImportZipBytes(),
            'total_bytes' => $totalBytes,
            'used_bytes' => $totalBytes,
            'quota_bytes' => $quotaBytes,
            'workspace_quota_bytes' => $quotaBytes,
            'free_bytes' => $freeBytes,
            'usage_percent' => $quotaBytes > 0 ? round(min(100, ($totalBytes / $quotaBytes) * 100), 1) : 0.0,
            'disallowed_extensions' => $disallowedExtensions,
        ];
    }

    /**
     * Detailed workspace status including database list, quota metrics, and upload limits.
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
            'upload_limits' => [
                'max_single_file_bytes' => $metrics['max_single_file_bytes'],
                'max_import_zip_bytes' => $metrics['max_import_zip_bytes'],
                'max_vfs_entries' => $metrics['max_vfs_entries'],
                'workspace_quota_bytes' => $metrics['workspace_quota_bytes'],
                'used_bytes' => $metrics['used_bytes'],
                'free_bytes' => $metrics['free_bytes'],
                'active_file_count' => $metrics['active_file_count'],
                'disallowed_extensions' => $metrics['disallowed_extensions'],
            ],
            'databases' => $dbs['databases'],
            'vfs_available' => class_exists(ZipArchive::class),
            'sqlite_available' => extension_loaded('pdo_sqlite'),
        ];
    }

    /**
     * Counts non-expired active VFS files without mutating disk (safe in read-only mode).
     *
     * @param array{root: string, db: string, vfs: string, zip: string, lock: string} $dirs
     */
    private function countActiveVfsEntries(array $dirs, int $totalZipEntries): int
    {
        if ($totalZipEntries <= 0) {
            return 0;
        }
        try {
            $pdo = $this->openVfsMetaDb($dirs);
            if ($pdo === null) {
                return $totalZipEntries;
            }
            $stmt = $pdo->prepare('SELECT COUNT(*) FROM vfs_meta WHERE expires_at IS NOT NULL AND expires_at <= ?');
            $stmt->execute([time()]);
            $expiredCount = (int) $stmt->fetchColumn();
            return max(0, $totalZipEntries - $expiredCount);
        } catch (\Throwable) {
            return $totalZipEntries;
        }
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

        $autoCreate = (bool) ($opts['auto_create'] ?? false);
        if (!is_file($dbPath)) {
            if ($cleanName === 'main') {
                $this->provisionWorkspace($memberId);
            } elseif ($autoCreate && !((bool) ($opts['read_only'] ?? false))) {
                $this->createDatabase($memberId, $cleanName, $quotaBytes);
            } else {
                throw new McpException(
                    McpException::DB_NOT_FOUND,
                    'SQLite database "' . $cleanName . '" does not exist. Create it first or pass auto_create=true.',
                    ['db_name' => $cleanName],
                    404
                );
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
        $analysis = SqlGuard::inspect((string) ($opts['sql'] ?? ''), 'sqlite');
        if ($analysis['blocked_reason'] !== null) {
            throw new \InvalidArgumentException($analysis['blocked_reason']);
        }

        $withoutTrailing = $analysis['sql'];
        $isReadQuery = $analysis['is_read_only'];

        if ($analysis['is_pragma'] && !$analysis['pragma_allowed']) {
            throw new \InvalidArgumentException('Only read-only inspection PRAGMA statements are permitted.');
        }

        if (!$isReadQuery) {
            $this->assertWorkspaceDbWritable();
            $usage = $this->getUsageMetrics($memberId, $quotaBytes);
            if ((int) $usage['total_bytes'] >= $quotaBytes) {
                throw new \RuntimeException('Workspace storage quota exceeded. Cannot execute write SQL.');
            }
        }

        $forceReadOnly = (bool) ($opts['read_only'] ?? false);
        $dryRun = (bool) ($opts['dry_run'] ?? false);
        if ($forceReadOnly) {
            $pdo->exec('PRAGMA query_only = ON');
            if (!$isReadQuery) {
                throw new McpException(
                    McpException::FORBIDDEN,
                    'Write SQL statement blocked because read_only=true (PRAGMA query_only = ON).',
                    ['db_name' => $cleanName],
                    403
                );
            }
        }

        if ($dryRun && !$isReadQuery) {
            $pdo->prepare($withoutTrailing);
            return [
                'dry_run' => true,
                'member_id' => $memberId,
                'db_name' => $cleanName,
                'type' => 'mutation',
                'validated' => true,
            ];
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

    /**
     * Driver-enforced read-only SQLite query (`PRAGMA query_only = ON`).
     *
     * @param array<int|string, mixed> $params
     * @return array<string, mixed>
     */
    public function queryDatabaseReadOnly(
        string $memberId,
        string $dbName,
        string $sql,
        array $params,
        int $maxRows,
        int $quotaBytes
    ): array {
        return $this->queryDatabase(
            $memberId,
            $dbName,
            'query',
            [
                'sql' => $sql,
                'params' => $params,
                'max_rows' => $maxRows,
                'read_only' => true,
            ],
            $quotaBytes
        );
    }

    /**
     * Executes an atomic multi-statement parameterized SQLite batch inside BEGIN IMMEDIATE (MCP v1.4).
     *
     * @param array<int, mixed> $statements
     * @return array<string, mixed>
     */
    public function batchDatabase(
        string $memberId,
        string $dbName,
        array $statements,
        bool $autoCreate,
        bool $dryRun,
        bool $readOnly,
        int $quotaBytes
    ): array {
        $this->assertSqliteAvailable();
        $this->provisionWorkspace($memberId);

        if (count($statements) === 0) {
            throw new McpException(McpException::VALIDATION_ERROR, 'statements array must contain at least 1 statement.');
        }
        if (count($statements) > 250) {
            throw new McpException(McpException::VALIDATION_ERROR, 'Maximum 250 statements per SQLite batch.');
        }

        $cleanName = $this->validateDbName($dbName !== '' ? $dbName : 'main');
        $dirs = $this->resolveMemberDirs($memberId);
        $dbPath = $dirs['db'] . DIRECTORY_SEPARATOR . $cleanName . '.sqlite';

        if (!is_file($dbPath)) {
            if ($cleanName === 'main') {
                $this->provisionWorkspace($memberId);
            } elseif ($autoCreate && !$readOnly && !$dryRun) {
                $this->createDatabase($memberId, $cleanName, $quotaBytes);
            } elseif ($autoCreate && $dryRun) {
                return [
                    'dry_run' => true,
                    'member_id' => $memberId,
                    'db_name' => $cleanName,
                    'would_auto_create' => true,
                    'statement_count' => count($statements),
                    'committed' => false,
                ];
            } else {
                throw new McpException(
                    McpException::DB_NOT_FOUND,
                    'SQLite database "' . $cleanName . '" does not exist.',
                    ['db_name' => $cleanName],
                    404
                );
            }
        }

        $normalized = [];
        $hasWrites = false;
        foreach ($statements as $idx => $item) {
            if (!is_array($item)) {
                throw new McpException(McpException::VALIDATION_ERROR, "Batch statement #{$idx} must be an object with { sql, params? }.");
            }
            $analysis = SqlGuard::inspect((string) ($item['sql'] ?? ''), 'sqlite');
            if ($analysis['blocked_reason'] !== null) {
                $isEscape = str_contains($analysis['blocked_reason'], 'ATTACH');
                throw new McpException(
                    $isEscape ? McpException::FORBIDDEN : McpException::VALIDATION_ERROR,
                    "Batch statement #{$idx}: " . $analysis['blocked_reason'],
                    [],
                    $isEscape ? 403 : 400
                );
            }
            if ($analysis['is_pragma'] && !$analysis['pragma_allowed']) {
                throw new McpException(
                    McpException::FORBIDDEN,
                    "Batch statement #{$idx}: only read-only inspection PRAGMA statements are permitted.",
                    [],
                    403
                );
            }
            $isRead = $analysis['is_read_only'];
            if (!$isRead) {
                $hasWrites = true;
            }
            $normalized[] = [
                'sql' => $analysis['sql'],
                'params' => is_array($item['params'] ?? null) ? $item['params'] : [],
                'is_read' => $isRead,
            ];
        }

        if ($hasWrites) {
            if ($readOnly) {
                throw new McpException(McpException::FORBIDDEN, 'Batch contains write statements while read_only=true.', [], 403);
            }
            $this->assertWorkspaceDbWritable();
            $usage = $this->getUsageMetrics($memberId, $quotaBytes);
            if ((int) $usage['total_bytes'] >= $quotaBytes) {
                throw new McpException(McpException::QUOTA_EXCEEDED, 'Workspace storage quota exceeded.');
            }
        }

        $pdo = new PDO('sqlite:' . $dbPath, null, null, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
        ]);
        $pdo->exec('PRAGMA busy_timeout = 5000');
        $pdo->exec('PRAGMA foreign_keys = ON');
        if ($readOnly) {
            $pdo->exec('PRAGMA query_only = ON');
        }

        if ($dryRun) {
            foreach ($normalized as $entry) {
                $pdo->prepare($entry['sql']);
            }
            return [
                'dry_run' => true,
                'member_id' => $memberId,
                'db_name' => $cleanName,
                'statement_count' => count($normalized),
                'has_writes' => $hasWrites,
                'committed' => false,
            ];
        }

        $results = [];
        $pdo->exec($hasWrites ? 'BEGIN IMMEDIATE' : 'BEGIN');
        try {
            foreach ($normalized as $idx => $entry) {
                $stmt = $pdo->prepare($entry['sql']);
                $stmt->execute($entry['params']);
                if ($entry['is_read'] || $stmt->columnCount() > 0) {
                    $rows = [];
                    $count = 0;
                    $truncated = false;
                    while ($row = $stmt->fetch(PDO::FETCH_ASSOC)) {
                        if ($count >= 500) {
                            $truncated = true;
                            break;
                        }
                        $rows[] = $row;
                        $count++;
                    }
                    $results[] = [
                        'index' => $idx,
                        'type' => 'resultset',
                        'row_count' => count($rows),
                        'truncated' => $truncated,
                        'rows' => $rows,
                    ];
                } else {
                    $results[] = [
                        'index' => $idx,
                        'type' => 'mutation',
                        'affected_rows' => $stmt->rowCount(),
                        'last_insert_id' => $pdo->lastInsertId(),
                    ];
                }
            }
            $pdo->exec('COMMIT');
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->exec('ROLLBACK');
            }
            throw new McpException(
                McpException::INTERNAL_ERROR,
                'SQLite batch rolled back: ' . $e->getMessage(),
                ['rolled_back' => true, 'db_name' => $cleanName],
                400,
                $e
            );
        }

        return [
            'member_id' => $memberId,
            'db_name' => $cleanName,
            'statement_count' => count($results),
            'committed' => true,
            'results' => $results,
            'quota' => $this->getUsageMetrics($memberId, $quotaBytes),
        ];
    }

    /**
     * Returns SQLite metadata, page stats, table counts, journal mode, and FTS5 capability (MCP v1.4).
     *
     * @return array<string, mixed>
     */
    public function getDatabaseInfo(string $memberId, string $dbName): array
    {
        $this->assertSqliteAvailable();
        $this->provisionWorkspace($memberId);
        $cleanName = $this->validateDbName($dbName !== '' ? $dbName : 'main');
        $dirs = $this->resolveMemberDirs($memberId);
        $dbPath = $dirs['db'] . DIRECTORY_SEPARATOR . $cleanName . '.sqlite';

        if (!is_file($dbPath)) {
            throw new McpException(McpException::DB_NOT_FOUND, 'SQLite database "' . $cleanName . '" does not exist.', ['db_name' => $cleanName], 404);
        }

        $pdo = new PDO('sqlite:' . $dbPath, null, null, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        ]);
        $pdo->exec('PRAGMA query_only = ON');

        $sqliteVersion = (string) $pdo->query('SELECT sqlite_version()')->fetchColumn();
        $pageCount = (int) $pdo->query('PRAGMA page_count')->fetchColumn();
        $pageSize = (int) $pdo->query('PRAGMA page_size')->fetchColumn();
        $freelistCount = (int) $pdo->query('PRAGMA freelist_count')->fetchColumn();
        $journalMode = (string) $pdo->query('PRAGMA journal_mode')->fetchColumn();
        $userVersion = (int) $pdo->query('PRAGMA user_version')->fetchColumn();

        $fts5Supported = false;
        try {
            $compileOpts = $pdo->query('PRAGMA compile_options')->fetchAll(PDO::FETCH_COLUMN);
            if (is_array($compileOpts)) {
                foreach ($compileOpts as $opt) {
                    if (stripos((string) $opt, 'ENABLE_FTS5') !== false) {
                        $fts5Supported = true;
                        break;
                    }
                }
            }
        } catch (\Throwable) {
            $fts5Supported = false;
        }

        $tablesStmt = $pdo->query("SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name");
        $tablesRaw = $tablesStmt !== false ? $tablesStmt->fetchAll() : [];
        $tables = [];
        foreach ($tablesRaw as $t) {
            $tName = (string) $t['name'];
            $rowCount = null;
            if ((string) $t['type'] === 'table' && preg_match('/^[a-zA-Z0-9_]+$/', $tName) === 1) {
                try {
                    $rowCount = (int) $pdo->query('SELECT COUNT(*) FROM "' . $tName . '"')->fetchColumn();
                } catch (\Throwable) {
                    $rowCount = null;
                }
            }
            $tables[] = [
                'name' => $tName,
                'type' => (string) $t['type'],
                'row_count' => $rowCount,
            ];
        }

        return [
            'member_id' => $memberId,
            'db_name' => $cleanName,
            'sqlite_version' => $sqliteVersion,
            'size_bytes' => (int) (@filesize($dbPath) ?: 0),
            'page_count' => $pageCount,
            'page_size' => $pageSize,
            'freelist_count' => $freelistCount,
            'journal_mode' => $journalMode,
            'user_version' => $userVersion,
            'fts5_supported' => $fts5Supported,
            'table_count' => count($tables),
            'tables' => $tables,
            'mtime' => gmdate('c', (int) (@filemtime($dbPath) ?: time())),
        ];
    }

    /**
     * Snapshots a member SQLite database directly into the member's ZIP VFS (MCP v1.4).
     *
     * @return array<string, mixed>
     */
    public function backupDatabaseToVfs(
        string $memberId,
        string $dbName,
        string $vfsPath,
        bool $dryRun,
        int $quotaBytes
    ): array {
        $this->assertWritable();
        $this->assertSqliteAvailable();
        $this->assertZipAvailable();
        $this->provisionWorkspace($memberId);

        $cleanName = $this->validateDbName($dbName !== '' ? $dbName : 'main');
        $targetPath = trim($vfsPath) !== ''
            ? $this->normalizeVirtualPath($vfsPath, false)
            : ('backups/' . $cleanName . '-' . gmdate('Ymd-His') . '.sqlite');

        $dirs = $this->resolveMemberDirs($memberId);
        $dbPath = $dirs['db'] . DIRECTORY_SEPARATOR . $cleanName . '.sqlite';
        if (!is_file($dbPath)) {
            throw new McpException(McpException::DB_NOT_FOUND, 'SQLite database "' . $cleanName . '" does not exist.', ['db_name' => $cleanName], 404);
        }

        $sizeBytes = (int) (@filesize($dbPath) ?: 0);
        if ($dryRun) {
            return [
                'dry_run' => true,
                'member_id' => $memberId,
                'db_name' => $cleanName,
                'vfs_path' => $targetPath,
                'estimated_bytes' => $sizeBytes,
            ];
        }

        // Flush WAL if any before snapshotting
        try {
            $pdo = new PDO('sqlite:' . $dbPath);
            $pdo->exec('PRAGMA wal_checkpoint(TRUNCATE)');
            $pdo = null;
        } catch (\Throwable) {
            // Best-effort checkpoint
        }

        $bytes = @file_get_contents($dbPath);
        if (!is_string($bytes)) {
            throw new McpException(McpException::INTERNAL_ERROR, 'Unable to read SQLite database file for backup.');
        }

        $writeRes = $this->writeVfsFile($memberId, $targetPath, base64_encode($bytes), true, $quotaBytes);
        return [
            'member_id' => $memberId,
            'db_name' => $cleanName,
            'vfs_path' => $targetPath,
            'size_bytes' => strlen($bytes),
            'sha256' => $writeRes['sha256'] ?? hash('sha256', $bytes),
            'quota' => $writeRes['quota'] ?? $this->getUsageMetrics($memberId, $quotaBytes),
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
            $this->pruneExpiredVfsEntries($dirs);
            $metaMap = $this->loadVfsMetaMap($dirs);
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

                    $meta = $metaMap[$name] ?? null;
                    $mtime = isset($stat['mtime']) ? gmdate('c', (int) $stat['mtime']) : null;
                    $entries[] = [
                        'path' => $name,
                        'size' => (int) ($stat['size'] ?? 0),
                        'compressed_size' => (int) ($stat['comp_size'] ?? 0),
                        'mime_type' => is_array($meta) ? (string) $meta['mime_type'] : $this->guessMimeType($name),
                        'sha256' => is_array($meta) && isset($meta['sha256']) ? (string) $meta['sha256'] : null,
                        'mtime' => $mtime,
                        'updated_at' => is_array($meta) && isset($meta['updated_at']) ? (string) $meta['updated_at'] : $mtime,
                        'expires_at' => is_array($meta) && $meta['expires_at'] !== null ? gmdate('c', (int) $meta['expires_at']) : null,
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
     * Supports MCP v1.4 optimistic concurrency (if_match SHA-256), overwrite=false,
     * ttl_seconds expiration, and dry_run preflight validation.
     *
     * @param array<string, mixed> $options
     * @return array<string, mixed>
     */
    public function writeVfsFile(
        string $memberId,
        string $virtualPath,
        string $content,
        bool $isBase64,
        int $quotaBytes,
        array $options = []
    ): array {
        $this->assertWritable();
        $this->assertZipAvailable();
        $this->provisionWorkspace($memberId);

        $cleanPath = $this->normalizeVirtualPath($virtualPath, false);
        $bytes = $isBase64 ? base64_decode($content, true) : $content;
        if (!is_string($bytes)) {
            throw new McpException(McpException::VALIDATION_ERROR, 'Invalid base64 content payload.');
        }

        if (strlen($bytes) > $this->maxSingleFileBytes()) {
            throw new McpException(
                McpException::QUOTA_EXCEEDED,
                sprintf('File exceeds maximum single-file limit (%d bytes).', $this->maxSingleFileBytes())
            );
        }

        $ifMatch = isset($options['if_match']) && is_string($options['if_match']) ? strtolower(trim($options['if_match'])) : '';
        $overwrite = array_key_exists('overwrite', $options) ? (bool) $options['overwrite'] : true;
        $ttlSeconds = isset($options['ttl_seconds']) && is_numeric($options['ttl_seconds']) ? (int) $options['ttl_seconds'] : null;
        $dryRun = (bool) ($options['dry_run'] ?? false);

        if ($ttlSeconds !== null && ($ttlSeconds < 1 || $ttlSeconds > 31536000)) {
            throw new McpException(McpException::VALIDATION_ERROR, 'ttl_seconds must be between 1 and 31536000.');
        }

        $dirs = $this->resolveMemberDirs($memberId);

        return $this->withVfsLock($dirs['lock'], function () use ($dirs, $memberId, $cleanPath, $bytes, $quotaBytes, $ifMatch, $overwrite, $ttlSeconds, $dryRun): array {
            $this->pruneExpiredVfsEntries($dirs);
            $usageBefore = $this->getUsageMetrics($memberId, $quotaBytes);
            $zip = new ZipArchive();
            if ($zip->open($dirs['zip'], ZipArchive::CREATE) !== true) {
                throw new McpException(McpException::INTERNAL_ERROR, 'Unable to open member workspace ZIP archive for writing.');
            }

            $newSha = hash('sha256', $bytes);
            $mime = $this->guessMimeType($cleanPath);
            $now = time();
            $expiresAt = $ttlSeconds !== null ? $now + $ttlSeconds : null;

            try {
                $existingStat = $zip->statName($cleanPath);
                $existingSize = is_array($existingStat) ? (int) ($existingStat['size'] ?? 0) : 0;
                $isNewEntry = !is_array($existingStat);

                if (!$isNewEntry && !$overwrite) {
                    throw new McpException(
                        McpException::CONFLICT,
                        "File '{$cleanPath}' already exists and overwrite=false.",
                        ['path' => $cleanPath],
                        409
                    );
                }

                if ($ifMatch !== '') {
                    if ($isNewEntry) {
                        throw new McpException(
                            McpException::CONFLICT,
                            "if_match precondition failed: file '{$cleanPath}' does not exist.",
                            ['path' => $cleanPath, 'expected_sha256' => $ifMatch],
                            409
                        );
                    }
                    $existingBytes = $this->readZipEntryStreamBounded($zip, $cleanPath, isset($existingStat['index']) ? (int) $existingStat['index'] : null, $this->maxSingleFileBytes());
                    $currentSha = hash('sha256', $existingBytes);
                    if (!hash_equals($currentSha, $ifMatch)) {
                        throw new McpException(
                            McpException::CONFLICT,
                            "if_match ETag mismatch for '{$cleanPath}'.",
                            ['path' => $cleanPath, 'expected_sha256' => $ifMatch, 'actual_sha256' => $currentSha],
                            409
                        );
                    }
                }

                if ($isNewEntry && $zip->numFiles >= $this->maxVfsEntries()) {
                    throw new McpException(
                        McpException::QUOTA_EXCEEDED,
                        sprintf('Workspace ZIP entry limit reached (%d files max).', $this->maxVfsEntries())
                    );
                }

                $projectedUncompressed = (int) $usageBefore['vfs_uncompressed_bytes'] - $existingSize + strlen($bytes);
                if ((int) $usageBefore['db_bytes'] + $projectedUncompressed > $quotaBytes) {
                    throw new McpException(McpException::QUOTA_EXCEEDED, 'Write rejected: workspace storage quota would be exceeded.');
                }

                if ($dryRun) {
                    return [
                        'dry_run' => true,
                        'member_id' => $memberId,
                        'path' => $cleanPath,
                        'size' => strlen($bytes),
                        'sha256' => $newSha,
                        'mime_type' => $mime,
                        'created' => $isNewEntry,
                        'expires_at' => $expiresAt !== null ? gmdate('c', $expiresAt) : null,
                    ];
                }

                if (!$zip->addFromString($cleanPath, $bytes)) {
                    throw new McpException(McpException::INTERNAL_ERROR, 'Failed to write entry into workspace ZIP archive.');
                }
            } finally {
                $zip->close();
            }

            $this->upsertVfsMeta($dirs, $cleanPath, strlen($bytes), $newSha, $mime, $expiresAt);
            $this->invalidateWorkspaceCache($memberId);

            return [
                'member_id' => $memberId,
                'path' => $cleanPath,
                'size' => strlen($bytes),
                'sha256' => $newSha,
                'mime_type' => $mime,
                'expires_at' => $expiresAt !== null ? gmdate('c', $expiresAt) : null,
                'written' => true,
                'quota' => $this->getUsageMetrics($memberId, $quotaBytes),
            ];
        });
    }

    /**
     * Atomically creates or updates multiple files inside the member's workspace.zip archive
     * using a single flock acquisition, preflight validation of all items, one ZipArchive flush,
     * and a single SQLite sidecar metadata transaction.
     *
     * @param array<int, mixed> $files
     * @param array<string, mixed> $options
     * @return array<string, mixed>
     */
    public function writeVfsFilesBatch(
        string $memberId,
        array $files,
        int $quotaBytes,
        array $options = []
    ): array {
        $dryRun = (bool) ($options['dry_run'] ?? false);
        if (!$dryRun) {
            $this->assertWritable();
        }
        $this->assertZipAvailable();
        $this->provisionWorkspace($memberId);

        if (count($files) === 0) {
            throw new McpException(
                McpException::VALIDATION_ERROR,
                'files array must contain at least 1 file entry.'
            );
        }

        $maxBatch = $this->maxBatchFiles();
        if (count($files) > $maxBatch) {
            throw new McpException(
                McpException::VALIDATION_ERROR,
                sprintf('Maximum %d files allowed per atomic VFS write batch.', $maxBatch),
                ['max_batch_files' => $maxBatch, 'provided' => count($files)]
            );
        }

        $defaultOverwrite = array_key_exists('overwrite', $options) ? (bool) $options['overwrite'] : true;
        $defaultTtlSeconds = isset($options['ttl_seconds']) && is_numeric($options['ttl_seconds'])
            ? (int) $options['ttl_seconds']
            : null;
        if ($defaultTtlSeconds !== null && ($defaultTtlSeconds < 1 || $defaultTtlSeconds > 31536000)) {
            throw new McpException(
                McpException::VALIDATION_ERROR,
                'ttl_seconds must be between 1 and 31536000.'
            );
        }

        $maxSingleFile = $this->maxSingleFileBytes();
        $maxBatchTotalBytes = $this->maxImportZipBytes();
        $now = time();
        $seenPaths = [];
        $prepared = [];
        $totalIncomingBytes = 0;

        foreach (array_values($files) as $idx => $rawItem) {
            if (!is_array($rawItem)) {
                throw new McpException(
                    McpException::VALIDATION_ERROR,
                    sprintf('Batch file entry #%d must be an object with { path, content, encoding? }.', $idx),
                    ['index' => $idx]
                );
            }

            if (!isset($rawItem['path']) || !is_string($rawItem['path'])) {
                throw new McpException(
                    McpException::VALIDATION_ERROR,
                    sprintf('Batch file entry #%d requires a string "path".', $idx),
                    ['index' => $idx]
                );
            }

            if (!array_key_exists('content', $rawItem) || !is_string($rawItem['content'])) {
                throw new McpException(
                    McpException::VALIDATION_ERROR,
                    sprintf('Batch file entry #%d requires a string "content".', $idx),
                    ['index' => $idx]
                );
            }

            try {
                $cleanPath = $this->normalizeVirtualPath($rawItem['path'], false);
            } catch (\InvalidArgumentException $e) {
                throw new McpException(
                    McpException::VALIDATION_ERROR,
                    sprintf('Batch file entry #%d has invalid path: %s', $idx, $e->getMessage()),
                    ['index' => $idx, 'path' => $rawItem['path']]
                );
            }

            if (isset($seenPaths[$cleanPath])) {
                throw new McpException(
                    McpException::VALIDATION_ERROR,
                    sprintf('Duplicate path "%s" in batch at index %d (first seen at index %d).', $cleanPath, $idx, $seenPaths[$cleanPath]),
                    ['index' => $idx, 'duplicate_of_index' => $seenPaths[$cleanPath], 'path' => $cleanPath]
                );
            }
            $seenPaths[$cleanPath] = $idx;

            $encodingRaw = isset($rawItem['encoding']) && is_string($rawItem['encoding'])
                ? strtolower(trim($rawItem['encoding']))
                : 'utf-8';
            if ($encodingRaw === '') {
                $encodingRaw = 'utf-8';
            }
            if (!in_array($encodingRaw, ['utf-8', 'base64'], true)) {
                throw new McpException(
                    McpException::VALIDATION_ERROR,
                    sprintf('Batch file entry #%d ("%s") has unsupported encoding "%s". Expected "utf-8" or "base64".', $idx, $cleanPath, $encodingRaw),
                    ['index' => $idx, 'path' => $cleanPath]
                );
            }

            $bytes = $encodingRaw === 'base64'
                ? base64_decode($rawItem['content'], true)
                : $rawItem['content'];
            if (!is_string($bytes)) {
                throw new McpException(
                    McpException::VALIDATION_ERROR,
                    sprintf('Batch file entry #%d ("%s") contains invalid base64 content.', $idx, $cleanPath),
                    ['index' => $idx, 'path' => $cleanPath]
                );
            }

            $byteLen = strlen($bytes);
            if ($byteLen > $maxSingleFile) {
                throw new McpException(
                    McpException::QUOTA_EXCEEDED,
                    sprintf('Batch file "%s" exceeds maximum single-file limit (%d bytes).', $cleanPath, $maxSingleFile),
                    ['index' => $idx, 'path' => $cleanPath, 'size' => $byteLen, 'max_single_file_bytes' => $maxSingleFile]
                );
            }

            $totalIncomingBytes += $byteLen;
            if ($totalIncomingBytes > $maxBatchTotalBytes) {
                throw new McpException(
                    McpException::QUOTA_EXCEEDED,
                    sprintf('Batch total payload exceeds maximum batch size limit (%d bytes).', $maxBatchTotalBytes),
                    ['total_bytes' => $totalIncomingBytes, 'max_batch_bytes' => $maxBatchTotalBytes]
                );
            }

            $rawIfMatch = $rawItem['if_match'] ?? $rawItem['ifMatch'] ?? '';
            $itemIfMatch = is_string($rawIfMatch) ? strtolower(trim($rawIfMatch)) : '';
            $itemOverwrite = array_key_exists('overwrite', $rawItem)
                ? (bool) $rawItem['overwrite']
                : $defaultOverwrite;
            $rawItemTtl = $rawItem['ttl_seconds'] ?? $rawItem['ttlSeconds'] ?? null;
            $itemTtl = is_numeric($rawItemTtl) ? (int) $rawItemTtl : $defaultTtlSeconds;
            if ($itemTtl !== null && ($itemTtl < 1 || $itemTtl > 31536000)) {
                throw new McpException(
                    McpException::VALIDATION_ERROR,
                    sprintf('Batch file "%s" ttl_seconds must be between 1 and 31536000.', $cleanPath),
                    ['index' => $idx, 'path' => $cleanPath]
                );
            }

            $prepared[] = [
                'index' => $idx,
                'path' => $cleanPath,
                'bytes' => $bytes,
                'size' => $byteLen,
                'sha256' => hash('sha256', $bytes),
                'mime_type' => $this->guessMimeType($cleanPath),
                'if_match' => $itemIfMatch,
                'overwrite' => $itemOverwrite,
                'expires_at' => $itemTtl !== null ? $now + $itemTtl : null,
            ];
        }

        $dirs = $this->resolveMemberDirs($memberId);

        return $this->withVfsLock($dirs['lock'], function () use ($dirs, $memberId, $prepared, $quotaBytes, $dryRun): array {
            $this->pruneExpiredVfsEntries($dirs);
            $usageBefore = $this->getUsageMetrics($memberId, $quotaBytes);

            $zip = new ZipArchive();
            if ($zip->open($dirs['zip'], ZipArchive::CREATE) !== true) {
                throw new McpException(McpException::INTERNAL_ERROR, 'Unable to open member workspace ZIP archive for batch writing.');
            }

            $newEntryCount = 0;
            $replacedBytes = 0;
            $incomingBytes = 0;
            $fileSummaries = [];
            $metaRows = [];
            $zipClosed = false;

            try {
                // Pass 1: Preflight every entry before mutating workspace.zip so conflicts or quota errors abort atomically.
                foreach ($prepared as $item) {
                    $cleanPath = $item['path'];
                    $existingStat = $zip->statName($cleanPath);
                    $existingSize = is_array($existingStat) ? (int) ($existingStat['size'] ?? 0) : 0;
                    $isNewEntry = !is_array($existingStat);

                    if (!$isNewEntry && !$item['overwrite']) {
                        throw new McpException(
                            McpException::CONFLICT,
                            "File '{$cleanPath}' already exists and overwrite=false.",
                            ['path' => $cleanPath, 'index' => $item['index'], 'rolled_back' => true],
                            409
                        );
                    }

                    if ($item['if_match'] !== '') {
                        if ($isNewEntry) {
                            throw new McpException(
                                McpException::CONFLICT,
                                "if_match precondition failed: file '{$cleanPath}' does not exist.",
                                ['path' => $cleanPath, 'index' => $item['index'], 'expected_sha256' => $item['if_match'], 'rolled_back' => true],
                                409
                            );
                        }
                        $existingBytes = $this->readZipEntryStreamBounded(
                            $zip,
                            $cleanPath,
                            isset($existingStat['index']) ? (int) $existingStat['index'] : null,
                            $this->maxSingleFileBytes()
                        );
                        $currentSha = hash('sha256', $existingBytes);
                        if (!hash_equals($currentSha, $item['if_match'])) {
                            throw new McpException(
                                McpException::CONFLICT,
                                "if_match ETag mismatch for '{$cleanPath}'.",
                                [
                                    'path' => $cleanPath,
                                    'index' => $item['index'],
                                    'expected_sha256' => $item['if_match'],
                                    'actual_sha256' => $currentSha,
                                    'rolled_back' => true,
                                ],
                                409
                            );
                        }
                    }

                    if ($isNewEntry) {
                        $newEntryCount++;
                    }
                    $replacedBytes += $existingSize;
                    $incomingBytes += $item['size'];

                    $fileSummaries[] = [
                        'path' => $cleanPath,
                        'size' => $item['size'],
                        'sha256' => $item['sha256'],
                        'mime_type' => $item['mime_type'],
                        'created' => $isNewEntry,
                        'expires_at' => $item['expires_at'] !== null ? gmdate('c', $item['expires_at']) : null,
                    ];
                    $metaRows[] = [
                        'path' => $cleanPath,
                        'size_bytes' => $item['size'],
                        'sha256' => $item['sha256'],
                        'mime_type' => $item['mime_type'],
                        'expires_at' => $item['expires_at'],
                    ];
                }

                if (($zip->numFiles + $newEntryCount) > $this->maxVfsEntries()) {
                    throw new McpException(
                        McpException::QUOTA_EXCEEDED,
                        sprintf(
                            'Batch write rejected: resulting workspace entries (%d) would exceed limit (%d).',
                            $zip->numFiles + $newEntryCount,
                            $this->maxVfsEntries()
                        ),
                        ['current_entries' => $zip->numFiles, 'new_entries' => $newEntryCount, 'max_vfs_entries' => $this->maxVfsEntries()]
                    );
                }

                $projectedUncompressed = (int) $usageBefore['vfs_uncompressed_bytes'] - $replacedBytes + $incomingBytes;
                if ((int) $usageBefore['db_bytes'] + $projectedUncompressed > $quotaBytes) {
                    throw new McpException(
                        McpException::QUOTA_EXCEEDED,
                        'Batch write rejected: workspace storage quota would be exceeded.',
                        ['projected_total_bytes' => (int) $usageBefore['db_bytes'] + $projectedUncompressed, 'quota_bytes' => $quotaBytes]
                    );
                }

                if ($dryRun) {
                    $zip->close();
                    $zipClosed = true;
                    return [
                        'dry_run' => true,
                        'member_id' => $memberId,
                        'committed' => false,
                        'count' => count($fileSummaries),
                        'created_count' => $newEntryCount,
                        'updated_count' => count($fileSummaries) - $newEntryCount,
                        'total_bytes' => $incomingBytes,
                        'files' => $fileSummaries,
                        'quota_before' => $usageBefore,
                    ];
                }

                // Pass 2: Stage all files onto the single open ZipArchive and flush once atomically.
                foreach ($prepared as $item) {
                    if (!$zip->addFromString($item['path'], $item['bytes'])) {
                        throw new McpException(
                            McpException::INTERNAL_ERROR,
                            sprintf('Failed to stage entry "%s" into workspace ZIP archive.', $item['path']),
                            ['path' => $item['path'], 'rolled_back' => true]
                        );
                    }
                }

                $flushed = $zip->close();
                $zipClosed = true;
                if (!$flushed) {
                    throw new McpException(
                        McpException::INTERNAL_ERROR,
                        'Failed to atomically flush workspace ZIP archive.',
                        ['rolled_back' => true]
                    );
                }
            } catch (\Throwable $e) {
                if (!$zipClosed) {
                    @$zip->unchangeAll();
                    @$zip->close();
                }
                throw $e;
            }

            $this->upsertVfsMetaBatch($dirs, $metaRows);
            $this->invalidateWorkspaceCache($memberId);

            return [
                'member_id' => $memberId,
                'committed' => true,
                'written' => true,
                'count' => count($fileSummaries),
                'created_count' => $newEntryCount,
                'updated_count' => count($fileSummaries) - $newEntryCount,
                'total_bytes' => $incomingBytes,
                'files' => $fileSummaries,
                'quota' => $this->getUsageMetrics($memberId, $quotaBytes),
            ];
        });
    }

    /**
     * Returns O(1) metadata for a single file inside workspace.zip (MCP v1.4).
     *
     * @return array<string, mixed>
     */
    public function statVfsFile(string $memberId, string $virtualPath): array
    {
        $this->assertZipAvailable();
        $this->provisionWorkspace($memberId);
        $cleanPath = $this->normalizeVirtualPath($virtualPath, false);
        $dirs = $this->resolveMemberDirs($memberId);

        return $this->withVfsLock($dirs['lock'], function () use ($dirs, $memberId, $cleanPath): array {
            $this->pruneExpiredVfsEntries($dirs);
            $zip = new ZipArchive();
            if (!is_file($dirs['zip']) || $zip->open($dirs['zip']) !== true) {
                throw new McpException(McpException::INTERNAL_ERROR, 'Member workspace ZIP archive could not be opened.');
            }
            try {
                $stat = $zip->statName($cleanPath);
                if (!is_array($stat)) {
                    throw new McpException(McpException::FILE_NOT_FOUND, "File not found in workspace ZIP: {$cleanPath}", ['path' => $cleanPath], 404);
                }
                $metaMap = $this->loadVfsMetaMap($dirs);
                $meta = $metaMap[$cleanPath] ?? null;
                $sha = is_array($meta) && isset($meta['sha256']) ? (string) $meta['sha256'] : null;
                if ($sha === null) {
                    $bytes = $this->readZipEntryStreamBounded($zip, $cleanPath, isset($stat['index']) ? (int) $stat['index'] : null, $this->maxSingleFileBytes());
                    $sha = hash('sha256', $bytes);
                    $this->upsertVfsMeta($dirs, $cleanPath, strlen($bytes), $sha, $this->guessMimeType($cleanPath), null);
                }
                $mtime = isset($stat['mtime']) ? gmdate('c', (int) $stat['mtime']) : null;
                return [
                    'member_id' => $memberId,
                    'path' => $cleanPath,
                    'exists' => true,
                    'size' => (int) ($stat['size'] ?? 0),
                    'compressed_size' => (int) ($stat['comp_size'] ?? 0),
                    'sha256' => $sha,
                    'mime_type' => is_array($meta) ? (string) $meta['mime_type'] : $this->guessMimeType($cleanPath),
                    'mtime' => $mtime,
                    'updated_at' => is_array($meta) && isset($meta['updated_at']) ? (string) $meta['updated_at'] : $mtime,
                    'expires_at' => is_array($meta) && $meta['expires_at'] !== null ? gmdate('c', (int) $meta['expires_at']) : null,
                ];
            } finally {
                $zip->close();
            }
        });
    }

    /**
     * Returns incremental VFS changes and soft-delete tombstones since a monotonic cursor
     * (`seq:<N>`) or ISO-8601 `updated_since` timestamp (PapiHost v1.7.0).
     *
     * @param array<string, mixed> $options
     * @return array<string, mixed>
     */
    public function listVfsChanges(string $memberId, array $options = []): array
    {
        $this->assertZipAvailable();
        $this->provisionWorkspace($memberId);

        $rawPrefix = trim((string) ($options['prefix'] ?? ''));
        $cleanPrefix = $rawPrefix !== '' ? $this->normalizeVirtualPath($rawPrefix, true) : '';
        $includeDeleted = array_key_exists('include_deleted', $options) ? (bool) $options['include_deleted'] : true;
        $limit = isset($options['limit']) && is_numeric($options['limit']) ? (int) $options['limit'] : 100;
        if ($limit < 1 || $limit > self::MAX_CHANGES_LIMIT) {
            throw new McpException(
                McpException::VALIDATION_ERROR,
                sprintf('limit must be between 1 and %d.', self::MAX_CHANGES_LIMIT)
            );
        }

        $sinceCursorRaw = trim((string) ($options['since_cursor'] ?? $options['cursor'] ?? ''));
        $sinceSeq = 0;
        if ($sinceCursorRaw !== '') {
            if (preg_match('/^(?:seq:)?(\d+)$/', $sinceCursorRaw, $m) !== 1) {
                throw new McpException(
                    McpException::VALIDATION_ERROR,
                    'Invalid since_cursor format. Expected opaque cursor like "seq:42".'
                );
            }
            $sinceSeq = (int) $m[1];
        }

        $updatedSinceRaw = trim((string) ($options['updated_since'] ?? ''));
        $updatedSinceIso = null;
        if ($updatedSinceRaw !== '') {
            $ts = strtotime($updatedSinceRaw);
            if ($ts === false) {
                throw new McpException(McpException::VALIDATION_ERROR, 'Invalid updated_since ISO-8601 timestamp.');
            }
            $updatedSinceIso = gmdate('c', $ts);
        }

        $dirs = $this->resolveMemberDirs($memberId);

        return $this->withVfsLock($dirs['lock'], function () use (
            $dirs,
            $memberId,
            $cleanPrefix,
            $includeDeleted,
            $limit,
            $sinceSeq,
            $sinceCursorRaw,
            $updatedSinceIso
        ): array {
            $this->pruneExpiredVfsEntries($dirs);
            $this->ensureLegacyVfsMetaIndexed($dirs);

            $pdo = $this->openVfsMetaDb($dirs);
            if ($pdo === null) {
                throw new McpException(McpException::INTERNAL_ERROR, 'PDO SQLite is required for incremental VFS change feeds.');
            }

            $liveWhere = ['change_seq > ?'];
            $liveParams = [$sinceSeq];
            if ($updatedSinceIso !== null) {
                $liveWhere[] = 'updated_at >= ?';
                $liveParams[] = $updatedSinceIso;
            }
            if ($cleanPrefix !== '') {
                $liveWhere[] = '(path = ? OR path LIKE ?)';
                $liveParams[] = $cleanPrefix;
                $liveParams[] = $cleanPrefix . '/%';
            }

            $liveStmt = $pdo->prepare(
                'SELECT path, size_bytes, sha256, mime_type, updated_at, expires_at, change_seq
                 FROM vfs_meta
                 WHERE ' . implode(' AND ', $liveWhere) . '
                 ORDER BY change_seq ASC, path ASC
                 LIMIT ?'
            );
            $liveParams[] = $limit + 1;
            $liveStmt->execute($liveParams);
            $liveRows = $liveStmt->fetchAll(PDO::FETCH_ASSOC);

            $merged = [];
            foreach ($liveRows as $row) {
                $seq = (int) ($row['change_seq'] ?? 0);
                $sha = (string) ($row['sha256'] ?? '');
                $updatedAt = (string) ($row['updated_at'] ?? '');
                $merged[] = [
                    'path' => (string) $row['path'],
                    'sha256' => $sha,
                    'sha256_etag' => $sha,
                    'etag' => $sha !== '' ? ('"' . $sha . '"') : null,
                    'size' => (int) ($row['size_bytes'] ?? 0),
                    'mime_type' => (string) ($row['mime_type'] ?? 'application/octet-stream'),
                    'mtime' => $updatedAt,
                    'updated_at' => $updatedAt,
                    'expires_at' => $row['expires_at'] !== null ? gmdate('c', (int) $row['expires_at']) : null,
                    'deleted' => false,
                    'change_seq' => $seq,
                    'cursor' => 'seq:' . $seq,
                ];
            }

            if ($includeDeleted) {
                $delWhere = ['change_seq > ?'];
                $delParams = [$sinceSeq];
                if ($updatedSinceIso !== null) {
                    $delWhere[] = 'deleted_at >= ?';
                    $delParams[] = $updatedSinceIso;
                }
                if ($cleanPrefix !== '') {
                    $delWhere[] = '(path = ? OR path LIKE ?)';
                    $delParams[] = $cleanPrefix;
                    $delParams[] = $cleanPrefix . '/%';
                }

                $delStmt = $pdo->prepare(
                    'SELECT path, change_seq, deleted_at, previous_sha256, previous_size
                     FROM vfs_tombstones
                     WHERE ' . implode(' AND ', $delWhere) . '
                     ORDER BY change_seq ASC, path ASC
                     LIMIT ?'
                );
                $delParams[] = $limit + 1;
                $delStmt->execute($delParams);
                $delRows = $delStmt->fetchAll(PDO::FETCH_ASSOC);

                foreach ($delRows as $row) {
                    $seq = (int) ($row['change_seq'] ?? 0);
                    $prevSha = $row['previous_sha256'] !== null ? (string) $row['previous_sha256'] : null;
                    $deletedAt = (string) ($row['deleted_at'] ?? '');
                    $merged[] = [
                        'path' => (string) $row['path'],
                        'sha256' => $prevSha,
                        'sha256_etag' => $prevSha,
                        'etag' => $prevSha !== null && $prevSha !== '' ? ('"' . $prevSha . '"') : null,
                        'size' => (int) ($row['previous_size'] ?? 0),
                        'mime_type' => null,
                        'mtime' => $deletedAt,
                        'updated_at' => $deletedAt,
                        'expires_at' => null,
                        'deleted' => true,
                        'change_seq' => $seq,
                        'cursor' => 'seq:' . $seq,
                    ];
                }
            }

            usort($merged, static function (array $a, array $b): int {
                if ($a['change_seq'] !== $b['change_seq']) {
                    return $a['change_seq'] <=> $b['change_seq'];
                }
                return strcmp((string) $a['path'], (string) $b['path']);
            });

            $hasMore = count($merged) > $limit;
            $page = $hasMore ? array_slice($merged, 0, $limit) : $merged;

            $currentHeadSeq = (int) ($pdo->query('SELECT seq FROM vfs_seq_counter WHERE id = 1')->fetchColumn() ?: 0);
            $nextSeq = count($page) > 0
                ? (int) $page[count($page) - 1]['change_seq']
                : max($sinceSeq, $currentHeadSeq);

            $entries = array_map(static function (array $item): array {
                unset($item['change_seq']);
                return $item;
            }, $page);

            return [
                'member_id' => $memberId,
                'prefix' => $cleanPrefix,
                'since_cursor' => $sinceCursorRaw !== '' ? ('seq:' . $sinceSeq) : null,
                'updated_since' => $updatedSinceIso,
                'include_deleted' => $includeDeleted,
                'limit' => $limit,
                'count' => count($entries),
                'has_more' => $hasMore,
                'next_cursor' => 'seq:' . $nextSeq,
                'entries' => $entries,
            ];
        });
    }

    /**
     * Returns O(1) stat metadata for 1 to 50 VFS paths in a single archive lock & open (PapiHost v1.7.0).
     *
     * @param array<int, mixed> $paths
     * @return array<string, mixed>
     */
    public function statVfsFilesBatch(string $memberId, array $paths): array
    {
        $this->assertZipAvailable();
        $this->provisionWorkspace($memberId);

        if (count($paths) === 0 || count($paths) > self::MAX_BATCH_OPERATIONS) {
            throw new McpException(
                McpException::VALIDATION_ERROR,
                sprintf('paths must contain between 1 and %d entries.', self::MAX_BATCH_OPERATIONS)
            );
        }

        $dirs = $this->resolveMemberDirs($memberId);

        return $this->withVfsLock($dirs['lock'], function () use ($dirs, $memberId, $paths): array {
            $this->pruneExpiredVfsEntries($dirs);
            $zip = new ZipArchive();
            if (!is_file($dirs['zip']) || $zip->open($dirs['zip']) !== true) {
                throw new McpException(McpException::INTERNAL_ERROR, 'Member workspace ZIP archive could not be opened.');
            }

            $metaMap = $this->loadVfsMetaMap($dirs);
            $entries = [];
            $existingCount = 0;
            $missingCount = 0;
            $errorCount = 0;

            try {
                foreach ($paths as $rawPath) {
                    if (!is_string($rawPath) || trim($rawPath) === '') {
                        $errorCount++;
                        $entries[] = [
                            'path' => is_scalar($rawPath) ? (string) $rawPath : '',
                            'exists' => false,
                            'error' => 'Path entry must be a non-empty string.',
                        ];
                        continue;
                    }

                    try {
                        $cleanPath = $this->normalizeVirtualPath($rawPath, false);
                    } catch (\Throwable $e) {
                        $errorCount++;
                        $entries[] = [
                            'path' => $rawPath,
                            'exists' => false,
                            'error' => $e->getMessage(),
                        ];
                        continue;
                    }

                    $stat = $zip->statName($cleanPath);
                    if (!is_array($stat)) {
                        $missingCount++;
                        $entries[] = [
                            'path' => $cleanPath,
                            'exists' => false,
                            'size' => null,
                            'compressed_size' => null,
                            'sha256' => null,
                            'etag' => null,
                            'mime_type' => null,
                            'mtime' => null,
                            'updated_at' => null,
                            'expires_at' => null,
                        ];
                        continue;
                    }

                    $meta = $metaMap[$cleanPath] ?? null;
                    $sha = is_array($meta) && isset($meta['sha256']) && (string) $meta['sha256'] !== ''
                        ? (string) $meta['sha256']
                        : null;
                    if ($sha === null) {
                        $bytes = $this->readZipEntryStreamBounded(
                            $zip,
                            $cleanPath,
                            isset($stat['index']) ? (int) $stat['index'] : null,
                            $this->maxSingleFileBytes()
                        );
                        $sha = hash('sha256', $bytes);
                        $mimeGuess = $this->guessMimeType($cleanPath);
                        $this->upsertVfsMeta($dirs, $cleanPath, strlen($bytes), $sha, $mimeGuess, null);
                        $meta = [
                            'mime_type' => $mimeGuess,
                            'updated_at' => gmdate('c'),
                            'expires_at' => null,
                        ];
                        $metaMap[$cleanPath] = $meta;
                    }

                    $existingCount++;
                    $mtime = isset($stat['mtime']) ? gmdate('c', (int) $stat['mtime']) : null;
                    $entries[] = [
                        'path' => $cleanPath,
                        'exists' => true,
                        'size' => (int) ($stat['size'] ?? 0),
                        'compressed_size' => (int) ($stat['comp_size'] ?? 0),
                        'sha256' => $sha,
                        'etag' => '"' . $sha . '"',
                        'mime_type' => is_array($meta) && isset($meta['mime_type']) ? (string) $meta['mime_type'] : $this->guessMimeType($cleanPath),
                        'mtime' => $mtime,
                        'updated_at' => is_array($meta) && isset($meta['updated_at']) ? (string) $meta['updated_at'] : $mtime,
                        'expires_at' => is_array($meta) && $meta['expires_at'] !== null ? gmdate('c', (int) $meta['expires_at']) : null,
                    ];
                }
            } finally {
                $zip->close();
            }

            return [
                'member_id' => $memberId,
                'count' => count($entries),
                'existing_count' => $existingCount,
                'missing_count' => $missingCount,
                'error_count' => $errorCount,
                'entries' => $entries,
            ];
        });
    }

    /**
     * Atomically copies a file inside workspace.zip with quota, extension, TTL, if_match, and dry_run checks (PapiHost v1.7.0).
     *
     * @param array<string, mixed> $options
     * @return array<string, mixed>
     */
    public function copyVfsFile(
        string $memberId,
        string $sourcePath,
        string $destPath,
        int $quotaBytes,
        array $options = []
    ): array {
        $this->assertWritable();
        $this->assertZipAvailable();
        $this->provisionWorkspace($memberId);

        $src = $this->normalizeVirtualPath($sourcePath, false);
        $dst = $this->normalizeVirtualPath($destPath, false);
        if ($src === $dst) {
            throw new McpException(McpException::VALIDATION_ERROR, 'source_path and dest_path must be different.');
        }

        // Preflight destination path extension against blocked executable/active web formats
        $extCheck = BinaryUploadValidator::inspect('', $dst, null);
        if (!$extCheck['ok'] && ($extCheck['code'] ?? '') !== 'MIME_MISMATCH') {
            throw new McpException(
                (string) ($extCheck['code'] ?? McpException::VALIDATION_ERROR),
                (string) ($extCheck['error'] ?? 'Destination path extension is not allowed.'),
                ['dest_path' => $dst],
                (int) ($extCheck['http_status'] ?? 415)
            );
        }

        $overwrite = array_key_exists('overwrite', $options) ? (bool) $options['overwrite'] : true;
        $ifMatch = isset($options['if_match']) && is_string($options['if_match']) ? strtolower(trim($options['if_match'])) : '';
        $ttlSeconds = isset($options['ttl_seconds']) && is_numeric($options['ttl_seconds']) ? (int) $options['ttl_seconds'] : null;
        $dryRun = (bool) ($options['dry_run'] ?? false);

        if ($ttlSeconds !== null && ($ttlSeconds < 1 || $ttlSeconds > 31536000)) {
            throw new McpException(McpException::VALIDATION_ERROR, 'ttl_seconds must be between 1 and 31536000.');
        }

        $dirs = $this->resolveMemberDirs($memberId);

        return $this->withVfsLock($dirs['lock'], function () use (
            $dirs,
            $memberId,
            $src,
            $dst,
            $quotaBytes,
            $overwrite,
            $ifMatch,
            $ttlSeconds,
            $dryRun
        ): array {
            $this->pruneExpiredVfsEntries($dirs);
            $usageBefore = $this->getUsageMetrics($memberId, $quotaBytes);

            $zip = new ZipArchive();
            if (!is_file($dirs['zip']) || $zip->open($dirs['zip']) !== true) {
                throw new McpException(McpException::INTERNAL_ERROR, 'Unable to open workspace ZIP archive.');
            }

            $now = time();
            $expiresAt = $ttlSeconds !== null ? $now + $ttlSeconds : null;

            try {
                $srcStat = $zip->statName($src);
                if (!is_array($srcStat)) {
                    throw new McpException(McpException::FILE_NOT_FOUND, "Source file not found in VFS: {$src}", ['source_path' => $src], 404);
                }

                $srcSize = (int) ($srcStat['size'] ?? 0);
                if ($srcSize > $this->maxSingleFileBytes()) {
                    throw new McpException(
                        McpException::QUOTA_EXCEEDED,
                        sprintf('Source file exceeds maximum single-file limit (%d bytes).', $this->maxSingleFileBytes())
                    );
                }

                $dstStat = $zip->statName($dst);
                $dstExists = is_array($dstStat);
                $dstSize = $dstExists ? (int) ($dstStat['size'] ?? 0) : 0;

                if ($dstExists && !$overwrite) {
                    throw new McpException(
                        McpException::CONFLICT,
                        "Destination file '{$dst}' already exists and overwrite=false.",
                        ['dest_path' => $dst],
                        409
                    );
                }

                if ($ifMatch !== '') {
                    if (!$dstExists) {
                        throw new McpException(
                            McpException::CONFLICT,
                            "if_match precondition failed: destination '{$dst}' does not exist.",
                            ['dest_path' => $dst, 'expected_sha256' => $ifMatch],
                            409
                        );
                    }
                    $existingDstBytes = $this->readZipEntryStreamBounded(
                        $zip,
                        $dst,
                        isset($dstStat['index']) ? (int) $dstStat['index'] : null,
                        $this->maxSingleFileBytes()
                    );
                    $currentDstSha = hash('sha256', $existingDstBytes);
                    if (!hash_equals($currentDstSha, $ifMatch)) {
                        throw new McpException(
                            McpException::CONFLICT,
                            "if_match ETag mismatch for destination '{$dst}'.",
                            ['dest_path' => $dst, 'expected_sha256' => $ifMatch, 'actual_sha256' => $currentDstSha],
                            409
                        );
                    }
                }

                if (!$dstExists && $zip->numFiles >= $this->maxVfsEntries()) {
                    throw new McpException(
                        McpException::QUOTA_EXCEEDED,
                        sprintf('Workspace ZIP entry limit reached (%d files max).', $this->maxVfsEntries())
                    );
                }

                $projectedUncompressed = (int) $usageBefore['vfs_uncompressed_bytes'] - $dstSize + $srcSize;
                $projectedTotal = (int) $usageBefore['db_bytes'] + $projectedUncompressed;
                if ($projectedTotal > $quotaBytes) {
                    throw new McpException(McpException::QUOTA_EXCEEDED, 'Copy rejected: workspace storage quota would be exceeded.');
                }

                $bytes = $this->readZipEntryStreamBounded(
                    $zip,
                    $src,
                    isset($srcStat['index']) ? (int) $srcStat['index'] : null,
                    $this->maxSingleFileBytes()
                );
                $sha = hash('sha256', $bytes);
                $mime = $this->guessMimeType($dst);

                if ($dryRun) {
                    return [
                        'dry_run' => true,
                        'member_id' => $memberId,
                        'source_path' => $src,
                        'dest_path' => $dst,
                        'size' => strlen($bytes),
                        'sha256' => $sha,
                        'etag' => '"' . $sha . '"',
                        'mime_type' => $mime,
                        'would_overwrite' => $dstExists,
                        'expires_at' => $expiresAt !== null ? gmdate('c', $expiresAt) : null,
                        'quota_projected_bytes' => $projectedTotal,
                    ];
                }

                if (!$zip->addFromString($dst, $bytes)) {
                    throw new McpException(McpException::INTERNAL_ERROR, 'Failed to write copied entry into workspace ZIP archive.');
                }
            } finally {
                $zip->close();
            }

            $this->upsertVfsMeta($dirs, $dst, strlen($bytes), $sha, $mime, $expiresAt);
            $this->invalidateWorkspaceCache($memberId);

            return [
                'member_id' => $memberId,
                'source_path' => $src,
                'dest_path' => $dst,
                'copied' => true,
                'overwritten' => $dstExists,
                'size' => strlen($bytes),
                'sha256' => $sha,
                'etag' => '"' . $sha . '"',
                'mime_type' => $mime,
                'expires_at' => $expiresAt !== null ? gmdate('c', $expiresAt) : null,
                'quota' => $this->getUsageMetrics($memberId, $quotaBytes),
            ];
        });
    }

    /**
     * Atomically moves/renames a file inside workspace.zip (MCP v1.4).
     *
     * @return array<string, mixed>
     */
    public function moveVfsFile(
        string $memberId,
        string $fromPath,
        string $toPath,
        bool $overwrite,
        bool $dryRun
    ): array {
        $this->assertWritable();
        $this->assertZipAvailable();
        $this->provisionWorkspace($memberId);

        $src = $this->normalizeVirtualPath($fromPath, false);
        $dst = $this->normalizeVirtualPath($toPath, false);
        if ($src === $dst) {
            throw new McpException(McpException::VALIDATION_ERROR, 'from_path and to_path must be different.');
        }

        $dirs = $this->resolveMemberDirs($memberId);
        return $this->withVfsLock($dirs['lock'], function () use ($dirs, $memberId, $src, $dst, $overwrite, $dryRun): array {
            $this->pruneExpiredVfsEntries($dirs);
            $zip = new ZipArchive();
            if (!is_file($dirs['zip']) || $zip->open($dirs['zip']) !== true) {
                throw new McpException(McpException::INTERNAL_ERROR, 'Unable to open workspace ZIP archive.');
            }
            try {
                if ($zip->locateName($src) === false) {
                    throw new McpException(McpException::FILE_NOT_FOUND, "Source file not found in VFS: {$src}", ['from_path' => $src], 404);
                }
                if (!$overwrite && $zip->locateName($dst) !== false) {
                    throw new McpException(McpException::CONFLICT, "Destination file '{$dst}' already exists and overwrite=false.", ['to_path' => $dst], 409);
                }
                if ($dryRun) {
                    return [
                        'dry_run' => true,
                        'member_id' => $memberId,
                        'from_path' => $src,
                        'to_path' => $dst,
                        'would_overwrite' => $zip->locateName($dst) !== false,
                    ];
                }
                if ($zip->locateName($dst) !== false) {
                    $zip->deleteName($dst);
                }
                if (!$zip->renameName($src, $dst)) {
                    throw new McpException(McpException::INTERNAL_ERROR, 'Failed to move VFS file.');
                }
            } finally {
                $zip->close();
            }

            $metaMap = $this->loadVfsMetaMap($dirs);
            $prev = $metaMap[$src] ?? null;
            $this->deleteVfsMeta($dirs, [$src]);
            if (is_array($prev)) {
                $this->upsertVfsMeta(
                    $dirs,
                    $dst,
                    (int) ($prev['size_bytes'] ?? 0),
                    (string) ($prev['sha256'] ?? ''),
                    $this->guessMimeType($dst),
                    $prev['expires_at'] !== null ? (int) $prev['expires_at'] : null
                );
            }
            $this->invalidateWorkspaceCache($memberId);

            return [
                'member_id' => $memberId,
                'from_path' => $src,
                'to_path' => $dst,
                'moved' => true,
            ];
        });
    }

    /**
     * Searches text files inside workspace.zip by substring or regex (MCP v1.4).
     *
     * @return array<string, mixed>
     */
    public function searchVfsFiles(
        string $memberId,
        string $query,
        string $prefix = '',
        bool $isRegex = false,
        bool $caseSensitive = false,
        int $maxResults = 40
    ): array {
        $this->assertZipAvailable();
        $this->provisionWorkspace($memberId);
        $needle = trim($query);
        if ($needle === '') {
            throw new McpException(McpException::VALIDATION_ERROR, 'Search query cannot be empty.');
        }
        $cleanPrefix = $prefix !== '' ? $this->normalizeVirtualPath($prefix, true) : '';
        $maxResults = max(1, min(100, $maxResults));
        $dirs = $this->resolveMemberDirs($memberId);

        return $this->withVfsLock($dirs['lock'], function () use ($dirs, $memberId, $needle, $cleanPrefix, $isRegex, $caseSensitive, $maxResults): array {
            $this->pruneExpiredVfsEntries($dirs);
            $zip = new ZipArchive();
            $matches = [];
            if (is_file($dirs['zip']) && $zip->open($dirs['zip']) === true) {
                try {
                    for ($i = 0; $i < $zip->numFiles && count($matches) < $maxResults; $i++) {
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
                        $size = (int) ($stat['size'] ?? 0);
                        if ($size <= 0 || $size > 2 * 1024 * 1024) {
                            continue;
                        }
                        $content = $this->readZipEntryStreamBounded($zip, $name, $i, 2 * 1024 * 1024);
                        if (str_contains($content, "\0")) {
                            continue;
                        }
                        $lines = preg_split('/\r\n|\r|\n/', $content) ?: [];
                        foreach ($lines as $lineIdx => $line) {
                            $matched = false;
                            if ($isRegex) {
                                $delim = '/';
                                $flags = $caseSensitive ? 'u' : 'iu';
                                $pattern = $delim . str_replace($delim, '\\' . $delim, $needle) . $delim . $flags;
                                $matched = @preg_match($pattern, $line) === 1;
                            } else {
                                $matched = $caseSensitive
                                    ? str_contains($line, $needle)
                                    : (stripos($line, $needle) !== false);
                            }
                            if ($matched) {
                                $matches[] = [
                                    'path' => $name,
                                    'line' => $lineIdx + 1,
                                    'snippet' => substr(trim($line), 0, 220),
                                ];
                                if (count($matches) >= $maxResults) {
                                    break;
                                }
                            }
                        }
                    }
                } finally {
                    $zip->close();
                }
            }

            return [
                'member_id' => $memberId,
                'query' => $needle,
                'prefix' => $cleanPrefix,
                'count' => count($matches),
                'matches' => $matches,
            ];
        });
    }

    /**
     * Generates a short-lived HMAC-SHA256 presigned download URL for a workspace VFS file (MCP v1.4 / v1.7.0).
     *
     * @return array<string, mixed>
     */
    public function presignVfsDownload(
        string $memberId,
        string $virtualPath,
        int $expiresInSeconds = 900,
        string $disposition = 'attachment'
    ): array {
        $cleanPath = $this->normalizeVirtualPath($virtualPath, false);
        $stat = $this->statVfsFile($memberId, $cleanPath);
        $mimeType = (string) ($stat['mime_type'] ?? 'application/octet-stream');
        $safeDisp = self::normalizeDownloadDisposition($disposition, $mimeType);

        return $this->signDownloadFromStat($memberId, $cleanPath, $stat, $expiresInSeconds, $safeDisp);
    }

    /**
     * Generates 1 to 50 short-lived HMAC-SHA256 presigned download URLs in a single call (PapiHost v1.7.0).
     *
     * @param array<int, mixed> $entries
     * @param array<string, mixed> $defaults
     * @return array<string, mixed>
     */
    public function presignVfsDownloadBatch(string $memberId, array $entries, array $defaults = []): array
    {
        $this->assertZipAvailable();
        $this->provisionWorkspace($memberId);

        if (count($entries) === 0 || count($entries) > self::MAX_BATCH_OPERATIONS) {
            throw new McpException(
                McpException::VALIDATION_ERROR,
                sprintf('entries must contain between 1 and %d items.', self::MAX_BATCH_OPERATIONS)
            );
        }

        $defaultTtl = isset($defaults['expires_in_seconds']) && is_numeric($defaults['expires_in_seconds'])
            ? (int) $defaults['expires_in_seconds']
            : (isset($defaults['ttl_seconds']) && is_numeric($defaults['ttl_seconds']) ? (int) $defaults['ttl_seconds'] : 900);
        $defaultDisp = isset($defaults['disposition']) && is_string($defaults['disposition'])
            ? strtolower(trim($defaults['disposition']))
            : 'attachment';

        $dirs = $this->resolveMemberDirs($memberId);

        return $this->withVfsLock($dirs['lock'], function () use ($dirs, $memberId, $entries, $defaultTtl, $defaultDisp): array {
            $this->pruneExpiredVfsEntries($dirs);
            $zip = new ZipArchive();
            if (!is_file($dirs['zip']) || $zip->open($dirs['zip']) !== true) {
                throw new McpException(McpException::INTERNAL_ERROR, 'Member workspace ZIP archive could not be opened.');
            }

            $metaMap = $this->loadVfsMetaMap($dirs);
            $results = [];
            $okCount = 0;
            $errorCount = 0;

            try {
                foreach ($entries as $item) {
                    $rawPath = is_string($item)
                        ? $item
                        : (is_array($item) ? (string) ($item['path'] ?? '') : '');
                    $ttl = is_array($item) && isset($item['expires_in_seconds']) && is_numeric($item['expires_in_seconds'])
                        ? (int) $item['expires_in_seconds']
                        : (is_array($item) && isset($item['ttl_seconds']) && is_numeric($item['ttl_seconds']) ? (int) $item['ttl_seconds'] : $defaultTtl);
                    $disp = is_array($item) && isset($item['disposition']) && is_string($item['disposition'])
                        ? strtolower(trim($item['disposition']))
                        : $defaultDisp;

                    try {
                        $cleanPath = $this->normalizeVirtualPath($rawPath, false);
                        $stat = $zip->statName($cleanPath);
                        if (!is_array($stat)) {
                            throw new McpException(McpException::FILE_NOT_FOUND, "File not found in workspace ZIP: {$cleanPath}", ['path' => $cleanPath], 404);
                        }
                        $meta = $metaMap[$cleanPath] ?? null;
                        $sha = is_array($meta) && isset($meta['sha256']) && (string) $meta['sha256'] !== ''
                            ? (string) $meta['sha256']
                            : null;
                        if ($sha === null) {
                            $bytes = $this->readZipEntryStreamBounded(
                                $zip,
                                $cleanPath,
                                isset($stat['index']) ? (int) $stat['index'] : null,
                                $this->maxSingleFileBytes()
                            );
                            $sha = hash('sha256', $bytes);
                            $mimeGuess = $this->guessMimeType($cleanPath);
                            $this->upsertVfsMeta($dirs, $cleanPath, strlen($bytes), $sha, $mimeGuess, null);
                            $meta = ['mime_type' => $mimeGuess];
                            $metaMap[$cleanPath] = $meta;
                        }
                        $mime = is_array($meta) && isset($meta['mime_type']) ? (string) $meta['mime_type'] : $this->guessMimeType($cleanPath);
                        $safeDisp = self::normalizeDownloadDisposition($disp, $mime);

                        $signed = $this->signDownloadFromStat(
                            $memberId,
                            $cleanPath,
                            [
                                'size' => (int) ($stat['size'] ?? 0),
                                'sha256' => $sha,
                                'mime_type' => $mime,
                            ],
                            $ttl,
                            $safeDisp
                        );
                        $signed['ok'] = true;
                        $results[] = $signed;
                        $okCount++;
                    } catch (McpException $e) {
                        $errorCount++;
                        $results[] = [
                            'ok' => false,
                            'path' => $rawPath,
                            'code' => $e->getErrorCode(),
                            'error' => $e->getMessage(),
                        ];
                    } catch (\Throwable $e) {
                        $errorCount++;
                        $results[] = [
                            'ok' => false,
                            'path' => $rawPath,
                            'code' => McpException::VALIDATION_ERROR,
                            'error' => $e->getMessage(),
                        ];
                    }
                }
            } finally {
                $zip->close();
            }

            return [
                'member_id' => strtolower(trim($memberId)),
                'count' => count($results),
                'ok_count' => $okCount,
                'error_count' => $errorCount,
                'entries' => $results,
            ];
        });
    }

    /**
     * Generates 1 to 50 short-lived HMAC-SHA256 presigned streaming upload URLs in a single call (PapiHost v1.7.0).
     *
     * @param array<int, mixed> $entries
     * @param array<string, mixed> $defaults
     * @return array<string, mixed>
     */
    public function presignVfsUploadBatch(string $memberId, array $entries, array $defaults = []): array
    {
        $this->assertWritable();
        $this->provisionWorkspace($memberId);

        if (count($entries) === 0 || count($entries) > self::MAX_BATCH_OPERATIONS) {
            throw new McpException(
                McpException::VALIDATION_ERROR,
                sprintf('entries must contain between 1 and %d items.', self::MAX_BATCH_OPERATIONS)
            );
        }

        $defaultTtl = isset($defaults['expires_in_seconds']) && is_numeric($defaults['expires_in_seconds'])
            ? (int) $defaults['expires_in_seconds']
            : (isset($defaults['ttl_seconds']) && is_numeric($defaults['ttl_seconds']) ? (int) $defaults['ttl_seconds'] : 900);
        $defaultMaxBytes = isset($defaults['max_bytes']) && is_numeric($defaults['max_bytes'])
            ? (int) $defaults['max_bytes']
            : null;
        $defaultOverwrite = array_key_exists('overwrite', $defaults) ? (bool) $defaults['overwrite'] : true;

        $results = [];
        $okCount = 0;
        $errorCount = 0;

        foreach ($entries as $item) {
            $rawPath = is_string($item)
                ? $item
                : (is_array($item) ? (string) ($item['path'] ?? '') : '');
            $itemOpts = [
                'expires_in_seconds' => is_array($item) && isset($item['expires_in_seconds']) && is_numeric($item['expires_in_seconds'])
                    ? (int) $item['expires_in_seconds']
                    : (is_array($item) && isset($item['ttl_seconds']) && is_numeric($item['ttl_seconds']) ? (int) $item['ttl_seconds'] : $defaultTtl),
                'max_bytes' => is_array($item) && array_key_exists('max_bytes', $item) && $item['max_bytes'] !== null
                    ? $item['max_bytes']
                    : $defaultMaxBytes,
                'expected_sha256' => is_array($item) ? ($item['expected_sha256'] ?? $item['sha256'] ?? '') : '',
                'overwrite' => is_array($item) && array_key_exists('overwrite', $item)
                    ? (bool) $item['overwrite']
                    : $defaultOverwrite,
            ];

            try {
                $signed = $this->presignVfsUpload($memberId, $rawPath, $itemOpts);
                $signed['ok'] = true;
                $results[] = $signed;
                $okCount++;
            } catch (McpException $e) {
                $errorCount++;
                $results[] = [
                    'ok' => false,
                    'path' => $rawPath,
                    'code' => $e->getErrorCode(),
                    'error' => $e->getMessage(),
                ];
            } catch (\Throwable $e) {
                $errorCount++;
                $results[] = [
                    'ok' => false,
                    'path' => $rawPath,
                    'code' => McpException::VALIDATION_ERROR,
                    'error' => $e->getMessage(),
                ];
            }
        }

        return [
            'member_id' => strtolower(trim($memberId)),
            'count' => count($results),
            'ok_count' => $okCount,
            'error_count' => $errorCount,
            'entries' => $results,
        ];
    }

    /**
     * @param array<string, mixed> $stat
     * @return array<string, mixed>
     */
    private function signDownloadFromStat(
        string $memberId,
        string $cleanPath,
        array $stat,
        int $expiresInSeconds,
        string $safeDisposition
    ): array {
        $ttl = max(30, min(86400 * 7, $expiresInSeconds));
        $expTs = time() + $ttl;
        $secret = (string) ($this->config['hmac_secret'] ?? '');
        if ($secret === '' || str_starts_with($secret, 'REPLACE_WITH_')) {
            throw new McpException(McpException::INTERNAL_ERROR, 'Agent hmac_secret is not configured for presigned downloads.');
        }

        $normalizedMember = strtolower(trim($memberId));
        // Keep legacy canonical string untouched for default `attachment` so existing clients stay 100% compatible
        $canonical = $safeDisposition === 'inline'
            ? "vfs-download\n{$normalizedMember}\n{$cleanPath}\n{$expTs}\ninline"
            : "vfs-download\n{$normalizedMember}\n{$cleanPath}\n{$expTs}";
        $sig = hash_hmac('sha256', $canonical, $secret);

        $encodedPath = implode('/', array_map('rawurlencode', explode('/', $cleanPath)));
        $queryStr = $safeDisposition === 'inline'
            ? ('exp=' . $expTs . '&disp=inline&sig=' . $sig)
            : ('exp=' . $expTs . '&sig=' . $sig);
        $relativeUrl = '/workspace/' . rawurlencode($normalizedMember) . '/files/' . $encodedPath . '?' . $queryStr;

        $scheme = (!empty($_SERVER['HTTPS']) && strtolower((string) $_SERVER['HTTPS']) !== 'off') ? 'https' : 'http';
        if (!empty($_SERVER['HTTP_X_FORWARDED_PROTO'])) {
            $proto = strtolower(trim(explode(',', (string) $_SERVER['HTTP_X_FORWARDED_PROTO'])[0]));
            if ($proto === 'https' || $proto === 'http') {
                $scheme = $proto;
            }
        }
        $host = trim((string) ($_SERVER['HTTP_HOST'] ?? ''));
        $fullUrl = $host !== '' ? ($scheme . '://' . $host . $relativeUrl) : $relativeUrl;

        return [
            'member_id' => $normalizedMember,
            'path' => $cleanPath,
            'size' => (int) ($stat['size'] ?? 0),
            'sha256' => (string) ($stat['sha256'] ?? ''),
            'mime_type' => (string) ($stat['mime_type'] ?? 'application/octet-stream'),
            'disposition' => $safeDisposition,
            'expires_in_seconds' => $ttl,
            'expires_at' => gmdate('c', $expTs),
            'relative_url' => $relativeUrl,
            'url' => $fullUrl,
        ];
    }

    /**
     * Generates a short-lived HMAC-SHA256 presigned streaming upload URL for a workspace VFS path.
     *
     * @param array<string, mixed> $options
     * @return array<string, mixed>
     */
    public function presignVfsUpload(string $memberId, string $virtualPath, array $options = []): array
    {
        $this->assertWritable();
        $cleanPath = $this->normalizeVirtualPath($virtualPath, false);

        // Preflight path extension against blocked executable/active web formats before minting a URL
        $extPreflight = BinaryUploadValidator::inspect('', $cleanPath, null);
        if (!$extPreflight['ok'] && ($extPreflight['code'] ?? '') !== 'MIME_MISMATCH') {
            throw new McpException(
                (string) ($extPreflight['code'] ?? McpException::VALIDATION_ERROR),
                (string) ($extPreflight['error'] ?? 'Target upload path is not allowed.'),
                ['path' => $cleanPath],
                (int) ($extPreflight['http_status'] ?? 415)
            );
        }

        $ttl = max(30, min(86400, (int) ($options['expires_in_seconds'] ?? 900)));
        $expTs = time() + $ttl;
        $secret = (string) ($this->config['hmac_secret'] ?? '');
        if ($secret === '' || str_starts_with($secret, 'REPLACE_WITH_')) {
            throw new McpException(McpException::INTERNAL_ERROR, 'Agent hmac_secret is not configured for presigned uploads.');
        }

        $maxLimit = $this->maxSingleFileBytes();
        $requestedMax = isset($options['max_bytes']) && is_numeric($options['max_bytes'])
            ? (int) $options['max_bytes']
            : $maxLimit;
        $maxBytes = max(1, min($maxLimit, $requestedMax));

        $expectedSha256 = strtolower(trim((string) ($options['expected_sha256'] ?? $options['sha256'] ?? '')));
        if ($expectedSha256 !== '' && preg_match('/^[a-f0-9]{64}$/', $expectedSha256) !== 1) {
            throw new McpException(McpException::VALIDATION_ERROR, 'expected_sha256 must be a 64-character lowercase hex SHA-256 digest.', [], 400);
        }

        $overwrite = array_key_exists('overwrite', $options) ? (bool) $options['overwrite'] : true;
        $overwriteFlag = $overwrite ? '1' : '0';

        $normalizedMember = strtolower(trim($memberId));
        $canonical = "vfs-upload\n{$normalizedMember}\n{$cleanPath}\n{$expTs}\n{$maxBytes}\n{$expectedSha256}\n{$overwriteFlag}";
        $sig = hash_hmac('sha256', $canonical, $secret);

        $queryParams = [
            'path' => $cleanPath,
            'exp' => (string) $expTs,
            'max_bytes' => (string) $maxBytes,
            'overwrite' => $overwriteFlag,
        ];
        if ($expectedSha256 !== '') {
            $queryParams['sha256'] = $expectedSha256;
        }
        $queryParams['sig'] = $sig;

        $relativeUrl = '/workspace/' . rawurlencode($normalizedMember) . '/upload?' . http_build_query($queryParams, '', '&', PHP_QUERY_RFC3986);
        $scheme = (!empty($_SERVER['HTTPS']) && strtolower((string) $_SERVER['HTTPS']) !== 'off') ? 'https' : 'http';
        if (!empty($_SERVER['HTTP_X_FORWARDED_PROTO'])) {
            $proto = strtolower(trim(explode(',', (string) $_SERVER['HTTP_X_FORWARDED_PROTO'])[0]));
            if ($proto === 'https' || $proto === 'http') {
                $scheme = $proto;
            }
        }
        $host = trim((string) ($_SERVER['HTTP_HOST'] ?? ''));
        $fullUrl = $host !== '' ? ($scheme . '://' . $host . $relativeUrl) : $relativeUrl;

        return [
            'member_id' => $normalizedMember,
            'path' => $cleanPath,
            'method' => 'PUT',
            'allowed_methods' => ['PUT', 'POST'],
            'max_bytes' => $maxBytes,
            'expected_sha256' => $expectedSha256 !== '' ? $expectedSha256 : null,
            'overwrite' => $overwrite,
            'expires_in_seconds' => $ttl,
            'expires_at' => gmdate('c', $expTs),
            'relative_url' => $relativeUrl,
            'url' => $fullUrl,
        ];
    }

    /**
     * Streams a raw binary upload directly to a confined 0600 staging temp file while computing
     * SHA-256 on the fly, validating first-512-byte magic bytes (blocking executables, active
     * HTML/SVG/JS, and binary MIME mismatches with HTTP 415), enforcing per-file and workspace
     * quotas mid-stream, committing atomically to content-addressed blob storage + workspace.zip,
     * and deterministically cleaning up staging files on every exit path.
     *
     * @param resource $inputStream
     * @param array<string, mixed> $options
     * @return array<string, mixed>
     */
    public function streamUploadVfsFile(
        string $memberId,
        string $virtualPath,
        mixed $inputStream,
        int $quotaBytes,
        array $options = []
    ): array {
        $this->assertWritable();
        $this->assertZipAvailable();

        if (!is_resource($inputStream)) {
            throw new McpException(McpException::VALIDATION_ERROR, 'Upload input stream is unavailable.', [], 400);
        }

        $cleanPath = $this->normalizeVirtualPath($virtualPath, false);
        $declaredContentType = isset($options['content_type']) && is_string($options['content_type'])
            ? trim($options['content_type'])
            : null;
        $expectedSha256 = strtolower(trim((string) ($options['expected_sha256'] ?? $options['sha256'] ?? '')));
        if ($expectedSha256 !== '' && preg_match('/^[a-f0-9]{64}$/', $expectedSha256) !== 1) {
            throw new McpException(
                McpException::VALIDATION_ERROR,
                'expected_sha256 must be a 64-character lowercase hex SHA-256 digest.',
                ['path' => $cleanPath],
                400
            );
        }

        $overwrite = array_key_exists('overwrite', $options) ? (bool) $options['overwrite'] : true;
        $ttlSeconds = isset($options['ttl_seconds']) && is_numeric($options['ttl_seconds'])
            ? (int) $options['ttl_seconds']
            : null;
        if ($ttlSeconds !== null && ($ttlSeconds < 1 || $ttlSeconds > 31536000)) {
            throw new McpException(McpException::VALIDATION_ERROR, 'ttl_seconds must be between 1 and 31536000.', [], 400);
        }
        $expiresAt = $ttlSeconds !== null ? time() + $ttlSeconds : null;

        $tags = $this->normalizeUploadTags($options['tags'] ?? []);

        $maxLimit = $this->maxSingleFileBytes();
        $requestedMax = isset($options['max_bytes']) && is_numeric($options['max_bytes'])
            ? (int) $options['max_bytes']
            : $maxLimit;
        $effectiveMaxFileBytes = max(1, min($maxLimit, $requestedMax));

        $declaredLength = isset($options['content_length']) && is_numeric($options['content_length'])
            ? (int) $options['content_length']
            : null;
        if ($declaredLength !== null && $declaredLength > $effectiveMaxFileBytes) {
            throw new McpException(
                'PAYLOAD_TOO_LARGE',
                sprintf('Upload Content-Length (%d bytes) exceeds maximum file limit (%d bytes).', $declaredLength, $effectiveMaxFileBytes),
                ['content_length' => $declaredLength, 'max_bytes' => $effectiveMaxFileBytes, 'path' => $cleanPath],
                413
            );
        }

        $this->provisionWorkspace($memberId);
        $dirs = $this->resolveMemberDirs($memberId);
        $usagePre = $this->getUsageMetrics($memberId, $quotaBytes);

        // Mid-stream quota ceiling: never allow a single stream to exceed remaining workspace quota
        $streamQuotaCeiling = $quotaBytes > 0
            ? max(0, $quotaBytes - ($overwrite ? (int) $usagePre['db_bytes'] : (int) $usagePre['total_bytes']))
            : PHP_INT_MAX;
        if ($declaredLength !== null && $quotaBytes > 0 && $declaredLength > $streamQuotaCeiling) {
            throw new McpException(
                'INSUFFICIENT_STORAGE',
                'Upload exceeds member workspace storage quota.',
                ['content_length' => $declaredLength, 'quota_bytes' => $quotaBytes, 'used_bytes' => (int) $usagePre['total_bytes']],
                507
            );
        }

        $vfsReal = realpath($dirs['vfs']);
        if ($vfsReal === false) {
            throw new McpException(McpException::INTERNAL_ERROR, 'Unable to resolve member VFS directory.', [], 500);
        }

        $stagingDir = $vfsReal . DIRECTORY_SEPARATOR . '.staging';
        $blobsRoot = $vfsReal . DIRECTORY_SEPARATOR . 'blobs';
        if (!is_dir($stagingDir) && !@mkdir($stagingDir, 0700, true) && !is_dir($stagingDir)) {
            throw new McpException(McpException::INTERNAL_ERROR, 'Unable to create VFS staging directory.', [], 500);
        }
        if (!is_dir($blobsRoot) && !@mkdir($blobsRoot, 0700, true) && !is_dir($blobsRoot)) {
            throw new McpException(McpException::INTERNAL_ERROR, 'Unable to create VFS blob storage directory.', [], 500);
        }

        $stagingReal = realpath($stagingDir);
        if ($stagingReal === false || !str_starts_with($stagingReal, $vfsReal . DIRECTORY_SEPARATOR)) {
            throw new McpException(McpException::INTERNAL_ERROR, 'VFS staging directory confinement check failed.', [], 500);
        }

        $tmpName = 'upload_' . bin2hex(random_bytes(12)) . '.tmp';
        $tmpPath = $stagingReal . DIRECTORY_SEPARATOR . $tmpName;
        $fp = @fopen($tmpPath, 'xb');
        if ($fp === false) {
            throw new McpException(McpException::INTERNAL_ERROR, 'Unable to allocate private staging temp file.', [], 500);
        }
        @chmod($tmpPath, 0600);

        $committed = false;
        try {
            $hashCtx = hash_init('sha256');
            $headBuf = '';
            $headerChecked = false;
            $inspection = null;
            $bytesWritten = 0;

            while (!feof($inputStream)) {
                $chunk = fread($inputStream, 65536);
                if ($chunk === false) {
                    throw new McpException(McpException::INTERNAL_ERROR, 'Failed reading upload stream.', [], 500);
                }
                $chunkLen = strlen($chunk);
                if ($chunkLen === 0) {
                    continue;
                }

                if (!$headerChecked) {
                    $needed = BinaryUploadValidator::SNIFF_BYTES - strlen($headBuf);
                    if ($needed > 0) {
                        $headBuf .= substr($chunk, 0, $needed);
                    }
                    if (strlen($headBuf) >= BinaryUploadValidator::SNIFF_BYTES) {
                        $inspection = BinaryUploadValidator::inspect($headBuf, $cleanPath, $declaredContentType);
                        $headerChecked = true;
                        if (!$inspection['ok']) {
                            throw new McpException(
                                (string) ($inspection['code'] ?? 'MIME_MISMATCH'),
                                (string) ($inspection['error'] ?? 'Upload rejected by magic-byte validator.'),
                                [
                                    'path' => $cleanPath,
                                    'detected_mime' => $inspection['detected_mime'] ?? null,
                                ],
                                (int) ($inspection['http_status'] ?? 415)
                            );
                        }
                    }
                }

                $bytesWritten += $chunkLen;
                if ($bytesWritten > $effectiveMaxFileBytes) {
                    throw new McpException(
                        'PAYLOAD_TOO_LARGE',
                        sprintf('Upload exceeded maximum file size limit (%d bytes) mid-stream.', $effectiveMaxFileBytes),
                        ['bytes_received' => $bytesWritten, 'max_bytes' => $effectiveMaxFileBytes, 'path' => $cleanPath],
                        413
                    );
                }

                if ($quotaBytes > 0 && $bytesWritten > $streamQuotaCeiling) {
                    throw new McpException(
                        'INSUFFICIENT_STORAGE',
                        'Upload exceeded member workspace storage quota mid-stream.',
                        ['bytes_received' => $bytesWritten, 'quota_bytes' => $quotaBytes, 'path' => $cleanPath],
                        507
                    );
                }

                hash_update($hashCtx, $chunk);

                $offset = 0;
                while ($offset < $chunkLen) {
                    $written = fwrite($fp, $offset === 0 ? $chunk : substr($chunk, $offset));
                    if ($written === false || $written === 0) {
                        throw new McpException(McpException::INTERNAL_ERROR, 'Failed writing chunk to staging file.', [], 500);
                    }
                    $offset += $written;
                }
            }

            fclose($fp);
            $fp = null;

            if (!$headerChecked) {
                $inspection = BinaryUploadValidator::inspect($headBuf, $cleanPath, $declaredContentType);
                if (!$inspection['ok']) {
                    throw new McpException(
                        (string) ($inspection['code'] ?? 'MIME_MISMATCH'),
                        (string) ($inspection['error'] ?? 'Upload rejected by magic-byte validator.'),
                        [
                            'path' => $cleanPath,
                            'detected_mime' => $inspection['detected_mime'] ?? null,
                        ],
                        (int) ($inspection['http_status'] ?? 415)
                    );
                }
            }

            $sha256 = hash_final($hashCtx);
            if ($expectedSha256 !== '' && !hash_equals($expectedSha256, $sha256)) {
                throw new McpException(
                    'CHECKSUM_MISMATCH',
                    'Uploaded file SHA-256 does not match expected_sha256.',
                    [
                        'path' => $cleanPath,
                        'expected_sha256' => $expectedSha256,
                        'actual_sha256' => $sha256,
                    ],
                    400
                );
            }

            $effectiveMime = (string) ($inspection['effective_mime'] ?? $this->guessMimeType($cleanPath));
            $detectedMime = $inspection['detected_mime'] ?? null;

            return $this->withVfsLock($dirs['lock'], function () use (
                $dirs,
                $blobsRoot,
                $tmpPath,
                &$committed,
                $memberId,
                $cleanPath,
                $bytesWritten,
                $sha256,
                $effectiveMime,
                $detectedMime,
                $tags,
                $overwrite,
                $expiresAt,
                $quotaBytes
            ): array {
                $this->pruneExpiredVfsEntries($dirs);
                $usageBefore = $this->getUsageMetrics($memberId, $quotaBytes);

                $zip = new ZipArchive();
                if ($zip->open($dirs['zip'], ZipArchive::CREATE) !== true) {
                    throw new McpException(McpException::INTERNAL_ERROR, 'Unable to open member workspace ZIP archive.', [], 500);
                }

                $zipClosed = false;
                try {
                    $existingStat = $zip->statName($cleanPath);
                    $isExisting = is_array($existingStat);
                    $existingSize = $isExisting ? (int) ($existingStat['size'] ?? 0) : 0;

                    if ($isExisting && !$overwrite) {
                        throw new McpException(
                            McpException::CONFLICT,
                            "File '{$cleanPath}' already exists and overwrite=false.",
                            ['path' => $cleanPath],
                            409
                        );
                    }

                    if (!$isExisting && (int) $usageBefore['vfs_entries'] >= $this->maxVfsEntries()) {
                        throw new McpException(
                            'INSUFFICIENT_STORAGE',
                            sprintf('Workspace VFS entry limit (%d files) reached.', $this->maxVfsEntries()),
                            ['max_vfs_entries' => $this->maxVfsEntries()],
                            507
                        );
                    }

                    $projectedBytes = (int) $usageBefore['total_bytes'] - $existingSize + $bytesWritten;
                    if ($quotaBytes > 0 && $projectedBytes > $quotaBytes) {
                        throw new McpException(
                            'INSUFFICIENT_STORAGE',
                            'Member workspace storage quota exceeded. Free space or increase quota first.',
                            [
                                'projected_bytes' => $projectedBytes,
                                'quota_bytes' => $quotaBytes,
                                'size' => $bytesWritten,
                            ],
                            507
                        );
                    }

                    // Commit atomically into content-addressed blob storage (deduplicated by SHA-256)
                    $shard1 = substr($sha256, 0, 2);
                    $shard2 = substr($sha256, 2, 2);
                    $blobDir = $blobsRoot . DIRECTORY_SEPARATOR . $shard1 . DIRECTORY_SEPARATOR . $shard2;
                    if (!is_dir($blobDir) && !@mkdir($blobDir, 0700, true) && !is_dir($blobDir)) {
                        throw new McpException(McpException::INTERNAL_ERROR, 'Unable to create CAS blob shard directory.', [], 500);
                    }
                    $blobPath = $blobDir . DIRECTORY_SEPARATOR . $sha256;
                    $deduplicated = false;
                    if (is_file($blobPath)) {
                        $deduplicated = true;
                    } else {
                        if (!@rename($tmpPath, $blobPath)) {
                            throw new McpException(McpException::INTERNAL_ERROR, 'Failed to atomically commit uploaded blob.', [], 500);
                        }
                        @chmod($blobPath, 0600);
                        $committed = true;
                    }

                    // Stream directly from CAS blob on disk into workspace.zip without loading file into RAM
                    if ($isExisting) {
                        $zip->deleteName($cleanPath);
                    }
                    if (!$zip->addFile($blobPath, $cleanPath)) {
                        throw new McpException(McpException::INTERNAL_ERROR, 'Failed to add uploaded file to workspace.zip.', [], 500);
                    }
                    if (defined('ZipArchive::CM_STORE') && BinaryUploadValidator::isCheckedBinaryMime($effectiveMime)) {
                        @$zip->setCompressionName($cleanPath, ZipArchive::CM_STORE);
                    }
                    if (!$zip->close()) {
                        throw new McpException(McpException::INTERNAL_ERROR, 'Failed to flush workspace.zip archive after upload.', [], 500);
                    }
                    $zipClosed = true;
                } finally {
                    if (!$zipClosed) {
                        @$zip->close();
                    }
                }

                $this->upsertVfsMeta($dirs, $cleanPath, $bytesWritten, $sha256, $effectiveMime, $expiresAt, $tags, $sha256);
                $this->invalidateWorkspaceCache($memberId);

                $normalizedMember = strtolower(trim($memberId));
                $encodedPath = implode('/', array_map('rawurlencode', explode('/', $cleanPath)));

                return [
                    'member_id' => $normalizedMember,
                    'path' => $cleanPath,
                    'size' => $bytesWritten,
                    'sha256' => $sha256,
                    'mime_type' => $effectiveMime,
                    'detected_mime' => $detectedMime,
                    'tags' => $tags,
                    'deduplicated' => $deduplicated,
                    'blob_ref' => "blobs/{$shard1}/{$shard2}/{$sha256}",
                    'replaced' => $isExisting,
                    'expires_at' => $expiresAt !== null ? gmdate('c', $expiresAt) : null,
                    'download_url' => '/workspace/' . rawurlencode($normalizedMember) . '/files/' . $encodedPath,
                    'quota' => $this->getUsageMetrics($memberId, $quotaBytes),
                ];
            });
        } finally {
            if (is_resource($fp)) {
                @fclose($fp);
            }
            if (!$committed && is_file($tmpPath)) {
                @unlink($tmpPath);
            }
        }
    }

    /**
     * Normalizes optional upload metadata tags (comma-separated string or array).
     *
     * @return string[]
     */
    private function normalizeUploadTags(mixed $raw): array
    {
        $items = is_array($raw)
            ? $raw
            : (is_string($raw) && trim($raw) !== '' ? explode(',', $raw) : []);
        $seen = [];
        $out = [];
        foreach ($items as $item) {
            if (!is_string($item)) {
                continue;
            }
            $tag = strtolower(trim((string) preg_replace('/[^a-zA-Z0-9._-]+/', '-', $item)));
            $tag = trim($tag, '-');
            if (strlen($tag) >= 2 && strlen($tag) <= 32 && !isset($seen[$tag])) {
                $seen[$tag] = true;
                $out[] = $tag;
                if (count($out) >= 12) {
                    break;
                }
            }
        }
        return $out;
    }

    /**
     * Deletes a file or virtual folder prefix inside workspace.zip.
     *
     * @return array<string, mixed>
     */
    public function deleteVfsPath(string $memberId, string $virtualPath, bool $recursive, int $quotaBytes, bool $dryRun = false): array
    {
        $this->assertWritable();
        $this->assertZipAvailable();
        $this->provisionWorkspace($memberId);

        $cleanPath = $this->normalizeVirtualPath($virtualPath, false);
        $dirs = $this->resolveMemberDirs($memberId);

        return $this->withVfsLock($dirs['lock'], function () use ($dirs, $memberId, $cleanPath, $recursive, $quotaBytes, $dryRun): array {
            $zip = new ZipArchive();
            if (!is_file($dirs['zip']) || $zip->open($dirs['zip']) !== true) {
                throw new McpException(McpException::INTERNAL_ERROR, 'Unable to open member workspace ZIP archive.');
            }

            $deleted = [];
            try {
                if ($zip->locateName($cleanPath) !== false) {
                    if (!$dryRun) {
                        $zip->deleteName($cleanPath);
                    }
                    $deleted[] = $cleanPath;
                } elseif ($recursive) {
                    $prefix = $cleanPath . '/';
                    for ($i = $zip->numFiles - 1; $i >= 0; $i--) {
                        $name = $zip->getNameIndex($i);
                        if (is_string($name) && str_starts_with(str_replace('\\', '/', $name), $prefix)) {
                            if (!$dryRun) {
                                $zip->deleteIndex($i);
                            }
                            $deleted[] = $name;
                        }
                    }
                }
            } finally {
                $zip->close();
            }

            if (count($deleted) === 0) {
                throw new McpException(McpException::FILE_NOT_FOUND, 'No matching file or folder found in workspace ZIP: ' . $cleanPath, ['path' => $cleanPath], 404);
            }

            if ($dryRun) {
                return [
                    'dry_run' => true,
                    'member_id' => $memberId,
                    'would_delete_count' => count($deleted),
                    'would_delete' => $deleted,
                ];
            }

            $this->deleteVfsMeta($dirs, $deleted);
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

    private function maxBatchFiles(): int
    {
        $ws = is_array($this->config['workspaces'] ?? null) ? $this->config['workspaces'] : [];
        return max(1, min(500, (int) ($ws['max_batch_files'] ?? self::DEFAULT_MAX_BATCH_FILES)));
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

    // -------------------------------------------------------------------------
    // VFS Sidecar Metadata Index (1-inode SQLite index for ETag, MIME & TTL)
    // -------------------------------------------------------------------------

    /**
     * @param array{root: string, db: string, vfs: string, zip: string, lock: string} $dirs
     */
    private function openVfsMetaDb(array $dirs): ?PDO
    {
        if (!extension_loaded('pdo_sqlite')) {
            return null;
        }
        $metaPath = $dirs['vfs'] . DIRECTORY_SEPARATOR . 'vfs_meta.sqlite';
        $pdo = SqliteConnectionFactory::open($metaPath);
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS vfs_meta (
                path TEXT PRIMARY KEY,
                size_bytes INTEGER NOT NULL,
                sha256 TEXT NOT NULL,
                mime_type TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                expires_at INTEGER NULL,
                tags_json TEXT NULL,
                blob_sha256 TEXT NULL,
                change_seq INTEGER NOT NULL DEFAULT 0
            )'
        );
        SqliteConnectionFactory::ensureColumns($pdo, 'vfs_meta', [
            'tags_json' => 'TEXT NULL',
            'blob_sha256' => 'TEXT NULL',
            'change_seq' => 'INTEGER NOT NULL DEFAULT 0',
        ]);
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS vfs_tombstones (
                path TEXT PRIMARY KEY,
                change_seq INTEGER NOT NULL,
                deleted_at TEXT NOT NULL,
                previous_sha256 TEXT NULL,
                previous_size INTEGER NOT NULL DEFAULT 0
            )'
        );
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS vfs_seq_counter (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                seq INTEGER NOT NULL DEFAULT 0
            )'
        );
        $pdo->exec('INSERT OR IGNORE INTO vfs_seq_counter (id, seq) VALUES (1, 0)');
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_vfs_meta_seq ON vfs_meta (change_seq)');
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_vfs_tombstones_seq ON vfs_tombstones (change_seq)');

        return $pdo;
    }

    /**
     * Atomically allocates the next monotonic change sequence integer inside an active transaction or standalone update.
     */
    private function nextVfsChangeSeq(PDO $pdo): int
    {
        $pdo->exec('UPDATE vfs_seq_counter SET seq = seq + 1 WHERE id = 1');
        return (int) ($pdo->query('SELECT seq FROM vfs_seq_counter WHERE id = 1')->fetchColumn() ?: 1);
    }

    /**
     * Ensures pre-existing ZIP entries or pre-v1.7.0 vfs_meta rows with change_seq=0
     * are assigned deterministic monotonic sequence numbers before serving incremental sync feeds.
     *
     * @param array{root: string, db: string, vfs: string, zip: string, lock: string} $dirs
     */
    private function ensureLegacyVfsMetaIndexed(array $dirs): void
    {
        try {
            $pdo = $this->openVfsMetaDb($dirs);
            if ($pdo === null) {
                return;
            }

            // 1. Backfill any existing vfs_meta rows that still have change_seq = 0
            $zeroRows = $pdo->query('SELECT path FROM vfs_meta WHERE change_seq <= 0 ORDER BY updated_at ASC, path ASC')->fetchAll(PDO::FETCH_COLUMN);
            if (is_array($zeroRows) && count($zeroRows) > 0) {
                $pdo->exec('BEGIN IMMEDIATE');
                try {
                    $upd = $pdo->prepare('UPDATE vfs_meta SET change_seq = ? WHERE path = ?');
                    foreach ($zeroRows as $p) {
                        $seq = $this->nextVfsChangeSeq($pdo);
                        $upd->execute([$seq, (string) $p]);
                    }
                    $pdo->exec('COMMIT');
                } catch (\Throwable) {
                    if ($pdo->inTransaction()) {
                        $pdo->exec('ROLLBACK');
                    }
                }
            }

            // 2. Index any unindexed ZIP entries so first-time incremental sync returns a complete snapshot
            if (!is_file($dirs['zip'])) {
                return;
            }
            $existingPaths = [];
            $rows = $pdo->query('SELECT path FROM vfs_meta')->fetchAll(PDO::FETCH_COLUMN);
            if (is_array($rows)) {
                foreach ($rows as $r) {
                    $existingPaths[(string) $r] = true;
                }
            }

            $zip = new ZipArchive();
            if ($zip->open($dirs['zip']) !== true) {
                return;
            }
            $toInsert = [];
            try {
                for ($i = 0; $i < $zip->numFiles; $i++) {
                    $stat = $zip->statIndex($i);
                    if (!is_array($stat)) {
                        continue;
                    }
                    $name = str_replace('\\', '/', (string) ($stat['name'] ?? ''));
                    if ($name === '' || str_ends_with($name, '/') || isset($existingPaths[$name])) {
                        continue;
                    }
                    $bytes = $this->readZipEntryStreamBounded($zip, $name, $i, $this->maxSingleFileBytes());
                    $toInsert[] = [
                        'path' => $name,
                        'size_bytes' => strlen($bytes),
                        'sha256' => hash('sha256', $bytes),
                        'mime_type' => $this->guessMimeType($name),
                        'expires_at' => null,
                    ];
                }
            } finally {
                $zip->close();
            }

            if (count($toInsert) > 0) {
                $this->upsertVfsMetaBatch($dirs, $toInsert);
            }
        } catch (\Throwable) {
            // Best-effort legacy backfill
        }
    }

    /**
     * @param array{root: string, db: string, vfs: string, zip: string, lock: string} $dirs
     * @return array<string, array<string, mixed>>
     */
    private function loadVfsMetaMap(array $dirs): array
    {
        try {
            $pdo = $this->openVfsMetaDb($dirs);
            if ($pdo === null) {
                return [];
            }
            $rows = $pdo->query('SELECT * FROM vfs_meta')->fetchAll(PDO::FETCH_ASSOC);
            $map = [];
            foreach ($rows as $row) {
                $map[(string) $row['path']] = $row;
            }
            return $map;
        } catch (\Throwable) {
            return [];
        }
    }

    /**
     * @param array{root: string, db: string, vfs: string, zip: string, lock: string} $dirs
     * @param string[]|null $tags
     */
    private function upsertVfsMeta(
        array $dirs,
        string $path,
        int $sizeBytes,
        string $sha256,
        string $mimeType,
        ?int $expiresAt,
        ?array $tags = null,
        ?string $blobSha256 = null
    ): void {
        try {
            $pdo = $this->openVfsMetaDb($dirs);
            if ($pdo === null) {
                return;
            }
            $nowIso = gmdate('c');
            $tagsJson = $tags !== null && count($tags) > 0
                ? (string) json_encode(array_values($tags), JSON_UNESCAPED_SLASHES)
                : null;
            $pdo->exec('BEGIN IMMEDIATE');
            try {
                $seq = $this->nextVfsChangeSeq($pdo);
                $clearTomb = $pdo->prepare('DELETE FROM vfs_tombstones WHERE path = ?');
                $clearTomb->execute([$path]);

                $stmt = $pdo->prepare(
                    'INSERT INTO vfs_meta (path, size_bytes, sha256, mime_type, created_at, updated_at, expires_at, tags_json, blob_sha256, change_seq)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                     ON CONFLICT(path) DO UPDATE SET
                       size_bytes = excluded.size_bytes,
                       sha256 = excluded.sha256,
                       mime_type = excluded.mime_type,
                       updated_at = excluded.updated_at,
                       expires_at = excluded.expires_at,
                       tags_json = COALESCE(excluded.tags_json, vfs_meta.tags_json),
                       blob_sha256 = COALESCE(excluded.blob_sha256, vfs_meta.blob_sha256),
                       change_seq = excluded.change_seq'
                );
                $stmt->execute([$path, $sizeBytes, $sha256, $mimeType, $nowIso, $nowIso, $expiresAt, $tagsJson, $blobSha256, $seq]);
                $pdo->exec('COMMIT');
            } catch (\Throwable) {
                if ($pdo->inTransaction()) {
                    $pdo->exec('ROLLBACK');
                }
            }
        } catch (\Throwable) {
            // Best-effort sidecar update
        }
    }

    /**
     * Atomically upserts multiple VFS metadata rows in a single SQLite BEGIN IMMEDIATE transaction.
     *
     * @param array{root: string, db: string, vfs: string, zip: string, lock: string} $dirs
     * @param array<int, array{path: string, size_bytes: int, sha256: string, mime_type: string, expires_at: ?int}> $entries
     */
    private function upsertVfsMetaBatch(array $dirs, array $entries): void
    {
        if (count($entries) === 0) {
            return;
        }
        try {
            $pdo = $this->openVfsMetaDb($dirs);
            if ($pdo === null) {
                return;
            }
            $nowIso = gmdate('c');
            $clearTomb = $pdo->prepare('DELETE FROM vfs_tombstones WHERE path = ?');
            $stmt = $pdo->prepare(
                'INSERT INTO vfs_meta (path, size_bytes, sha256, mime_type, created_at, updated_at, expires_at, change_seq)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(path) DO UPDATE SET
                   size_bytes = excluded.size_bytes,
                   sha256 = excluded.sha256,
                   mime_type = excluded.mime_type,
                   updated_at = excluded.updated_at,
                   expires_at = excluded.expires_at,
                   change_seq = excluded.change_seq'
            );
            $pdo->exec('BEGIN IMMEDIATE');
            try {
                foreach ($entries as $entry) {
                    $seq = $this->nextVfsChangeSeq($pdo);
                    $clearTomb->execute([$entry['path']]);
                    $stmt->execute([
                        $entry['path'],
                        $entry['size_bytes'],
                        $entry['sha256'],
                        $entry['mime_type'],
                        $nowIso,
                        $nowIso,
                        $entry['expires_at'],
                        $seq,
                    ]);
                }
                $pdo->exec('COMMIT');
            } catch (\Throwable) {
                if ($pdo->inTransaction()) {
                    $pdo->exec('ROLLBACK');
                }
            }
        } catch (\Throwable) {
            // Best-effort batched sidecar update
        }
    }

    /**
     * Removes deleted paths from vfs_meta and records soft-delete tombstones with monotonic change_seq.
     *
     * @param array{root: string, db: string, vfs: string, zip: string, lock: string} $dirs
     * @param string[] $paths
     */
    private function deleteVfsMeta(array $dirs, array $paths): void
    {
        if (count($paths) === 0) {
            return;
        }
        try {
            $pdo = $this->openVfsMetaDb($dirs);
            if ($pdo === null) {
                return;
            }
            $nowIso = gmdate('c');
            $sel = $pdo->prepare('SELECT sha256, size_bytes FROM vfs_meta WHERE path = ?');
            $tomb = $pdo->prepare(
                'INSERT INTO vfs_tombstones (path, change_seq, deleted_at, previous_sha256, previous_size)
                 VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT(path) DO UPDATE SET
                   change_seq = excluded.change_seq,
                   deleted_at = excluded.deleted_at,
                   previous_sha256 = excluded.previous_sha256,
                   previous_size = excluded.previous_size'
            );
            $del = $pdo->prepare('DELETE FROM vfs_meta WHERE path = ?');
            $pdo->exec('BEGIN IMMEDIATE');
            try {
                foreach ($paths as $p) {
                    $sel->execute([$p]);
                    $prev = $sel->fetch(PDO::FETCH_ASSOC);
                    $prevSha = is_array($prev) && isset($prev['sha256']) ? (string) $prev['sha256'] : null;
                    $prevSize = is_array($prev) && isset($prev['size_bytes']) ? (int) $prev['size_bytes'] : 0;
                    $seq = $this->nextVfsChangeSeq($pdo);
                    $tomb->execute([$p, $seq, $nowIso, $prevSha, $prevSize]);
                    $del->execute([$p]);
                }
                $pdo->exec('COMMIT');
            } catch (\Throwable) {
                if ($pdo->inTransaction()) {
                    $pdo->exec('ROLLBACK');
                }
            }
        } catch (\Throwable) {
            // Best-effort sidecar cleanup
        }
    }

    /**
     * Removes any VFS entries whose TTL has expired from workspace.zip and records tombstones.
     *
     * @param array{root: string, db: string, vfs: string, zip: string, lock: string} $dirs
     */
    private function pruneExpiredVfsEntries(array $dirs): void
    {
        try {
            $pdo = $this->openVfsMetaDb($dirs);
            if ($pdo === null) {
                return;
            }
            $now = time();
            $stmt = $pdo->prepare('SELECT path FROM vfs_meta WHERE expires_at IS NOT NULL AND expires_at <= ?');
            $stmt->execute([$now]);
            $expired = $stmt->fetchAll(PDO::FETCH_COLUMN);
            if (!is_array($expired) || count($expired) === 0) {
                return;
            }
            $zip = new ZipArchive();
            if (is_file($dirs['zip']) && $zip->open($dirs['zip']) === true) {
                foreach ($expired as $p) {
                    $zip->deleteName((string) $p);
                }
                $zip->close();
            }
            $expiredPaths = array_map(static fn(mixed $p): string => (string) $p, $expired);
            $this->deleteVfsMeta($dirs, $expiredPaths);
        } catch (\Throwable) {
            // Best-effort expiration cleanup
        }
    }
}
