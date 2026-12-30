<?php
declare(strict_types=1);

namespace PapiHost;

use PapiHost\Core\SqlGuard;
use PDO;

final class DatabaseManager
{
    /** @var array<string, mixed> */
    private array $config;
    private ?PDO $pdo = null;

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(array $config)
    {
        $this->config = $config;
    }

    private function connect(): PDO
    {
        if ($this->pdo instanceof PDO) {
            return $this->pdo;
        }

        $db = $this->config['db'] ?? [];
        $dsn = (string) ($db['dsn'] ?? '');
        if ($dsn === '') {
            throw new \RuntimeException('Database DSN is not configured in config/config.php.');
        }

        $this->pdo = new PDO(
            $dsn,
            (string) ($db['username'] ?? ''),
            (string) ($db['password'] ?? ''),
            [
                PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
                PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                PDO::ATTR_EMULATE_PREPARES => false,
            ]
        );

        if ((string) $this->pdo->getAttribute(PDO::ATTR_DRIVER_NAME) === 'sqlite') {
            $this->pdo->exec('PRAGMA busy_timeout = 5000');
            $this->pdo->exec('PRAGMA journal_mode = DELETE');
            $this->pdo->exec('PRAGMA foreign_keys = ON');
        }

        return $this->pdo;
    }

    /**
     * @return array<string, mixed>
     */
    public function listTables(): array
    {
        $pdo = $this->connect();
        $driver = (string) $pdo->getAttribute(PDO::ATTR_DRIVER_NAME);

        if ($driver === 'sqlite') {
            $stmt = $pdo->query("SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name");
            $rows = $stmt !== false ? $stmt->fetchAll() : [];
        } elseif ($driver === 'mysql') {
            $stmt = $pdo->query('SHOW FULL TABLES');
            $raw = $stmt !== false ? $stmt->fetchAll(PDO::FETCH_NUM) : [];
            $rows = array_map(static fn(array $r): array => [
                'name' => (string) ($r[0] ?? ''),
                'type' => strtolower((string) ($r[1] ?? 'table')),
            ], $raw);
        } else {
            throw new \RuntimeException('Unsupported PDO driver: ' . $driver);
        }

        return [
            'driver' => $driver,
            'tables' => $rows,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function describeTable(string $table): array
    {
        if (!preg_match('/^[a-zA-Z0-9_]{1,64}$/', $table)) {
            throw new \RuntimeException('Invalid table identifier.');
        }

        $pdo = $this->connect();
        $driver = (string) $pdo->getAttribute(PDO::ATTR_DRIVER_NAME);

        if ($driver === 'sqlite') {
            $stmt = $pdo->query('PRAGMA table_info("' . $table . '")');
            $columns = $stmt !== false ? $stmt->fetchAll() : [];
        } elseif ($driver === 'mysql') {
            $stmt = $pdo->query('DESCRIBE `' . $table . '`');
            $columns = $stmt !== false ? $stmt->fetchAll() : [];
        } else {
            throw new \RuntimeException('Unsupported PDO driver: ' . $driver);
        }

        return [
            'driver' => $driver,
            'table' => $table,
            'columns' => $columns,
        ];
    }

    /**
     * Executes a parameterized PDO query. Enforces read-only queries unless allow_db_writes is true.
     *
     * @param array<int|string, mixed> $params
     * @return array<string, mixed>
     */
    public function executeQuery(string $sql, array $params = [], int $maxRows = 100): array
    {
        $pdo = $this->connect();
        $driver = (string) $pdo->getAttribute(PDO::ATTR_DRIVER_NAME);
        $dialect = $driver === 'sqlite' ? 'sqlite' : 'mysql';

        $analysis = SqlGuard::inspect($sql, $dialect);
        if ($analysis['blocked_reason'] !== null) {
            throw new \RuntimeException($analysis['blocked_reason']);
        }

        $allowWrites = (bool) ($this->config['allow_db_writes'] ?? false);
        $isReadQuery = $analysis['is_read_only'];

        if (!$isReadQuery && !$allowWrites) {
            throw new \RuntimeException('Database write operations are disabled in config/config.php (allow_db_writes = false).');
        }

        if ($driver === 'sqlite') {
            $pdo->exec($allowWrites ? 'PRAGMA query_only = OFF' : 'PRAGMA query_only = ON');
        }

        $stmt = $pdo->prepare($analysis['sql']);
        $stmt->execute($params);

        $maxRows = max(1, min(500, $maxRows));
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
                'type' => 'resultset',
                'row_count' => count($rows),
                'truncated' => $truncated,
                'rows' => $rows,
            ];
        }

        return [
            'type' => 'mutation',
            'affected_rows' => $stmt->rowCount(),
            'last_insert_id' => $pdo->lastInsertId(),
        ];
    }
}
