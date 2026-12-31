<?php
declare(strict_types=1);

namespace PapiHost\Core;

/**
 * Shared SQL lexical safety classifier for SQLite and MariaDB/MySQL endpoints.
 *
 * Prevents naive regex bypasses on read-only / no-DDL SQL paths:
 *  - Iteratively strips leading whitespace and non-conditional SQL comments
 *    (`-- ...`, `# ...`, `/* ... *\/`) before inspecting the statement verb.
 *  - Treats MySQL executable conditional comments (`/*!...*\/`) as non-read-only
 *    and inspects them for DDL verbs.
 *  - Rejects stacked `;` queries, writable `WITH` CTEs, `SELECT ... INTO OUTFILE/DUMPFILE`,
 *    locking reads (`FOR UPDATE` / `LOCK IN SHARE MODE`), and `EXPLAIN ANALYZE`.
 *  - Enforces a strict read-only inspection allowlist for SQLite `PRAGMA` statements
 *    and blocks multi-file escape directives (`ATTACH`, `DETACH`, `LOAD_EXTENSION`, `VACUUM INTO`).
 */
final class SqlGuard
{
    /** @var string[] */
    private const ALLOWED_SQLITE_READ_PRAGMAS = [
        'table_info',
        'table_xinfo',
        'table_list',
        'index_list',
        'index_info',
        'foreign_key_list',
        'integrity_check',
        'quick_check',
        'page_count',
        'page_size',
        'freelist_count',
        'user_version',
        'schema_version',
    ];

    private function __construct()
    {
    }

    /**
     * Strips leading whitespace and non-executable SQL comments (`--`, `#`, `/* ... *\/`).
     * Preserves MySQL executable conditional comments (`/*! ... *\/`) so callers never
     * misclassify conditional write/DDL payloads as harmless comments.
     */
    public static function stripLeadingComments(string $sql): string
    {
        $s = $sql;
        while (true) {
            $s = ltrim($s);
            if ($s === '') {
                return '';
            }
            // Standard block comment /* ... */ (NOT MySQL conditional /*! ... */)
            if (str_starts_with($s, '/*') && !str_starts_with($s, '/*!')) {
                $end = strpos($s, '*/', 2);
                if ($end === false) {
                    return $s;
                }
                $s = substr($s, $end + 2);
                continue;
            }
            // Line comments: -- ... or # ...
            if (str_starts_with($s, '--') || str_starts_with($s, '#')) {
                $nl = strpos($s, "\n");
                if ($nl === false) {
                    return '';
                }
                $s = substr($s, $nl + 1);
                continue;
            }
            break;
        }
        return $s;
    }

    /**
     * Classifies a single SQL statement for read-only, DDL, and SQLite PRAGMA/escape safety.
     *
     * @return array{
     *     sql: string,
     *     stripped: string,
     *     is_read_only: bool,
     *     is_ddl: bool,
     *     is_pragma: bool,
     *     pragma_allowed: bool,
     *     blocked_reason: ?string
     * }
     */
    public static function inspect(string $rawSql, string $dialect = 'sqlite'): array
    {
        $trimmed = ltrim($rawSql);
        $withoutTrailing = rtrim($trimmed, " \t\n\r;");
        if ($withoutTrailing === '') {
            return [
                'sql' => '',
                'stripped' => '',
                'is_read_only' => false,
                'is_ddl' => false,
                'is_pragma' => false,
                'pragma_allowed' => false,
                'blocked_reason' => 'SQL query cannot be empty.',
            ];
        }

        if (str_contains($withoutTrailing, ';')) {
            return [
                'sql' => $withoutTrailing,
                'stripped' => self::stripLeadingComments($withoutTrailing),
                'is_read_only' => false,
                'is_ddl' => false,
                'is_pragma' => false,
                'pragma_allowed' => false,
                'blocked_reason' => 'Multiple SQL statements in a single request are not permitted.',
            ];
        }

        $stripped = self::stripLeadingComments($withoutTrailing);
        if ($stripped === '') {
            return [
                'sql' => $withoutTrailing,
                'stripped' => '',
                'is_read_only' => false,
                'is_ddl' => false,
                'is_pragma' => false,
                'pragma_allowed' => false,
                'blocked_reason' => 'SQL query cannot be empty.',
            ];
        }

        $cleanDialect = strtolower(trim($dialect));
        if ($cleanDialect === 'sqlite') {
            if (preg_match('/\b(ATTACH|DETACH|LOAD_EXTENSION|VACUUM\s+INTO)\b/i', $stripped) === 1) {
                return [
                    'sql' => $withoutTrailing,
                    'stripped' => $stripped,
                    'is_read_only' => false,
                    'is_ddl' => false,
                    'is_pragma' => false,
                    'pragma_allowed' => false,
                    'blocked_reason' => 'ATTACH, DETACH, LOAD_EXTENSION, and VACUUM INTO are blocked.',
                ];
            }
        }

        // Detect MySQL executable conditional comments anywhere in the query
        $hasMysqlConditionalComment = str_contains($stripped, '/*!');

        // Detect DDL at statement start, inside writable WITH CTEs, or inside conditional comments
        $isDdl = preg_match('/^(CREATE|ALTER|DROP|TRUNCATE|RENAME)\b/i', $stripped) === 1;
        if (
            !$isDdl
            && ($hasMysqlConditionalComment || preg_match('/^WITH\b/i', $stripped) === 1)
            && preg_match('/\b(CREATE|ALTER|DROP|TRUNCATE|RENAME)\b/i', $stripped) === 1
        ) {
            $isDdl = true;
        }

        // SQLite PRAGMA inspection
        if (preg_match('/^PRAGMA\b/i', $stripped) === 1) {
            if ($cleanDialect !== 'sqlite') {
                return [
                    'sql' => $withoutTrailing,
                    'stripped' => $stripped,
                    'is_read_only' => false,
                    'is_ddl' => false,
                    'is_pragma' => true,
                    'pragma_allowed' => false,
                    'blocked_reason' => null,
                ];
            }

            $allowPattern = '/^PRAGMA\s+(?:' . implode('|', self::ALLOWED_SQLITE_READ_PRAGMAS) . ')\b/i';
            $hasAssignment = preg_match('/^PRAGMA\s+[a-z0-9_.]+\s*=/i', $stripped) === 1;
            $pragmaAllowed = !$hasAssignment && preg_match($allowPattern, $stripped) === 1;

            return [
                'sql' => $withoutTrailing,
                'stripped' => $stripped,
                'is_read_only' => $pragmaAllowed,
                'is_ddl' => false,
                'is_pragma' => true,
                'pragma_allowed' => $pragmaAllowed,
                'blocked_reason' => null,
            ];
        }

        $isReadOnly = false;
        if (!$hasMysqlConditionalComment) {
            if (preg_match('/^SELECT\b/i', $stripped) === 1) {
                $hasWriteClause = preg_match('/\b(INTO\s+(?:OUTFILE|DUMPFILE)|FOR\s+UPDATE|LOCK\s+IN\s+SHARE\s+MODE)\b/i', $stripped) === 1;
                $isReadOnly = !$hasWriteClause;
            } elseif (preg_match('/^WITH\b/i', $stripped) === 1) {
                $hasMutation = preg_match('/\b(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP|TRUNCATE|RENAME|MERGE|INTO\s+(?:OUTFILE|DUMPFILE)|FOR\s+UPDATE|LOCK\s+IN\s+SHARE\s+MODE)\b/i', $stripped) === 1;
                $isReadOnly = !$hasMutation;
            } elseif (preg_match('/^(SHOW|DESCRIBE|DESC)\b/i', $stripped) === 1) {
                $isReadOnly = true;
            } elseif (preg_match('/^EXPLAIN\b/i', $stripped) === 1) {
                // EXPLAIN ANALYZE executes the statement in MariaDB/MySQL
                $isAnalyze = preg_match('/^EXPLAIN\s+(?:FORMAT\s*=\s*\S+\s+)?ANALYZE\b/i', $stripped) === 1;
                $isReadOnly = !$isAnalyze;
            }
        }

        return [
            'sql' => $withoutTrailing,
            'stripped' => $stripped,
            'is_read_only' => $isReadOnly,
            'is_ddl' => $isDdl,
            'is_pragma' => false,
            'pragma_allowed' => false,
            'blocked_reason' => null,
        ];
    }
}
