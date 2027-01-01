<?php
declare(strict_types=1);

namespace PapiHost\Actions;

use PapiHost\Core\ServiceContainer;

/**
 * Domain action and MCP tool module for MariaDB multi-database registry and
 * site/workspace access governance (db.mariadb.* / papihost_mariadb_*).
 */
final class MariaDbActionGroup implements ActionGroupInterface
{
    public function domain(): string
    {
        return 'mariadb';
    }

    public function restActionPrefixes(): array
    {
        return ['db.mariadb.'];
    }

    public function mcpToolPrefixes(): array
    {
        return ['papihost_mariadb_'];
    }

    public function writeActions(): array
    {
        return [
            'db.mariadb.upsert',
            'db.mariadb.delete',
            'db.mariadb.grants.set',
            'db.mariadb.grants.revoke',
        ];
    }

    public function rootAdminOnlyTools(): array
    {
        return [
            'papihost_mariadb_capabilities',
            'papihost_mariadb_list',
            'papihost_mariadb_upsert',
            'papihost_mariadb_delete',
            'papihost_mariadb_test',
            'papihost_mariadb_grants_list',
            'papihost_mariadb_grants_set',
            'papihost_mariadb_grants_revoke',
            'papihost_mariadb_tables',
            'papihost_mariadb_describe',
            'papihost_mariadb_query',
        ];
    }

    public function memberAllowedTools(): array
    {
        return [];
    }

    public function dispatchRest(string $action, array $body, ServiceContainer $services): ?array
    {
        return match ($action) {
            'db.mariadb.capabilities' => $services->mariadb()->getCapabilities(),

            'db.mariadb.list' => $services->mariadb()->listDatabases(),

            'db.mariadb.upsert' => $services->mariadb()->upsertDatabase($body),

            'db.mariadb.delete' => $services->mariadb()->deleteDatabase(
                (string) ($body['alias'] ?? '')
            ),

            'db.mariadb.test' => $services->mariadb()->testConnection(
                (string) ($body['alias'] ?? $_GET['alias'] ?? '')
            ),

            'db.mariadb.grants.list' => $services->mariadb()->listGrants(
                isset($body['database_alias']) ? (string) $body['database_alias'] : (isset($_GET['database_alias']) ? (string) $_GET['database_alias'] : null),
                isset($body['target_type']) ? (string) $body['target_type'] : (isset($_GET['target_type']) ? (string) $_GET['target_type'] : null),
                isset($body['target_id']) ? (string) $body['target_id'] : (isset($_GET['target_id']) ? (string) $_GET['target_id'] : null)
            ),

            'db.mariadb.grants.set' => $services->mariadb()->setGrant($body),

            'db.mariadb.grants.revoke' => $services->mariadb()->revokeGrant($body),

            'db.mariadb.tables' => $services->mariadb()->listTables(
                (string) ($body['alias'] ?? $_GET['alias'] ?? '')
            ),

            'db.mariadb.describe' => $services->mariadb()->describeTable(
                (string) ($body['alias'] ?? $_GET['alias'] ?? ''),
                (string) ($body['table'] ?? $_GET['table'] ?? '')
            ),

            'db.mariadb.query' => $services->mariadb()->executeQuery(
                (string) ($body['alias'] ?? ''),
                (string) ($body['sql'] ?? ''),
                is_array($body['params'] ?? null) ? $body['params'] : [],
                (int) ($body['max_rows'] ?? 100)
            ),

            default => null,
        };
    }

    public function mapMcpTool(string $toolName, array $args, string $actor): ?array
    {
        return match ($toolName) {
            'papihost_mariadb_capabilities' => ['action' => 'db.mariadb.capabilities', 'payload' => []],
            'papihost_mariadb_list' => ['action' => 'db.mariadb.list', 'payload' => []],
            'papihost_mariadb_upsert' => ['action' => 'db.mariadb.upsert', 'payload' => $args],
            'papihost_mariadb_delete' => [
                'action' => 'db.mariadb.delete',
                'payload' => ['alias' => (string) ($args['alias'] ?? '')],
            ],
            'papihost_mariadb_test' => [
                'action' => 'db.mariadb.test',
                'payload' => ['alias' => (string) ($args['alias'] ?? '')],
            ],
            'papihost_mariadb_grants_list' => ['action' => 'db.mariadb.grants.list', 'payload' => $args],
            'papihost_mariadb_grants_set' => ['action' => 'db.mariadb.grants.set', 'payload' => $args],
            'papihost_mariadb_grants_revoke' => ['action' => 'db.mariadb.grants.revoke', 'payload' => $args],
            'papihost_mariadb_tables' => [
                'action' => 'db.mariadb.tables',
                'payload' => ['alias' => (string) ($args['alias'] ?? '')],
            ],
            'papihost_mariadb_describe' => [
                'action' => 'db.mariadb.describe',
                'payload' => [
                    'alias' => (string) ($args['alias'] ?? ''),
                    'table' => (string) ($args['table'] ?? ''),
                ],
            ],
            'papihost_mariadb_query' => [
                'action' => 'db.mariadb.query',
                'payload' => [
                    'alias' => (string) ($args['alias'] ?? ''),
                    'sql' => (string) ($args['sql'] ?? ''),
                    'params' => is_array($args['params'] ?? null) ? $args['params'] : [],
                    'max_rows' => (int) ($args['max_rows'] ?? 100),
                ],
            ],
            default => null,
        };
    }

    public function mcpToolSpecs(): array
    {
        return [
            ToolSpec::def('papihost_mariadb_capabilities', '[root_admin only] Inspect pdo_mysql, OpenSSL encryption readiness, and MariaDB registry paths on this PHP host.'),
            ToolSpec::def('papihost_mariadb_list', '[root_admin only] List registered shared-hosting MariaDB database profiles (passwords masked).'),
            ToolSpec::def('papihost_mariadb_upsert', '[root_admin only] Register or update an encrypted MariaDB database credential profile.', [
                'alias' => ['type' => 'string'],
                'label' => ['type' => 'string'],
                'host' => ['type' => 'string'],
                'port' => ['type' => 'integer'],
                'database' => ['type' => 'string'],
                'username' => ['type' => 'string'],
                'password' => ['type' => 'string'],
                'charset' => ['type' => 'string', 'enum' => ['utf8mb4', 'utf8mb3', 'latin1']],
                'tls_mode' => ['type' => 'string', 'enum' => ['disabled', 'preferred', 'required']],
                'allow_writes' => ['type' => 'boolean'],
            ], ['alias', 'database', 'username']),
            ToolSpec::def('papihost_mariadb_delete', '[root_admin only] Delete a stored MariaDB database profile and its grants.', [
                'alias' => ['type' => 'string'],
            ], ['alias']),
            ToolSpec::def('papihost_mariadb_test', '[root_admin only] Test live PDO connectivity and report server version for a MariaDB alias.', [
                'alias' => ['type' => 'string'],
            ], ['alias']),
            ToolSpec::def('papihost_mariadb_grants_list', '[root_admin only] List MariaDB access grants assigned to sites or member workspaces.', [
                'database_alias' => ['type' => 'string'],
                'target_type' => ['type' => 'string', 'enum' => ['site', 'workspace']],
                'target_id' => ['type' => 'string'],
            ]),
            ToolSpec::def('papihost_mariadb_grants_set', '[root_admin only] Grant or update a site or member workspace access to a MariaDB alias.', [
                'database_alias' => ['type' => 'string'],
                'target_type' => ['type' => 'string', 'enum' => ['site', 'workspace']],
                'target_id' => ['type' => 'string'],
                'permission' => ['type' => 'string', 'enum' => ['read_only', 'read_write']],
                'allow_ddl' => ['type' => 'boolean'],
                'table_prefix' => ['type' => 'string'],
                'max_rows' => ['type' => 'integer'],
                'enabled' => ['type' => 'boolean'],
            ], ['database_alias', 'target_type', 'target_id']),
            ToolSpec::def('papihost_mariadb_grants_revoke', '[root_admin only] Revoke a site or workspace MariaDB access grant.', [
                'grant_id' => ['type' => 'string'],
                'database_alias' => ['type' => 'string'],
                'target_type' => ['type' => 'string', 'enum' => ['site', 'workspace']],
                'target_id' => ['type' => 'string'],
            ]),
            ToolSpec::def('papihost_mariadb_tables', '[root_admin only] List tables inside a registered MariaDB database alias.', [
                'alias' => ['type' => 'string'],
            ], ['alias']),
            ToolSpec::def('papihost_mariadb_describe', '[root_admin only] Describe columns of a table inside a registered MariaDB alias.', [
                'alias' => ['type' => 'string'],
                'table' => ['type' => 'string'],
            ], ['alias', 'table']),
            ToolSpec::def('papihost_mariadb_query', '[root_admin only] Run a parameterized SQL query against a registered MariaDB alias.', [
                'alias' => ['type' => 'string'],
                'sql' => ['type' => 'string'],
                'params' => ['type' => 'array'],
                'max_rows' => ['type' => 'integer'],
            ], ['alias', 'sql']),
        ];
    }
}
