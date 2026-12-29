<?php
declare(strict_types=1);

namespace PapiHost;

use PapiHost\Core\SqliteConnectionFactory;
use PDO;

/**
 * Multi-database MariaDB / MySQL credential registry and Site/Workspace access manager.
 *
 * Security design:
 *  - Credentials are stored outside public/ in storage/data/mariadb.sqlite (0640).
 *  - Passwords are encrypted at rest with AES-256-GCM (ext-openssl) using a key derived
 *    from hmac_secret + api_key, and are never returned in API responses or logs.
 *  - Sites (domains) and member workspaces can only open or query MariaDB aliases for
 *    which an enabled grant explicitly authorizes them, enforcing read_only / read_write,
 *    allow_ddl, table_prefix, and max_rows boundaries.
 */
final class MariaDbManager
{
    private const ALIAS_REGEX = '/^[a-z0-9][a-z0-9_-]{1,47}$/';
    private const DB_NAME_REGEX = '/^[a-zA-Z0-9_$-]{1,64}$/';
    private const USER_REGEX = '/^[a-zA-Z0-9_.@-]{1,64}$/';
    private const HOST_REGEX = '/^[a-zA-Z0-9._:-]{1,253}$/';
    private const TABLE_IDENT_REGEX = '/^[a-zA-Z0-9_]{1,64}$/';
    private const TABLE_PREFIX_REGEX = '/^[a-zA-Z0-9_]{0,32}$/';
    private const SITE_REGEX = '/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i';
    private const WORKSPACE_REGEX = '/^[a-z0-9][a-z0-9_-]{1,63}$/i';
    private const DEFAULT_GRANT_MAX_ROWS = 1000;
    private const MAX_QUERY_ROWS_LIMIT = 50000;

    /** @var array<string, mixed> */
    private array $config;
    private Security $security;
    private ?PDO $registryPdo = null;

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(Security $security, array $config)
    {
        $this->security = $security;
        $this->config = $config;
    }

    /**
     * @return array<string, mixed>
     */
    public function getCapabilities(): array
    {
        $list = $this->listDatabases();
        $grants = $this->listGrants();
        return [
            'enabled' => (bool) ($this->config['mariadb']['enabled'] ?? true),
            'pdo_mysql_loaded' => extension_loaded('pdo_mysql'),
            'pdo_sqlite_loaded' => extension_loaded('pdo_sqlite'),
            'openssl_loaded' => extension_loaded('openssl'),
            'read_only_host' => $this->security->isReadOnly(),
            'databases_count' => count($list['databases']),
            'grants_count' => count($grants['grants']),
        ];
    }

    /**
     * Lists all registered MariaDB databases (merged static config + encrypted SQLite registry).
     * Never returns raw passwords.
     *
     * @return array<string, mixed>
     */
    public function listDatabases(): array
    {
        $records = [];

        foreach ($this->loadConfigDatabases() as $alias => $item) {
            $records[$alias] = $this->toPublicRecord($item, 'config');
        }

        foreach ($this->loadStoredDatabases() as $item) {
            $alias = (string) $item['alias'];
            $records[$alias] = $this->toPublicRecord($item, 'php_host');
        }

        ksort($records);
        return [
            'databases' => array_values($records),
            'count' => count($records),
            'pdo_mysql_loaded' => extension_loaded('pdo_mysql'),
        ];
    }

    /**
     * Creates or updates an encrypted MariaDB database profile.
     *
     * @param array<string, mixed> $input
     * @return array<string, mixed>
     */
    public function upsertDatabase(array $input): array
    {
        $this->assertWritable();

        $alias = strtolower(trim((string) ($input['alias'] ?? '')));
        if (preg_match(self::ALIAS_REGEX, $alias) !== 1) {
            throw new \InvalidArgumentException('alias must be 2-48 lowercase letters, numbers, _ or -.');
        }

        $label = trim((string) ($input['label'] ?? $alias));
        if (strlen($label) < 2 || strlen($label) > 80) {
            throw new \InvalidArgumentException('label must be between 2 and 80 characters.');
        }

        $host = trim((string) ($input['host'] ?? 'localhost'));
        $socket = trim((string) ($input['socket'] ?? ''));
        if ($host === '' && $socket === '') {
            throw new \InvalidArgumentException('Provide either host or socket.');
        }
        if ($host !== '' && preg_match(self::HOST_REGEX, $host) !== 1) {
            throw new \InvalidArgumentException('Invalid MariaDB host value.');
        }
        if ($socket !== '' && (!str_starts_with($socket, '/') || str_contains($socket, '..') || preg_match('/[\s;\'"\\\\]/', $socket) === 1)) {
            throw new \InvalidArgumentException('Invalid Unix socket path.');
        }

        $port = (int) ($input['port'] ?? 3306);
        if ($port < 1 || $port > 65535) {
            throw new \InvalidArgumentException('port must be between 1 and 65535.');
        }

        $database = trim((string) ($input['database'] ?? ''));
        if (preg_match(self::DB_NAME_REGEX, $database) !== 1) {
            throw new \InvalidArgumentException('Invalid MariaDB database name.');
        }

        $username = trim((string) ($input['username'] ?? ''));
        if (preg_match(self::USER_REGEX, $username) !== 1) {
            throw new \InvalidArgumentException('Invalid MariaDB username.');
        }

        $charset = strtolower(trim((string) ($input['charset'] ?? 'utf8mb4')));
        if (!in_array($charset, ['utf8mb4', 'utf8mb3', 'latin1'], true)) {
            $charset = 'utf8mb4';
        }

        $tlsMode = strtolower(trim((string) ($input['tls_mode'] ?? 'preferred')));
        if (!in_array($tlsMode, ['disabled', 'preferred', 'required'], true)) {
            $tlsMode = 'preferred';
        }

        $allowWrites = !empty($input['allow_writes']) ? 1 : 0;
        $maxConnections = max(1, min(500, (int) ($input['max_connections'] ?? 15)));
        $provider = mb_substr(trim((string) ($input['provider'] ?? 'Shared Hosting')), 0, 64);
        $notes = mb_substr(trim((string) ($input['notes'] ?? '')), 0, 400);

        $pdo = $this->registry();
        $stmt = $pdo->prepare('SELECT * FROM mariadb_databases WHERE alias = ? LIMIT 1');
        $stmt->execute([$alias]);
        $existing = $stmt->fetch(PDO::FETCH_ASSOC);

        $incomingPassword = isset($input['password']) && is_string($input['password']) ? $input['password'] : '';
        if ($incomingPassword !== '') {
            $passwordEnc = $this->encryptSecret($incomingPassword);
            $passwordPreview = $this->maskSecret($incomingPassword);
        } elseif (is_array($existing) && is_string($existing['password_enc'] ?? null) && $existing['password_enc'] !== '') {
            $passwordEnc = (string) $existing['password_enc'];
            $passwordPreview = (string) ($existing['password_preview'] ?? '••••••••');
        } else {
            throw new \InvalidArgumentException('password is required when creating a new MariaDB profile.');
        }

        $now = gmdate('c');
        if (is_array($existing)) {
            $upd = $pdo->prepare(
                'UPDATE mariadb_databases SET label = ?, provider = ?, host = ?, port = ?, socket = ?, db_name = ?, username = ?, password_enc = ?, password_preview = ?, charset = ?, tls_mode = ?, allow_writes = ?, max_connections = ?, notes = ?, updated_at = ? WHERE alias = ?'
            );
            $upd->execute([
                $label,
                $provider,
                $host !== '' ? $host : 'localhost',
                $port,
                $socket,
                $database,
                $username,
                $passwordEnc,
                $passwordPreview,
                $charset,
                $tlsMode,
                $allowWrites,
                $maxConnections,
                $notes,
                $now,
                $alias,
            ]);
            $created = false;
        } else {
            $ins = $pdo->prepare(
                'INSERT INTO mariadb_databases (alias, label, provider, host, port, socket, db_name, username, password_enc, password_preview, charset, tls_mode, allow_writes, max_connections, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            );
            $ins->execute([
                $alias,
                $label,
                $provider,
                $host !== '' ? $host : 'localhost',
                $port,
                $socket,
                $database,
                $username,
                $passwordEnc,
                $passwordPreview,
                $charset,
                $tlsMode,
                $allowWrites,
                $maxConnections,
                $notes,
                $now,
                $now,
            ]);
            $created = true;
        }

        $fresh = $this->findDatabaseRecord($alias);
        return [
            'created' => $created,
            'database' => $fresh !== null ? $this->toPublicRecord($fresh['record'], $fresh['source']) : null,
        ];
    }

    /**
     * Deletes a stored MariaDB database profile and its grants.
     *
     * @return array<string, mixed>
     */
    public function deleteDatabase(string $alias): array
    {
        $this->assertWritable();
        $clean = strtolower(trim($alias));
        if (preg_match(self::ALIAS_REGEX, $clean) !== 1) {
            throw new \InvalidArgumentException('Invalid MariaDB alias.');
        }

        $pdo = $this->registry();
        $grantDel = $pdo->prepare('DELETE FROM mariadb_grants WHERE database_alias = ?');
        $grantDel->execute([$clean]);
        $removedGrants = $grantDel->rowCount();

        $del = $pdo->prepare('DELETE FROM mariadb_databases WHERE alias = ?');
        $del->execute([$clean]);
        if ($del->rowCount() === 0) {
            throw new \RuntimeException(sprintf("Stored MariaDB profile '%s' was not found.", $clean));
        }

        return [
            'alias' => $clean,
            'deleted' => true,
            'removed_grants' => $removedGrants,
        ];
    }

    /**
     * Tests live connectivity to a registered MariaDB database via PDO.
     *
     * @return array<string, mixed>
     */
    public function testConnection(string $alias): array
    {
        $started = microtime(true);
        $pdo = $this->openPdoByAlias($alias);
        $stmt = $pdo->query('SELECT VERSION() AS server_version, DATABASE() AS current_db, CURRENT_USER() AS current_user_name');
        $row = $stmt !== false ? $stmt->fetch(PDO::FETCH_ASSOC) : [];
        $latencyMs = (int) round((microtime(true) - $started) * 1000);

        return [
            'alias' => strtolower(trim($alias)),
            'connected' => true,
            'latency_ms' => $latencyMs,
            'server_version' => (string) ($row['server_version'] ?? 'MariaDB'),
            'database' => (string) ($row['current_db'] ?? ''),
            'current_user' => (string) ($row['current_user_name'] ?? ''),
        ];
    }

    /**
     * Lists site and workspace access grants.
     *
     * @return array<string, mixed>
     */
    public function listGrants(?string $alias = null, ?string $targetType = null, ?string $targetId = null): array
    {
        $grants = [];

        foreach ($this->loadConfigGrants() as $g) {
            $key = $g['database_alias'] . '|' . $g['target_type'] . '|' . $g['target_id'];
            $grants[$key] = $g;
        }

        $pdo = $this->registry();
        $stmt = $pdo->query('SELECT * FROM mariadb_grants ORDER BY updated_at DESC');
        $rows = $stmt !== false ? $stmt->fetchAll(PDO::FETCH_ASSOC) : [];
        foreach ($rows as $row) {
            $normalized = [
                'id' => (string) $row['id'],
                'database_alias' => (string) $row['database_alias'],
                'target_type' => (string) $row['target_type'],
                'target_id' => (string) $row['target_id'],
                'permission' => (string) $row['permission'],
                'allow_ddl' => (bool) $row['allow_ddl'],
                'table_prefix' => (string) $row['table_prefix'],
                'max_rows' => (int) $row['max_rows'],
                'enabled' => (bool) $row['enabled'],
                'notes' => (string) $row['notes'],
                'source' => 'php_host',
                'created_at' => (string) $row['created_at'],
                'updated_at' => (string) $row['updated_at'],
            ];
            $key = $normalized['database_alias'] . '|' . $normalized['target_type'] . '|' . $normalized['target_id'];
            $grants[$key] = $normalized;
        }

        $cleanAlias = $alias !== null ? strtolower(trim($alias)) : '';
        $cleanType = $targetType !== null ? strtolower(trim($targetType)) : '';
        $cleanTarget = $targetId !== null ? strtolower(trim($targetId)) : '';

        $filtered = array_values(array_filter(
            $grants,
            static function (array $g) use ($cleanAlias, $cleanType, $cleanTarget): bool {
                if ($cleanAlias !== '' && $g['database_alias'] !== $cleanAlias) {
                    return false;
                }
                if ($cleanType !== '' && $g['target_type'] !== $cleanType) {
                    return false;
                }
                if ($cleanTarget !== '' && $g['target_id'] !== $cleanTarget) {
                    return false;
                }
                return true;
            }
        ));

        return [
            'grants' => $filtered,
            'count' => count($filtered),
        ];
    }

    /**
     * Grants or updates a Site (domain) or Workspace (member) MariaDB access binding.
     *
     * @param array<string, mixed> $input
     * @return array<string, mixed>
     */
    public function setGrant(array $input): array
    {
        $this->assertWritable();

        $alias = strtolower(trim((string) ($input['database_alias'] ?? $input['alias'] ?? '')));
        if (preg_match(self::ALIAS_REGEX, $alias) !== 1) {
            throw new \InvalidArgumentException('Invalid database_alias.');
        }
        if ($this->findDatabaseRecord($alias) === null) {
            throw new \RuntimeException(sprintf("MariaDB database '%s' is not registered.", $alias));
        }

        $targetType = strtolower(trim((string) ($input['target_type'] ?? 'site')));
        if (!in_array($targetType, ['site', 'workspace'], true)) {
            throw new \InvalidArgumentException('target_type must be "site" or "workspace".');
        }

        $targetId = strtolower(trim((string) ($input['target_id'] ?? '')));
        if ($targetType === 'site') {
            $targetId = (string) preg_replace('#^https?://#', '', $targetId);
            $targetId = (string) preg_replace('#/.*$#', '', $targetId);
            $targetId = (string) preg_replace('#:\d+$#', '', $targetId);
            if (preg_match(self::SITE_REGEX, $targetId) !== 1) {
                throw new \InvalidArgumentException('target_id must be a valid domain hostname for site grants.');
            }
        } elseif (preg_match(self::WORKSPACE_REGEX, $targetId) !== 1) {
            throw new \InvalidArgumentException('target_id must be a valid member ID for workspace grants.');
        }

        $permission = strtolower(trim((string) ($input['permission'] ?? 'read_only')));
        if (!in_array($permission, ['read_only', 'read_write'], true)) {
            $permission = 'read_only';
        }
        $allowDdl = ($permission === 'read_write' && !empty($input['allow_ddl'])) ? 1 : 0;

        $tablePrefix = trim((string) ($input['table_prefix'] ?? ''));
        if (preg_match(self::TABLE_PREFIX_REGEX, $tablePrefix) !== 1) {
            throw new \InvalidArgumentException('table_prefix may only contain letters, numbers, and underscores.');
        }

        $maxRows = max(1, min(self::MAX_QUERY_ROWS_LIMIT, (int) ($input['max_rows'] ?? self::DEFAULT_GRANT_MAX_ROWS)));
        $enabled = array_key_exists('enabled', $input) ? (!empty($input['enabled']) ? 1 : 0) : 1;
        $notes = mb_substr(trim((string) ($input['notes'] ?? '')), 0, 300);
        $now = gmdate('c');

        $pdo = $this->registry();
        $find = $pdo->prepare(
            'SELECT id FROM mariadb_grants WHERE database_alias = ? AND target_type = ? AND target_id = ? LIMIT 1'
        );
        $find->execute([$alias, $targetType, $targetId]);
        $existingId = $find->fetchColumn();

        if (is_string($existingId) && $existingId !== '') {
            $upd = $pdo->prepare(
                'UPDATE mariadb_grants SET permission = ?, allow_ddl = ?, table_prefix = ?, max_rows = ?, enabled = ?, notes = ?, updated_at = ? WHERE id = ?'
            );
            $upd->execute([$permission, $allowDdl, $tablePrefix, $maxRows, $enabled, $notes, $now, $existingId]);
            $grantId = $existingId;
            $created = false;
        } else {
            $grantId = 'mbg_' . bin2hex(random_bytes(6));
            $ins = $pdo->prepare(
                'INSERT INTO mariadb_grants (id, database_alias, target_type, target_id, permission, allow_ddl, table_prefix, max_rows, enabled, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            );
            $ins->execute([
                $grantId,
                $alias,
                $targetType,
                $targetId,
                $permission,
                $allowDdl,
                $tablePrefix,
                $maxRows,
                $enabled,
                $notes,
                $now,
                $now,
            ]);
            $created = true;
        }

        return [
            'created' => $created,
            'grant' => [
                'id' => $grantId,
                'database_alias' => $alias,
                'target_type' => $targetType,
                'target_id' => $targetId,
                'permission' => $permission,
                'allow_ddl' => (bool) $allowDdl,
                'table_prefix' => $tablePrefix,
                'max_rows' => $maxRows,
                'enabled' => (bool) $enabled,
                'notes' => $notes,
                'updated_at' => $now,
            ],
        ];
    }

    /**
     * Revokes a stored grant by ID (or by database_alias + target_type + target_id).
     *
     * @param array<string, mixed> $input
     * @return array<string, mixed>
     */
    public function revokeGrant(array $input): array
    {
        $this->assertWritable();
        $pdo = $this->registry();

        $grantId = trim((string) ($input['grant_id'] ?? $input['id'] ?? ''));
        if ($grantId !== '') {
            $stmt = $pdo->prepare('DELETE FROM mariadb_grants WHERE id = ?');
            $stmt->execute([$grantId]);
            return ['revoked' => $stmt->rowCount() > 0, 'grant_id' => $grantId];
        }

        $alias = strtolower(trim((string) ($input['database_alias'] ?? '')));
        $targetType = strtolower(trim((string) ($input['target_type'] ?? '')));
        $targetId = strtolower(trim((string) ($input['target_id'] ?? '')));
        if ($alias === '' || $targetType === '' || $targetId === '') {
            throw new \InvalidArgumentException('Provide grant_id or (database_alias, target_type, target_id).');
        }

        $stmt = $pdo->prepare(
            'DELETE FROM mariadb_grants WHERE database_alias = ? AND target_type = ? AND target_id = ?'
        );
        $stmt->execute([$alias, $targetType, $targetId]);
        return ['revoked' => $stmt->rowCount() > 0];
    }

    /**
     * Resolves an active enabled grant for a given site domain or member workspace.
     *
     * @return array<string, mixed>|null
     */
    public function resolveActiveGrant(string $targetType, string $targetId, ?string $alias = null): ?array
    {
        $grants = $this->listGrants($alias, $targetType, $targetId)['grants'];
        foreach ($grants as $grant) {
            if (!empty($grant['enabled'])) {
                return $grant;
            }
        }
        return null;
    }

    /**
     * Opens a MariaDB PDO connection authorized strictly for a managed site domain.
     */
    public function openPdoForSite(string $domain, ?string $alias = null): PDO
    {
        $grant = $this->resolveActiveGrant('site', $domain, $alias);
        if ($grant === null) {
            throw new \RuntimeException(
                sprintf(
                    "Site '%s' is not granted access to MariaDB%s.",
                    $domain,
                    $alias !== null && $alias !== '' ? " alias '" . $alias . "'" : ''
                )
            );
        }

        return $this->openPdoByAlias((string) $grant['database_alias']);
    }

    /**
     * Lists MariaDB databases assigned to a specific member workspace.
     *
     * @return array<string, mixed>
     */
    public function listWorkspaceDatabases(string $memberId): array
    {
        $grants = $this->listGrants(null, 'workspace', $memberId)['grants'];
        $items = [];
        foreach ($grants as $grant) {
            if (empty($grant['enabled'])) {
                continue;
            }
            $found = $this->findDatabaseRecord((string) $grant['database_alias']);
            if ($found === null) {
                continue;
            }
            $pub = $this->toPublicRecord($found['record'], $found['source']);
            $items[] = [
                'alias' => $pub['alias'],
                'label' => $pub['label'],
                'database' => $pub['database'],
                'charset' => $pub['charset'],
                'permission' => $grant['permission'],
                'allow_ddl' => $grant['allow_ddl'],
                'table_prefix' => $grant['table_prefix'],
                'max_rows' => $grant['max_rows'],
            ];
        }

        return [
            'member_id' => $memberId,
            'count' => count($items),
            'databases' => $items,
            'hint' => count($items) === 0
                ? "No active MariaDB grants found for workspace '{$memberId}'. Ask an admin to grant access via papihost_mariadb_grant_set."
                : null,
        ];
    }

    /**
     * Executes a workspace-scoped MariaDB tables/describe/query operation enforcing grant permissions.
     *
     * @param array<string, mixed> $payload
     * @return array<string, mixed>
     */
    public function executeWorkspaceQuery(string $memberId, string $alias, string $mode, array $payload): array
    {
        $grant = $this->resolveActiveGrant('workspace', $memberId, $alias);
        if ($grant === null) {
            throw new \RuntimeException(sprintf("Workspace '%s' does not have an active grant for MariaDB '%s'.", $memberId, $alias));
        }

        $cleanMode = strtolower(trim($mode));
        if ($cleanMode === 'tables') {
            $res = $this->listTables($alias);
            $prefix = (string) ($grant['table_prefix'] ?? '');
            if ($prefix !== '') {
                $res['tables'] = array_values(array_filter(
                    $res['tables'],
                    static fn(array $t): bool => str_starts_with((string) ($t['name'] ?? ''), $prefix)
                ));
                $res['table_prefix'] = $prefix;
            }
            return $res;
        }

        if ($cleanMode === 'describe') {
            $table = trim((string) ($payload['table'] ?? ''));
            $prefix = (string) ($grant['table_prefix'] ?? '');
            if ($prefix !== '' && !str_starts_with($table, $prefix)) {
                throw new \RuntimeException(sprintf("Workspace grant restricts tables to prefix '%s'.", $prefix));
            }
            return $this->describeTable($alias, $table);
        }

        $sql = (string) ($payload['sql'] ?? '');
        $params = is_array($payload['params'] ?? null) ? $payload['params'] : [];
        $requestedMax = (int) ($payload['max_rows'] ?? $grant['max_rows']);
        $maxRows = max(1, min((int) $grant['max_rows'], $requestedMax));
        $forceReadOnly = (bool) ($payload['read_only'] ?? false);

        return $this->executeQuery(
            $alias,
            $sql,
            $params,
            $maxRows,
            $forceReadOnly ? false : ($grant['permission'] === 'read_write'),
            $forceReadOnly ? false : (bool) $grant['allow_ddl']
        );
    }

    /**
     * Executes an atomic multi-statement parameterized batch (up to 250 statements)
     * inside a single MariaDB transaction for a workspace grant (MCP v1.4).
     *
     * @param array<int, mixed> $statements
     * @return array<string, mixed>
     */
    public function executeWorkspaceBatch(
        string $memberId,
        string $alias,
        array $statements,
        bool $dryRun = false,
        bool $readOnly = false
    ): array {
        $grant = $this->resolveActiveGrant('workspace', $memberId, $alias);
        if ($grant === null) {
            throw new McpException(
                McpException::FORBIDDEN,
                sprintf("Workspace '%s' does not have an active grant for MariaDB '%s'.", $memberId, $alias),
                ['member_id' => $memberId, 'alias' => $alias],
                403
            );
        }

        if (count($statements) === 0) {
            throw new McpException(McpException::VALIDATION_ERROR, 'statements array must contain at least 1 statement.');
        }
        if (count($statements) > 250) {
            throw new McpException(McpException::VALIDATION_ERROR, 'Maximum 250 statements per MariaDB batch.');
        }

        $found = $this->findDatabaseRecord($alias);
        if ($found === null) {
            throw new McpException(McpException::DB_NOT_FOUND, sprintf("MariaDB database '%s' is not registered.", $alias));
        }

        $profileAllowsWrite = !empty($found['record']['allow_writes']);
        $effectiveWrite = !$readOnly && $profileAllowsWrite && ($grant['permission'] === 'read_write') && !$this->security->isReadOnly();
        $effectiveDdl = $effectiveWrite && !empty($grant['allow_ddl']);

        $normalized = [];
        foreach ($statements as $idx => $item) {
            if (!is_array($item)) {
                throw new McpException(McpException::VALIDATION_ERROR, "Batch statement #{$idx} must be an object with { sql, params? }.");
            }
            $sql = ltrim((string) ($item['sql'] ?? ''));
            $withoutTrailing = rtrim($sql, " \t\n\r;");
            if ($withoutTrailing === '') {
                throw new McpException(McpException::VALIDATION_ERROR, "Batch statement #{$idx} SQL cannot be empty.");
            }
            if (str_contains($withoutTrailing, ';')) {
                throw new McpException(McpException::VALIDATION_ERROR, "Batch statement #{$idx} must be a single SQL statement.");
            }

            $isRead = (bool) preg_match('/^(SELECT|SHOW|DESCRIBE|DESC|EXPLAIN|WITH)\b/i', $withoutTrailing);
            $isDdl = (bool) preg_match('/^(CREATE|ALTER|DROP|TRUNCATE|RENAME)\b/i', $withoutTrailing);

            if (!$isRead && !$effectiveWrite) {
                throw new McpException(
                    McpException::FORBIDDEN,
                    "Batch statement #{$idx} requires write permission, which is disabled on this profile, grant, or read_only request.",
                    ['statement_index' => $idx],
                    403
                );
            }
            if ($isDdl && !$effectiveDdl) {
                throw new McpException(
                    McpException::FORBIDDEN,
                    "Batch statement #{$idx} is a DDL statement, which is disabled on this grant.",
                    ['statement_index' => $idx],
                    403
                );
            }

            $params = is_array($item['params'] ?? null) ? $item['params'] : [];
            $normalized[] = ['sql' => $withoutTrailing, 'params' => $params, 'is_read' => $isRead];
        }

        if ($dryRun) {
            return [
                'dry_run' => true,
                'member_id' => $memberId,
                'alias' => strtolower(trim($alias)),
                'statement_count' => count($normalized),
                'read_only' => $readOnly,
                'committed' => false,
            ];
        }

        $pdo = $this->openPdoByAlias($alias);
        $maxRows = max(1, min(self::MAX_QUERY_ROWS_LIMIT, (int) ($grant['max_rows'] ?? self::DEFAULT_GRANT_MAX_ROWS)));
        $results = [];

        $pdo->beginTransaction();
        try {
            foreach ($normalized as $idx => $entry) {
                $stmt = $pdo->prepare($entry['sql']);
                $stmt->execute($entry['params']);
                if ($entry['is_read'] || $stmt->columnCount() > 0) {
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
            $pdo->commit();
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw new McpException(
                McpException::INTERNAL_ERROR,
                'MariaDB batch rolled back: ' . $e->getMessage(),
                ['rolled_back' => true],
                400,
                $e
            );
        }

        return [
            'member_id' => $memberId,
            'alias' => strtolower(trim($alias)),
            'statement_count' => count($results),
            'committed' => true,
            'results' => $results,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function listTables(string $alias): array
    {
        $pdo = $this->openPdoByAlias($alias);
        $stmt = $pdo->query('SHOW FULL TABLES');
        $raw = $stmt !== false ? $stmt->fetchAll(PDO::FETCH_NUM) : [];
        $tables = array_map(static fn(array $r): array => [
            'name' => (string) ($r[0] ?? ''),
            'type' => strtolower((string) ($r[1] ?? 'table')),
        ], $raw);

        return [
            'alias' => strtolower(trim($alias)),
            'driver' => 'mysql',
            'tables' => $tables,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function describeTable(string $alias, string $table): array
    {
        if (preg_match(self::TABLE_IDENT_REGEX, $table) !== 1) {
            throw new \InvalidArgumentException('Invalid table identifier.');
        }

        $pdo = $this->openPdoByAlias($alias);
        $stmt = $pdo->query('DESCRIBE `' . $table . '`');
        $columns = $stmt !== false ? $stmt->fetchAll(PDO::FETCH_ASSOC) : [];

        return [
            'alias' => strtolower(trim($alias)),
            'driver' => 'mysql',
            'table' => $table,
            'columns' => $columns,
        ];
    }

    /**
     * Executes a parameterized SQL statement against a named MariaDB alias.
     *
     * @param array<int|string, mixed> $params
     * @return array<string, mixed>
     */
    public function executeQuery(
        string $alias,
        string $sql,
        array $params = [],
        int $maxRows = 100,
        ?bool $grantAllowsWrite = null,
        ?bool $grantAllowsDdl = null
    ): array {
        $found = $this->findDatabaseRecord($alias);
        if ($found === null) {
            throw new \RuntimeException(sprintf("MariaDB database '%s' is not registered.", $alias));
        }

        $trimmed = ltrim($sql);
        if ($trimmed === '') {
            throw new \InvalidArgumentException('SQL query cannot be empty.');
        }

        $withoutTrailing = rtrim($trimmed, " \t\n\r;");
        if (str_contains($withoutTrailing, ';')) {
            throw new \RuntimeException('Multiple SQL statements in a single request are not permitted.');
        }

        $isRead = (bool) preg_match('/^(SELECT|SHOW|DESCRIBE|DESC|EXPLAIN|WITH)\b/i', $withoutTrailing);
        $isDdl = (bool) preg_match('/^(CREATE|ALTER|DROP|TRUNCATE|RENAME)\b/i', $withoutTrailing);

        $profileAllowsWrite = !empty($found['record']['allow_writes']);
        $effectiveWrite = $profileAllowsWrite && ($grantAllowsWrite ?? true) && !$this->security->isReadOnly();
        $effectiveDdl = $effectiveWrite && ($grantAllowsDdl ?? true);

        if (!$isRead && !$effectiveWrite) {
            throw new \RuntimeException('Write queries are disabled for this MariaDB profile or grant.');
        }
        if ($isDdl && !$effectiveDdl) {
            throw new \RuntimeException('Schema DDL queries (CREATE/ALTER/DROP/TRUNCATE) are disabled on this grant.');
        }

        $pdo = $this->openPdoByAlias($alias);
        $stmt = $pdo->prepare($withoutTrailing);
        $stmt->execute($params);

        $boundedMax = max(1, min(self::MAX_QUERY_ROWS_LIMIT, $maxRows));
        if ($isRead || $stmt->columnCount() > 0) {
            $rows = [];
            $count = 0;
            $truncated = false;
            while ($row = $stmt->fetch(PDO::FETCH_ASSOC)) {
                if ($count >= $boundedMax) {
                    $truncated = true;
                    break;
                }
                $rows[] = $row;
                $count++;
            }

            return [
                'alias' => strtolower(trim($alias)),
                'type' => 'resultset',
                'row_count' => count($rows),
                'truncated' => $truncated,
                'rows' => $rows,
            ];
        }

        return [
            'alias' => strtolower(trim($alias)),
            'type' => 'mutation',
            'affected_rows' => $stmt->rowCount(),
            'last_insert_id' => $pdo->lastInsertId(),
        ];
    }

    /**
     * Opens a hardened native PDO MySQL/MariaDB connection for a registered alias.
     */
    public function openPdoByAlias(string $alias): PDO
    {
        if (!extension_loaded('pdo_mysql')) {
            throw new \RuntimeException('PHP extension pdo_mysql is not loaded on this server.');
        }

        $found = $this->findDatabaseRecord($alias);
        if ($found === null) {
            throw new \RuntimeException(sprintf("MariaDB profile '%s' was not found.", $alias));
        }

        $rec = $found['record'];
        $socket = trim((string) ($rec['socket'] ?? ''));
        $charset = (string) ($rec['charset'] ?? 'utf8mb4');
        $dbName = (string) ($rec['db_name'] ?? $rec['database'] ?? '');
        $host = (string) ($rec['host'] ?? 'localhost');
        $port = (int) ($rec['port'] ?? 3306);

        $dsn = $socket !== ''
            ? sprintf('mysql:unix_socket=%s;dbname=%s;charset=%s', $socket, $dbName, $charset)
            : sprintf('mysql:host=%s;port=%d;dbname=%s;charset=%s', $host, $port, $dbName, $charset);

        $password = $found['source'] === 'config'
            ? (string) ($rec['password'] ?? '')
            : $this->decryptSecret((string) ($rec['password_enc'] ?? ''));

        $timeout = max(2, min(15, (int) ($this->config['mariadb']['default_connect_timeout_sec'] ?? 5)));
        $options = [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
            PDO::ATTR_PERSISTENT => false,
            PDO::ATTR_TIMEOUT => $timeout,
        ];

        $tlsMode = (string) ($rec['tls_mode'] ?? 'preferred');
        if ($tlsMode === 'required' && defined('PDO::MYSQL_ATTR_SSL_VERIFY_SERVER_CERT')) {
            $options[PDO::MYSQL_ATTR_SSL_VERIFY_SERVER_CERT] = true;
        }

        return new PDO($dsn, (string) ($rec['username'] ?? ''), $password, $options);
    }

    /**
     * Internal core-subsystem helper (used by root_admin-configured modules such as AgentHubManager).
     * Verifies the registered alias exists and has allow_writes enabled without requiring a member grant.
     *
     * @return array{pdo: PDO, alias: string, database: string, label: string}
     */
    public function openInternalPdoForSystem(string $alias): array
    {
        $clean = strtolower(trim($alias));
        $found = $this->findDatabaseRecord($clean);
        if ($found === null) {
            throw new \RuntimeException(sprintf("MariaDB database '%s' is not registered.", $alias));
        }
        if (empty($found['record']['allow_writes'])) {
            throw new \RuntimeException(sprintf(
                "MariaDB database '%s' has allow_writes disabled. Enable allow_writes on this alias before binding Agent Hub storage.",
                $clean
            ));
        }

        return [
            'pdo' => $this->openPdoByAlias($clean),
            'alias' => $clean,
            'database' => (string) ($found['record']['db_name'] ?? $found['record']['database'] ?? ''),
            'label' => (string) ($found['record']['label'] ?? $clean),
        ];
    }

    /**
     * @return array{source: string, record: array<string, mixed>}|null
     */
    private function findDatabaseRecord(string $alias): ?array
    {
        $clean = strtolower(trim($alias));
        if (preg_match(self::ALIAS_REGEX, $clean) !== 1) {
            return null;
        }

        $pdo = $this->registry();
        $stmt = $pdo->prepare('SELECT * FROM mariadb_databases WHERE alias = ? LIMIT 1');
        $stmt->execute([$clean]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if (is_array($row)) {
            return ['source' => 'php_host', 'record' => $row];
        }

        $cfgDbs = $this->loadConfigDatabases();
        if (isset($cfgDbs[$clean])) {
            return ['source' => 'config', 'record' => $cfgDbs[$clean]];
        }

        return null;
    }

    /**
     * @return array<string, array<string, mixed>>
     */
    private function loadConfigDatabases(): array
    {
        $cfg = is_array($this->config['mariadb']['databases'] ?? null)
            ? $this->config['mariadb']['databases']
            : [];
        $out = [];
        foreach ($cfg as $alias => $item) {
            if (!is_string($alias) || !is_array($item)) {
                continue;
            }
            $clean = strtolower(trim($alias));
            if (preg_match(self::ALIAS_REGEX, $clean) !== 1) {
                continue;
            }
            $rawPass = (string) ($item['password'] ?? '');
            $out[$clean] = [
                'alias' => $clean,
                'label' => (string) ($item['label'] ?? $clean),
                'provider' => (string) ($item['provider'] ?? 'config.php'),
                'host' => (string) ($item['host'] ?? 'localhost'),
                'port' => (int) ($item['port'] ?? 3306),
                'socket' => (string) ($item['socket'] ?? ''),
                'db_name' => (string) ($item['database'] ?? ''),
                'username' => (string) ($item['username'] ?? ''),
                'password' => $rawPass,
                'password_preview' => $this->maskSecret($rawPass),
                'charset' => (string) ($item['charset'] ?? 'utf8mb4'),
                'tls_mode' => (string) ($item['tls_mode'] ?? 'preferred'),
                'allow_writes' => !empty($item['allow_writes']),
                'max_connections' => (int) ($item['max_connections'] ?? 15),
                'notes' => (string) ($item['notes'] ?? ''),
                'created_at' => '',
                'updated_at' => '',
            ];
        }
        return $out;
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    private function loadConfigGrants(): array
    {
        $cfg = is_array($this->config['mariadb']['grants'] ?? null)
            ? $this->config['mariadb']['grants']
            : [];
        $out = [];
        $idx = 0;
        foreach ($cfg as $item) {
            if (!is_array($item)) {
                continue;
            }
            $idx++;
            $alias = strtolower(trim((string) ($item['database_alias'] ?? '')));
            $targetType = strtolower(trim((string) ($item['target_type'] ?? 'site')));
            $targetId = strtolower(trim((string) ($item['target_id'] ?? '')));
            if ($alias === '' || $targetId === '') {
                continue;
            }
            $out[] = [
                'id' => 'cfg_grant_' . $idx,
                'database_alias' => $alias,
                'target_type' => $targetType === 'workspace' ? 'workspace' : 'site',
                'target_id' => $targetId,
                'permission' => (($item['permission'] ?? 'read_only') === 'read_write') ? 'read_write' : 'read_only',
                'allow_ddl' => !empty($item['allow_ddl']),
                'table_prefix' => (string) ($item['table_prefix'] ?? ''),
                'max_rows' => max(1, min(self::MAX_QUERY_ROWS_LIMIT, (int) ($item['max_rows'] ?? self::DEFAULT_GRANT_MAX_ROWS))),
                'enabled' => !array_key_exists('enabled', $item) || !empty($item['enabled']),
                'notes' => (string) ($item['notes'] ?? ''),
                'source' => 'config',
                'created_at' => '',
                'updated_at' => '',
            ];
        }
        return $out;
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    private function loadStoredDatabases(): array
    {
        $pdo = $this->registry();
        $stmt = $pdo->query('SELECT * FROM mariadb_databases ORDER BY alias ASC');
        return $stmt !== false ? $stmt->fetchAll(PDO::FETCH_ASSOC) : [];
    }

    /**
     * @param array<string, mixed> $row
     * @return array<string, mixed>
     */
    private function toPublicRecord(array $row, string $source): array
    {
        return [
            'alias' => (string) ($row['alias'] ?? ''),
            'label' => (string) ($row['label'] ?? ''),
            'provider' => (string) ($row['provider'] ?? 'Shared Hosting'),
            'host' => (string) ($row['host'] ?? 'localhost'),
            'port' => (int) ($row['port'] ?? 3306),
            'socket' => (string) ($row['socket'] ?? ''),
            'database' => (string) ($row['db_name'] ?? $row['database'] ?? ''),
            'username' => (string) ($row['username'] ?? ''),
            'password_preview' => (string) ($row['password_preview'] ?? '••••••••'),
            'has_password' => !empty($row['password_enc']) || !empty($row['password']),
            'charset' => (string) ($row['charset'] ?? 'utf8mb4'),
            'tls_mode' => (string) ($row['tls_mode'] ?? 'preferred'),
            'allow_writes' => !empty($row['allow_writes']),
            'max_connections' => (int) ($row['max_connections'] ?? 15),
            'notes' => (string) ($row['notes'] ?? ''),
            'source' => $source,
            'created_at' => (string) ($row['created_at'] ?? ''),
            'updated_at' => (string) ($row['updated_at'] ?? ''),
        ];
    }

    private function registry(): PDO
    {
        if ($this->registryPdo instanceof PDO) {
            return $this->registryPdo;
        }

        $configuredPath = trim((string) ($this->config['mariadb']['sqlite_path'] ?? ''));
        if ($configuredPath !== '') {
            $sqlitePath = $configuredPath;
        } else {
            $dataDir = rtrim((string) ($this->config['data_dir'] ?? (dirname(__DIR__) . '/storage/data')), '/\\');
            $sqlitePath = $dataDir . DIRECTORY_SEPARATOR . 'mariadb.sqlite';
        }

        $journal = (string) ($this->config['cache']['sqlite_journal_mode'] ?? 'DELETE');
        $pdo = SqliteConnectionFactory::open(
            $sqlitePath,
            $journal,
            5000,
            'NORMAL',
            0640,
            'PHP extension pdo_sqlite is required for the MariaDB registry.'
        );

        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS mariadb_databases (
                alias TEXT PRIMARY KEY,
                label TEXT NOT NULL,
                provider TEXT NOT NULL DEFAULT "Shared Hosting",
                host TEXT NOT NULL DEFAULT "localhost",
                port INTEGER NOT NULL DEFAULT 3306,
                socket TEXT NOT NULL DEFAULT "",
                db_name TEXT NOT NULL,
                username TEXT NOT NULL,
                password_enc TEXT NOT NULL,
                password_preview TEXT NOT NULL DEFAULT "••••••••",
                charset TEXT NOT NULL DEFAULT "utf8mb4",
                tls_mode TEXT NOT NULL DEFAULT "preferred",
                allow_writes INTEGER NOT NULL DEFAULT 0,
                max_connections INTEGER NOT NULL DEFAULT 15,
                notes TEXT NOT NULL DEFAULT "",
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )'
        );

        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS mariadb_grants (
                id TEXT PRIMARY KEY,
                database_alias TEXT NOT NULL,
                target_type TEXT NOT NULL,
                target_id TEXT NOT NULL,
                permission TEXT NOT NULL DEFAULT "read_only",
                allow_ddl INTEGER NOT NULL DEFAULT 0,
                table_prefix TEXT NOT NULL DEFAULT "",
                max_rows INTEGER NOT NULL DEFAULT 1000,
                enabled INTEGER NOT NULL DEFAULT 1,
                notes TEXT NOT NULL DEFAULT "",
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                UNIQUE(database_alias, target_type, target_id)
            )'
        );

        $this->registryPdo = $pdo;
        return $pdo;
    }

    private function encryptionKey(): string
    {
        $seed = (string) ($this->config['hmac_secret'] ?? '') . ':' . (string) ($this->config['api_key'] ?? '');
        if ($seed === ':') {
            throw new \RuntimeException('Agent hmac_secret and api_key must be configured to encrypt MariaDB credentials.');
        }
        return hash('sha256', 'papihost-mariadb:' . $seed, true);
    }

    private function encryptSecret(string $plaintext): string
    {
        if (!extension_loaded('openssl')) {
            throw new \RuntimeException('PHP extension openssl is required to encrypt MariaDB credentials.');
        }
        $iv = random_bytes(12);
        $tag = '';
        $ciphertext = openssl_encrypt($plaintext, 'aes-256-gcm', $this->encryptionKey(), OPENSSL_RAW_DATA, $iv, $tag);
        if (!is_string($ciphertext)) {
            throw new \RuntimeException('Failed to encrypt MariaDB credential.');
        }
        return rtrim(strtr(base64_encode($iv), '+/', '-_'), '=') . '.'
            . rtrim(strtr(base64_encode($tag), '+/', '-_'), '=') . '.'
            . rtrim(strtr(base64_encode($ciphertext), '+/', '-_'), '=');
    }

    private function decryptSecret(string $payload): string
    {
        if (!extension_loaded('openssl')) {
            throw new \RuntimeException('PHP extension openssl is required to decrypt MariaDB credentials.');
        }
        $parts = explode('.', $payload);
        if (count($parts) !== 3) {
            throw new \RuntimeException('Malformed encrypted MariaDB credential payload.');
        }
        $decode = static function (string $val): string {
            $norm = strtr($val, '-_', '+/');
            $pad = strlen($norm) % 4;
            if ($pad > 0) {
                $norm .= str_repeat('=', 4 - $pad);
            }
            $out = base64_decode($norm, true);
            if ($out === false) {
                throw new \RuntimeException('Corrupted base64 in encrypted MariaDB credential.');
            }
            return $out;
        };
        $iv = $decode($parts[0]);
        $tag = $decode($parts[1]);
        $cipher = $decode($parts[2]);

        $plain = openssl_decrypt($cipher, 'aes-256-gcm', $this->encryptionKey(), OPENSSL_RAW_DATA, $iv, $tag);
        if (!is_string($plain)) {
            throw new \RuntimeException('Unable to decrypt MariaDB password. Check config hmac_secret.');
        }
        return $plain;
    }

    private function maskSecret(string $secret): string
    {
        if (strlen($secret) < 8) {
            return '••••••••';
        }
        return substr($secret, 0, 3) . '••••' . substr($secret, -3);
    }

    private function assertWritable(): void
    {
        if ($this->security->isReadOnly()) {
            throw new \RuntimeException('Host is running in read_only mode.');
        }
    }
}
