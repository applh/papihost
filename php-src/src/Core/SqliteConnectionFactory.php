<?php
declare(strict_types=1);

namespace PapiHost\Core;

/**
 * Centralized PDO SQLite connection and additive schema migration helper.
 *
 * Enforces IONOS/NFS-safe pragmas (busy_timeout, configurable DELETE/WAL journal mode,
 * synchronous = NORMAL), exception error mode, associative fetches, and native prepared
 * statements across all SQLite-backed PapiHost subsystems.
 */
final class SqliteConnectionFactory
{
    private const ALLOWED_JOURNAL_MODES = ['DELETE', 'WAL', 'TRUNCATE', 'PERSIST'];
    private const ALLOWED_SYNCHRONOUS_MODES = ['OFF', 'NORMAL', 'FULL', 'EXTRA'];
    private const IDENTIFIER_REGEX = '/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/';

    private function __construct()
    {
    }

    /**
     * Opens a hardened SQLite PDO connection and ensures its parent directory exists.
     */
    public static function open(
        string $sqlitePath,
        string $journalMode = 'DELETE',
        int $busyTimeoutMs = 5000,
        string $synchronous = 'NORMAL',
        ?int $fileMode = null,
        string $missingExtensionMessage = 'PHP extension pdo_sqlite is required.'
    ): \PDO {
        if (!extension_loaded('pdo_sqlite')) {
            throw new \RuntimeException($missingExtensionMessage);
        }

        $trimmedPath = trim($sqlitePath);
        if ($trimmedPath === '' || preg_match('/[\x00-\x1F\x7F]/', $trimmedPath) === 1) {
            throw new \InvalidArgumentException('Invalid SQLite database path.');
        }

        if ($trimmedPath !== ':memory:') {
            $dir = dirname($trimmedPath);
            if (!is_dir($dir)) {
                if (is_link($dir)) {
                    throw new \RuntimeException('SQLite database parent directory must not be a symbolic link.');
                }
                if (!@mkdir($dir, 0750, true) && !is_dir($dir)) {
                    throw new \RuntimeException(sprintf("Failed to create SQLite database directory '%s'.", $dir));
                }
            }
            if (is_link($trimmedPath)) {
                throw new \RuntimeException('SQLite database file must not be a symbolic link.');
            }
        }

        $cleanJournal = strtoupper(trim($journalMode));
        if (!in_array($cleanJournal, self::ALLOWED_JOURNAL_MODES, true)) {
            $cleanJournal = 'DELETE';
        }

        $cleanSync = strtoupper(trim($synchronous));
        if (!in_array($cleanSync, self::ALLOWED_SYNCHRONOUS_MODES, true)) {
            $cleanSync = 'NORMAL';
        }

        $boundedTimeout = max(500, min(60000, $busyTimeoutMs));

        $pdo = new \PDO('sqlite:' . $trimmedPath, null, null, [
            \PDO::ATTR_ERRMODE => \PDO::ERRMODE_EXCEPTION,
            \PDO::ATTR_DEFAULT_FETCH_MODE => \PDO::FETCH_ASSOC,
            \PDO::ATTR_EMULATE_PREPARES => false,
        ]);

        $pdo->exec('PRAGMA busy_timeout = ' . $boundedTimeout);
        if ($trimmedPath !== ':memory:') {
            $pdo->exec('PRAGMA journal_mode = ' . $cleanJournal);
        }
        $pdo->exec('PRAGMA synchronous = ' . $cleanSync);

        if ($fileMode !== null && $trimmedPath !== ':memory:' && is_file($trimmedPath)) {
            @chmod($trimmedPath, $fileMode);
        }

        return $pdo;
    }

    /**
     * Idempotently applies additive `ALTER TABLE ADD COLUMN` migrations for an existing table.
     *
     * @param array<string, string> $additiveColumns Map of column_name => SQL column definition.
     */
    public static function ensureColumns(\PDO $pdo, string $table, array $additiveColumns): void
    {
        if (preg_match(self::IDENTIFIER_REGEX, $table) !== 1) {
            throw new \InvalidArgumentException(sprintf("Invalid SQLite table name '%s'.", $table));
        }

        $stmt = $pdo->query('PRAGMA table_info(' . $table . ')');
        if ($stmt === false) {
            return;
        }

        $rows = $stmt->fetchAll(\PDO::FETCH_ASSOC);
        $existing = [];
        if (is_array($rows)) {
            foreach ($rows as $row) {
                if (is_array($row) && isset($row['name']) && is_string($row['name'])) {
                    $existing[strtolower($row['name'])] = true;
                }
            }
        }

        foreach ($additiveColumns as $column => $definition) {
            $colName = trim($column);
            if (preg_match(self::IDENTIFIER_REGEX, $colName) !== 1) {
                throw new \InvalidArgumentException(sprintf("Invalid SQLite column name '%s'.", $colName));
            }
            if (!isset($existing[strtolower($colName)])) {
                $pdo->exec(sprintf('ALTER TABLE %s ADD COLUMN %s %s', $table, $colName, $definition));
            }
        }
    }
}
