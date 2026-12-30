<?php
declare(strict_types=1);

require_once __DIR__ . '/../bootstrap.php';

use PapiHost\Core\SqlGuard;

function assertGuard(bool $cond, string $label): void
{
    if (!$cond) {
        fwrite(STDERR, "FAIL: {$label}\n");
        exit(1);
    }
}

// 1. Clean read queries pass
$r1 = SqlGuard::inspect('SELECT * FROM users WHERE id = ?', 'sqlite');
assertGuard($r1['is_read_only'] === true && $r1['is_ddl'] === false && $r1['blocked_reason'] === null, 'Simple SELECT is read-only');

// 2. Leading comments stripped before SELECT & DDL classification
$r2 = SqlGuard::inspect("/* header */ -- line\nSELECT 1", 'mysql');
assertGuard($r2['is_read_only'] === true && $r2['is_ddl'] === false, 'Comment-prefixed SELECT is read-only');

$r3 = SqlGuard::inspect("/* bypass */ DROP TABLE users", 'mysql');
assertGuard($r3['is_read_only'] === false && $r3['is_ddl'] === true, 'Comment-prefixed DROP TABLE is flagged as DDL');

// 3. Writable WITH CTEs are NOT read-only
$r4 = SqlGuard::inspect('WITH x AS (SELECT 1) DELETE FROM users', 'mysql');
assertGuard($r4['is_read_only'] === false, 'Writable WITH DELETE CTE is rejected as read-only');

$r5 = SqlGuard::inspect('WITH x AS (SELECT 1) SELECT * FROM x', 'sqlite');
assertGuard($r5['is_read_only'] === true, 'Read-only WITH SELECT CTE is allowed');

// 4. SELECT INTO OUTFILE / FOR UPDATE / EXPLAIN ANALYZE blocked on read-only
$r6 = SqlGuard::inspect("SELECT * FROM users INTO OUTFILE '/tmp/pwn'", 'mysql');
assertGuard($r6['is_read_only'] === false, 'SELECT INTO OUTFILE is not read-only');

$r7 = SqlGuard::inspect('EXPLAIN ANALYZE DELETE FROM users', 'mysql');
assertGuard($r7['is_read_only'] === false, 'EXPLAIN ANALYZE is not read-only');

// 5. MySQL executable conditional comments are never read-only and detect DDL
$r8 = SqlGuard::inspect('/*!50000 DROP TABLE users */', 'mysql');
assertGuard($r8['is_read_only'] === false && $r8['is_ddl'] === true, 'MySQL conditional DDL comment is flagged as non-read-only DDL');

// 6. SQLite PRAGMA allowlist and escape directives
$r9 = SqlGuard::inspect('PRAGMA table_info("users")', 'sqlite');
assertGuard($r9['is_read_only'] === true && $r9['pragma_allowed'] === true, 'PRAGMA table_info is allowed');

$r10 = SqlGuard::inspect('PRAGMA writable_schema = ON', 'sqlite');
assertGuard($r10['is_read_only'] === false && $r10['pragma_allowed'] === false, 'PRAGMA assignment is blocked');

$r11 = SqlGuard::inspect("/* c */ PRAGMA journal_mode = WAL", 'sqlite');
assertGuard($r11['is_read_only'] === false && $r11['pragma_allowed'] === false, 'Comment-prefixed write PRAGMA is blocked');

$r12 = SqlGuard::inspect("ATTACH DATABASE '/tmp/x.db' AS x", 'sqlite');
assertGuard($r12['blocked_reason'] !== null, 'ATTACH DATABASE is blocked');

$r13 = SqlGuard::inspect('SELECT 1; DROP TABLE users', 'mysql');
assertGuard($r13['blocked_reason'] !== null, 'Stacked queries are blocked');

echo "PASS: sql_guard_test.php (13/13 assertions passed)\n";
