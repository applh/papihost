<?php
declare(strict_types=1);

/**
 * Sprint 4 CLI Verification Suite — PapiHost PHP Cache Subsystem
 *
 * Tests WorkspaceAccessInterface, MemberWorkspaceAccess (Bearer token scoping,
 * constant-time validation, REDIRECT_HTTP_AUTHORIZATION, SQLite token checks,
 * PHP session auth + guaranteed session_write_close()), and HttpFileResponder
 * (ETag If-None-Match, If-Modified-Since, Range 206/416, If-Range, HEAD,
 * private active-content attachment headers, and 64 KB chunked BLOB/disk streaming).
 *
 * Usage:
 *   php php-src/tests/sprint4_test.php
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit("CLI only.\n");
}

require_once dirname(__DIR__) . '/bootstrap.php';

use PapiHost\Cache\CacheConfig;
use PapiHost\Cache\CacheEntry;
use PapiHost\Cache\CacheStore;
use PapiHost\Cache\HttpFileResponder;
use PapiHost\Cache\MemberWorkspaceAccess;
use PapiHost\Cache\WorkspaceAccessInterface;

$passed = 0;
$failed = 0;

/**
 * @param callable(): void $fn
 */
function runTest(string $name, callable $fn): void
{
    global $passed, $failed;
    try {
        $fn();
        $passed++;
        fwrite(STDOUT, "[PASS] {$name}\n");
    } catch (\Throwable $e) {
        $failed++;
        fwrite(STDERR, "[FAIL] {$name}: {$e->getMessage()}\n");
    }
}

function assertSame(mixed $expected, mixed $actual, string $message = ''): void
{
    if ($expected !== $actual) {
        $prefix = $message !== '' ? ($message . ' — ') : '';
        throw new \RuntimeException(
            sprintf(
                '%sExpected %s, got %s.',
                $prefix,
                var_export($expected, true),
                var_export($actual, true)
            )
        );
    }
}

function assertTrue(bool $condition, string $message): void
{
    if (!$condition) {
        throw new \RuntimeException($message);
    }
}

function makeTempDir(string $prefix): string
{
    $dir = sys_get_temp_dir() . DIRECTORY_SEPARATOR . $prefix . '_' . bin2hex(random_bytes(6));
    if (!mkdir($dir, 0750, true) && !is_dir($dir)) {
        throw new \RuntimeException("Unable to create temp test directory: {$dir}");
    }
    return $dir;
}

function removeTempDir(string $dir): void
{
    if (!is_dir($dir)) {
        return;
    }
    $items = scandir($dir);
    if ($items === false) {
        return;
    }
    foreach ($items as $item) {
        if ($item === '.' || $item === '..') {
            continue;
        }
        $path = $dir . DIRECTORY_SEPARATOR . $item;
        if (is_dir($path) && !is_link($path)) {
            removeTempDir($path);
        } else {
            @unlink($path);
        }
    }
    @rmdir($dir);
}

/**
 * Helper to construct an in-memory BLOB CacheEntry for deterministic responder tests.
 */
function makeBlobEntry(
    string $entryPath,
    string $mimeType,
    string $body,
    int $createdAt = 1700000000,
    ?int $expiresAt = null,
    string $tier = CacheEntry::TIER_PRIVATE_ZIP
): CacheEntry {
    $etag = '"' . hash('sha256', $body) . '"';
    return new CacheEntry(
        cacheKey: hash('sha256', $tier . '|' . $entryPath . '|' . $etag),
        tier: $tier,
        domain: 'example.com',
        sourceId: 'workspace:ada-dev',
        sourceHash: hash('sha256', 'v1'),
        entryPath: $entryPath,
        storageMode: CacheEntry::STORAGE_BLOB,
        blobData: $body,
        diskPath: null,
        mimeType: $mimeType,
        etag: $etag,
        sizeBytes: strlen($body),
        createdAt: $createdAt,
        lastAccessedAt: $createdAt,
        expiresAt: $expiresAt
    );
}

// ---------------------------------------------------------------------------
// 1. ETag (If-None-Match) & If-Modified-Since Pure Helpers
// ---------------------------------------------------------------------------
runTest('HttpFileResponder::matchesIfNoneMatch handles strong, weak, comma-lists, wildcard, and invalid tags', static function (): void {
    $etag = '"abc123def456"';

    // Positive matches
    assertSame(true, HttpFileResponder::matchesIfNoneMatch('"abc123def456"', $etag), 'Exact strong ETag');
    assertSame(true, HttpFileResponder::matchesIfNoneMatch('W/"abc123def456"', $etag), 'Weak header ETag matches strong entry');
    assertSame(true, HttpFileResponder::matchesIfNoneMatch('"abc123def456"', 'W/"abc123def456"'), 'Strong header matches weak entry');
    assertSame(true, HttpFileResponder::matchesIfNoneMatch('"other", W/"abc123def456", "third"', $etag), 'Comma list match');
    assertSame(true, HttpFileResponder::matchesIfNoneMatch('*', $etag), 'Wildcard * matches');
    assertSame(true, HttpFileResponder::matchesIfNoneMatch('  "x" , * ', $etag), 'Wildcard inside list');
    assertSame(true, HttpFileResponder::matchesIfNoneMatch('"a,b", "c"', '"a,b"'), 'Comma inside quoted ETag');
    assertSame(true, HttpFileResponder::matchesIfNoneMatch('"rawtoken123"', 'rawtoken123'), 'Raw unquoted entry ETag normalized');

    // Negative / invalid cases
    assertSame(false, HttpFileResponder::matchesIfNoneMatch(null, $etag), 'Null header');
    assertSame(false, HttpFileResponder::matchesIfNoneMatch('', $etag), 'Empty header');
    assertSame(false, HttpFileResponder::matchesIfNoneMatch('"different"', $etag), 'Different ETag');
    assertSame(false, HttpFileResponder::matchesIfNoneMatch('abc123def456', $etag), 'Unquoted HTTP header rejected');
    assertSame(false, HttpFileResponder::matchesIfNoneMatch('w/"abc123def456"', $etag), 'Lowercase w/ rejected per RFC 9110');
    assertSame(false, HttpFileResponder::matchesIfNoneMatch('""', $etag), 'Empty quoted ETag');
    assertSame(false, HttpFileResponder::matchesIfNoneMatch("\"abc123def456\"\r\nX-Inject: 1", $etag), 'CRLF rejected');

    // If-Modified-Since checks
    $ts = 1700000000;
    $exactDate = gmdate('D, d M Y H:i:s', $ts) . ' GMT';
    $newerDate = gmdate('D, d M Y H:i:s', $ts + 60) . ' GMT';
    $olderDate = gmdate('D, d M Y H:i:s', $ts - 60) . ' GMT';

    assertSame(true, HttpFileResponder::matchesIfModifiedSince($exactDate, $ts), 'Exact timestamp -> 304');
    assertSame(true, HttpFileResponder::matchesIfModifiedSince($newerDate, $ts), 'Newer client timestamp -> 304');
    assertSame(false, HttpFileResponder::matchesIfModifiedSince($olderDate, $ts), 'Older client timestamp -> 200');
    assertSame(false, HttpFileResponder::matchesIfModifiedSince('not-a-valid-date', $ts), 'Unparseable date ignored');
    assertSame(false, HttpFileResponder::matchesIfModifiedSince(null, $ts), 'Null If-Modified-Since');
});

// ---------------------------------------------------------------------------
// 2. Byte-Range Parser (Normal, Open-Ended, Suffix, Clamped, 416, Ignored)
// ---------------------------------------------------------------------------
runTest('HttpFileResponder::parseByteRange computes normal, open-ended, suffix, clamped, 416, and ignored ranges', static function (): void {
    // Normal explicit ranges
    assertSame(
        ['start' => 0, 'end' => 9, 'unsatisfiable' => false],
        HttpFileResponder::parseByteRange('bytes=0-9', 100),
        'Normal 0-9'
    );
    assertSame(
        ['start' => 0, 'end' => 0, 'unsatisfiable' => false],
        HttpFileResponder::parseByteRange('bytes=0-0', 100),
        'Single byte 0-0'
    );
    assertSame(
        ['start' => 80, 'end' => 99, 'unsatisfiable' => false],
        HttpFileResponder::parseByteRange('bytes=80-500', 100),
        'End clamped to totalSize - 1'
    );
    assertSame(
        ['start' => 10, 'end' => 99, 'unsatisfiable' => false],
        HttpFileResponder::parseByteRange('BYTES = 10-9999999999999999999999999', 100),
        'Overflowing end clamped cleanly without float coercion'
    );

    // Open-ended range
    assertSame(
        ['start' => 50, 'end' => 99, 'unsatisfiable' => false],
        HttpFileResponder::parseByteRange('bytes=50-', 100),
        'Open-ended 50-'
    );
    assertSame(
        ['start' => 99, 'end' => 99, 'unsatisfiable' => false],
        HttpFileResponder::parseByteRange('bytes=99-', 100),
        'Open-ended last byte'
    );

    // Suffix range
    assertSame(
        ['start' => 85, 'end' => 99, 'unsatisfiable' => false],
        HttpFileResponder::parseByteRange('bytes=-15', 100),
        'Suffix -15'
    );
    assertSame(
        ['start' => 0, 'end' => 99, 'unsatisfiable' => false],
        HttpFileResponder::parseByteRange('bytes=-500', 100),
        'Suffix exceeding totalSize clamps to 0..end'
    );
    assertSame(
        ['start' => 0, 'end' => 99, 'unsatisfiable' => false],
        HttpFileResponder::parseByteRange('bytes=-9999999999999999999999999', 100),
        'Overflowing suffix clamps to full file'
    );

    // Unsatisfiable (416 Range Not Satisfiable)
    $expected416 = ['start' => null, 'end' => null, 'unsatisfiable' => true];
    assertSame($expected416, HttpFileResponder::parseByteRange('bytes=100-150', 100), 'Start == totalSize -> 416');
    assertSame($expected416, HttpFileResponder::parseByteRange('bytes=100-', 100), 'Open-ended start == totalSize -> 416');
    assertSame($expected416, HttpFileResponder::parseByteRange('bytes=200-300', 100), 'Start > totalSize -> 416');
    assertSame($expected416, HttpFileResponder::parseByteRange('bytes=50-20', 100), 'Start > End -> 416');
    assertSame($expected416, HttpFileResponder::parseByteRange('bytes=-0', 100), 'Zero suffix -> 416');
    assertSame($expected416, HttpFileResponder::parseByteRange('bytes=0-0', 0), 'Range on 0-byte file -> 416');
    assertSame($expected416, HttpFileResponder::parseByteRange('bytes=9999999999999999999999999-', 100), 'Overflowing start -> 416');

    // Ignored (returns null -> caller serves 200 OK)
    assertSame(null, HttpFileResponder::parseByteRange(null, 100), 'Null header');
    assertSame(null, HttpFileResponder::parseByteRange('', 100), 'Empty header');
    assertSame(null, HttpFileResponder::parseByteRange('items=0-10', 100), 'Unsupported unit');
    assertSame(null, HttpFileResponder::parseByteRange('bytes=0-10, 20-30', 100), 'Multi-range ignored');
    assertSame(null, HttpFileResponder::parseByteRange('bytes=-', 100), 'Empty dash');
    assertSame(null, HttpFileResponder::parseByteRange('bytes=abc-def', 100), 'Non-numeric range');
    assertSame(null, HttpFileResponder::parseByteRange("bytes=0-5\r\nX-Evil: 1", 100), 'CRLF rejected');
});

// ---------------------------------------------------------------------------
// 3. Workspace Authorization Gate — Bearer Token Scoping, IP Allowlist & Traversal Guard
// ---------------------------------------------------------------------------
runTest('MemberWorkspaceAccess enforces Bearer admin/member scoping, placeholder rejection, and path validation', static function (): void {
    $adminToken = 'ph_mcp_admin_' . str_repeat('a', 24);
    $extraAdminToken = 'ph_mcp_extra_' . str_repeat('b', 24);
    $stringAdminToken = 'ph_mcp_strad_' . str_repeat('c', 24);
    $adaMemberToken = 'ph_mcp_ada___' . str_repeat('d', 24);
    $bobMemberToken = 'ph_mcp_bob___' . str_repeat('e', 24);

    $config = [
        'mcp' => [
            'enabled' => true,
            'token' => $adminToken,
            'tokens' => [
                $stringAdminToken,
                ['label' => 'Ops Admin', 'token' => $extraAdminToken, 'scope' => 'admin'],
                ['label' => 'Ada Member', 'token' => $adaMemberToken, 'scope' => 'member', 'member_id' => 'ada-dev'],
                ['label' => 'Bob Member', 'token' => $bobMemberToken, 'scope' => 'member', 'member_id' => 'bob-dev'],
                ['label' => 'Placeholder', 'token' => 'REPLACE_WITH_GENERATED_TOKEN', 'scope' => 'admin'],
                ['label' => 'Too Short', 'token' => 'short-token', 'scope' => 'admin'],
            ],
        ],
    ];

    // Primary mcp.token (admin) accesses any valid member
    $adminGate = new MemberWorkspaceAccess($config, ['HTTP_AUTHORIZATION' => 'Bearer ' . $adminToken], false, false, false);
    assertTrue($adminGate instanceof WorkspaceAccessInterface, 'Must implement WorkspaceAccessInterface');
    assertSame(true, $adminGate->authorize('ada-dev', 'assets/app.css'), 'Primary admin token allows ada-dev');
    assertSame(true, $adminGate->authorize('bob-dev', 'docs/report.pdf'), 'Primary admin token allows bob-dev');

    // Even admin token fails closed on Zip Slip or malformed member ID
    assertSame(false, $adminGate->authorize('ada-dev', '../secret.txt'), 'Admin token fails closed on Zip Slip');
    assertSame(false, $adminGate->authorize('ada-dev', '/etc/passwd'), 'Admin token fails closed on leading slash');
    assertSame(false, $adminGate->authorize('../evil', 'assets/app.css'), 'Admin token fails closed on bad memberId');

    // Extra admin tokens (array scope='admin' and string shorthand)
    $extraAdminGate = new MemberWorkspaceAccess($config, ['REDIRECT_HTTP_AUTHORIZATION' => 'Bearer ' . $extraAdminToken], false, false, false);
    assertSame(true, $extraAdminGate->authorize('bob-dev', 'index.html'), 'REDIRECT_HTTP_AUTHORIZATION + scope=admin works');

    $strAdminGate = new MemberWorkspaceAccess($config, ['HTTP_AUTHORIZATION' => 'Bearer ' . $stringAdminToken], false, false, false);
    assertSame(true, $strAdminGate->authorize('ada-dev', 'index.html'), 'String token in mcp.tokens works as admin');

    // Member-scoped token is strictly pinned to its own member_id
    $adaGate = new MemberWorkspaceAccess($config, ['HTTP_AUTHORIZATION' => 'Bearer ' . $adaMemberToken], false, false, false);
    assertSame(true, $adaGate->authorize('ada-dev', 'assets/logo.png'), 'Ada token allows ada-dev');
    assertSame(true, $adaGate->authorize('Ada-Dev', 'assets/logo.png'), 'Ada token allows case-normalized Ada-Dev');
    assertSame(false, $adaGate->authorize('bob-dev', 'assets/logo.png'), 'Ada token MUST deny bob-dev');

    $bobGate = new MemberWorkspaceAccess($config, ['HTTP_AUTHORIZATION' => 'Bearer ' . $bobMemberToken], false, false, false);
    assertSame(true, $bobGate->authorize('bob-dev', 'notes.txt'), 'Bob token allows bob-dev');
    assertSame(false, $bobGate->authorize('ada-dev', 'notes.txt'), 'Bob token MUST deny ada-dev');

    // Placeholder, short, wrong, and non-Bearer tokens fail closed
    foreach (['REPLACE_WITH_GENERATED_TOKEN', 'short-token', 'wrong_token_of_sufficient_length_12345'] as $badTok) {
        $badGate = new MemberWorkspaceAccess($config, ['HTTP_AUTHORIZATION' => 'Bearer ' . $badTok], false, false, false);
        assertSame(false, $badGate->authorize('ada-dev', 'notes.txt'), "Bad token '{$badTok}' must fail closed");
    }

    $basicGate = new MemberWorkspaceAccess($config, ['HTTP_AUTHORIZATION' => 'Basic dXNlcjpwYXNz'], false, false, false);
    assertSame(false, $basicGate->authorize('ada-dev', 'notes.txt'), 'Non-Bearer auth scheme must fail closed');

    // Optional IP allowlist enforcement
    $ipConfig = $config;
    $ipConfig['allowed_ips'] = ['203.0.113.42'];
    $ipDeniedGate = new MemberWorkspaceAccess(
        $ipConfig,
        ['HTTP_AUTHORIZATION' => 'Bearer ' . $adminToken, 'REMOTE_ADDR' => '198.51.100.9'],
        false,
        false,
        false
    );
    assertSame(false, $ipDeniedGate->authorize('ada-dev', 'notes.txt'), 'Non-allowlisted IP must be denied');

    $ipAllowedGate = new MemberWorkspaceAccess(
        $ipConfig,
        ['HTTP_AUTHORIZATION' => 'Bearer ' . $adminToken, 'REMOTE_ADDR' => '203.0.113.42'],
        false,
        false,
        false
    );
    assertSame(true, $ipAllowedGate->authorize('ada-dev', 'notes.txt'), 'Allowlisted IP must be permitted');
});

// ---------------------------------------------------------------------------
// 4. PHP Session Auth & Guaranteed session_write_close() Unlock
// ---------------------------------------------------------------------------
runTest('MemberWorkspaceAccess checks $_SESSION[papihost_member_id] and ALWAYS calls session_write_close()', static function (): void {
    $tmpSessionDir = makeTempDir('papihost_s4_sess');
    $prevSavePath = session_save_path();

    try {
        if (session_status() === PHP_SESSION_ACTIVE) {
            @session_write_close();
        }

        session_save_path($tmpSessionDir);
        $config = ['mcp' => ['enabled' => true, 'token' => 'ph_mcp_admin_' . str_repeat('z', 24)]];

        // 4a. Active session matching member -> returns true AND closes session
        session_id('papihosts4testallow' . bin2hex(random_bytes(4)));
        assertTrue(@session_start(['use_cookies' => false, 'cache_limiter' => '']), 'CLI session_start() for allow test');
        $_SESSION['papihost_member_id'] = 'ada-dev';
        assertSame(PHP_SESSION_ACTIVE, session_status(), 'Session must be active before authorize()');

        $sessionGate = new MemberWorkspaceAccess($config, [], true, false, false);
        assertSame(true, $sessionGate->authorize('ada-dev', 'docs/readme.md'), 'Matching session member must be authorized');
        assertSame(PHP_SESSION_NONE, session_status(), 'session_write_close() MUST release active session on allow');

        // 4b. Active session mismatched member -> returns false AND still closes session
        session_id('papihosts4testdeny' . bin2hex(random_bytes(4)));
        assertTrue(@session_start(['use_cookies' => false, 'cache_limiter' => '']), 'CLI session_start() for deny test');
        $_SESSION['papihost_member_id'] = 'ada-dev';
        assertSame(PHP_SESSION_ACTIVE, session_status(), 'Session must be active before cross-member authorize()');

        assertSame(false, $sessionGate->authorize('bob-dev', 'docs/readme.md'), 'Mismatched session member must be denied');
        assertSame(PHP_SESSION_NONE, session_status(), 'session_write_close() MUST release active session on deny');

        // 4c. Invalid Bearer header must NOT fall back to active session AND must still close session
        session_id('papihosts4testbadbearer' . bin2hex(random_bytes(4)));
        assertTrue(@session_start(['use_cookies' => false, 'cache_limiter' => '']), 'CLI session_start() for bad-bearer test');
        $_SESSION['papihost_member_id'] = 'ada-dev';

        $badBearerGate = new MemberWorkspaceAccess(
            $config,
            ['HTTP_AUTHORIZATION' => 'Bearer invalid_token_1234567890'],
            true,
            false,
            false
        );
        assertSame(false, $badBearerGate->authorize('ada-dev', 'docs/readme.md'), 'Invalid Bearer must not fall back to session');
        assertSame(PHP_SESSION_NONE, session_status(), 'session_write_close() MUST release active session on invalid Bearer');
    } finally {
        if (session_status() === PHP_SESSION_ACTIVE) {
            @session_write_close();
        }
        $_SESSION = [];
        if ($prevSavePath !== false) {
            @session_save_path($prevSavePath);
        }
        removeTempDir($tmpSessionDir);
    }
});

// ---------------------------------------------------------------------------
// 5. Optional Dynamic SQLite Token Support (members.sqlite)
// ---------------------------------------------------------------------------
runTest('MemberWorkspaceAccess verifies dynamic SQLite mcp_tokens (active, cross-member, revoked, expired)', static function (): void {
    if (!extension_loaded('pdo_sqlite')) {
        return;
    }

    $tmpDir = makeTempDir('papihost_s4_sqlite_auth');
    $pdo = null;

    try {
        $dbPath = $tmpDir . DIRECTORY_SEPARATOR . 'members.sqlite';
        $pdo = new \PDO('sqlite:' . $dbPath);
        $pdo->setAttribute(\PDO::ATTR_ERRMODE, \PDO::ERRMODE_EXCEPTION);
        $pdo->exec(
            "CREATE TABLE members (
                id TEXT PRIMARY KEY,
                email TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'member',
                role_expires_at TEXT NULL,
                status TEXT NOT NULL DEFAULT 'active',
                quota_bytes INTEGER NOT NULL DEFAULT 26214400,
                metadata_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )"
        );
        $pdo->exec(
            "CREATE TABLE mcp_tokens (
                id TEXT PRIMARY KEY,
                member_id TEXT NULL,
                label TEXT NOT NULL,
                token_prefix TEXT NOT NULL,
                token_hash TEXT NOT NULL UNIQUE,
                scope TEXT NOT NULL DEFAULT 'member',
                allow_email INTEGER NOT NULL DEFAULT 0,
                expires_at TEXT NULL,
                revoked_at TEXT NULL,
                last_used_at TEXT NULL,
                created_by TEXT NOT NULL DEFAULT 'root_admin',
                created_at TEXT NOT NULL
            )"
        );

        $nowIso = gmdate('c');
        $pastIso = gmdate('c', time() - 3600);
        $futureIso = gmdate('c', time() + 3600);

        $pdo->prepare('INSERT INTO members (id, email, name, role, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
            ->execute(['ada-dev', 'ada@example.com', 'Ada', 'member', 'active', $nowIso, $nowIso]);
        $pdo->prepare('INSERT INTO members (id, email, name, role, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
            ->execute(['suspended-user', 'susp@example.com', 'Susp', 'member', 'suspended', $nowIso, $nowIso]);

        $validToken = 'ph_db_valid_' . str_repeat('1', 24);
        $revokedToken = 'ph_db_revok_' . str_repeat('2', 24);
        $expiredToken = 'ph_db_expir_' . str_repeat('3', 24);
        $suspendedToken = 'ph_db_suspd_' . str_repeat('4', 24);

        $ins = $pdo->prepare(
            'INSERT INTO mcp_tokens (id, member_id, label, token_prefix, token_hash, scope, expires_at, revoked_at, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        );
        $ins->execute(['tok_1', 'ada-dev', 'Valid', 'ph_db_', hash('sha256', $validToken), 'member', $futureIso, null, $nowIso]);
        $ins->execute(['tok_2', 'ada-dev', 'Revoked', 'ph_db_', hash('sha256', $revokedToken), 'member', $futureIso, $nowIso, $nowIso]);
        $ins->execute(['tok_3', 'ada-dev', 'Expired', 'ph_db_', hash('sha256', $expiredToken), 'member', $pastIso, null, $nowIso]);
        $ins->execute(['tok_4', 'suspended-user', 'Suspended', 'ph_db_', hash('sha256', $suspendedToken), 'member', $futureIso, null, $nowIso]);
        $pdo = null;

        $config = ['data_dir' => $tmpDir, 'mcp' => ['enabled' => true]];

        $validGate = new MemberWorkspaceAccess($config, ['HTTP_AUTHORIZATION' => 'Bearer ' . $validToken], false, false, false);
        assertSame(true, $validGate->authorize('ada-dev', 'index.html'), 'Valid SQLite member token allows own workspace');
        assertSame(false, $validGate->authorize('bob-dev', 'index.html'), 'Valid SQLite member token denies other workspace');

        $revokedGate = new MemberWorkspaceAccess($config, ['HTTP_AUTHORIZATION' => 'Bearer ' . $revokedToken], false, false, false);
        assertSame(false, $revokedGate->authorize('ada-dev', 'index.html'), 'Revoked SQLite token denied');

        $expiredGate = new MemberWorkspaceAccess($config, ['HTTP_AUTHORIZATION' => 'Bearer ' . $expiredToken], false, false, false);
        assertSame(false, $expiredGate->authorize('ada-dev', 'index.html'), 'Expired SQLite token denied');

        $suspendedGate = new MemberWorkspaceAccess($config, ['HTTP_AUTHORIZATION' => 'Bearer ' . $suspendedToken], false, false, false);
        assertSame(false, $suspendedGate->authorize('suspended-user', 'index.html'), 'Suspended member SQLite token denied');
    } finally {
        $pdo = null;
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 6. Active-Content Attachment Headers, Caching Headers, HEAD, 304, 206, 416
// ---------------------------------------------------------------------------
runTest('HttpFileResponder::prepareResponse enforces security headers, active-content attachment, 304, HEAD, 206, and 416', static function (): void {
    $tmpDir = makeTempDir('papihost_s4_headers');
    $store = null;

    try {
        $now = 1700001000;
        $config = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
                'public_default_ttl_sec' => 1800,
            ],
        ]);
        $store = new CacheStore($config, static fn(): int => $now);
        $responder = new HttpFileResponder($store, $config, static fn(): int => $now);

        // 6a. Private active MIME types MUST force Content-Disposition: attachment + sandbox CSP
        $activeFixtures = [
            ['pages/evil.html', 'text/html', '<h1>hi</h1>'],
            ['assets/icon.svg', 'image/svg+xml', '<svg></svg>'],
            ['assets/app.js', 'application/javascript', 'alert(1);'],
            ['pages/doc.xhtml', 'application/xhtml+xml', '<html/>'],
            ['data/feed.xml', 'application/xml', '<root/>'],
        ];

        foreach ($activeFixtures as [$path, $mime, $body]) {
            $entry = makeBlobEntry($path, $mime, $body, $now - 100);
            $plan = $responder->prepareResponse($entry, true, null, false, ['REQUEST_METHOD' => 'GET']);

            assertSame(200, $plan['status'], "Active private {$mime} returns 200");
            assertSame('private, no-cache, must-revalidate', $plan['headers']['Cache-Control'], 'Private Cache-Control');
            assertSame('Cookie, Authorization', $plan['headers']['Vary'], 'Private Vary header');
            assertSame('nosniff', $plan['headers']['X-Content-Type-Options'], 'nosniff header');
            assertSame('noindex, nofollow', $plan['headers']['X-Robots-Tag'], 'Private X-Robots-Tag');
            assertTrue(
                isset($plan['headers']['Content-Disposition'])
                && str_starts_with($plan['headers']['Content-Disposition'], 'attachment; filename="'),
                "Private active {$mime} MUST force Content-Disposition: attachment"
            );
            assertSame("default-src 'none'; sandbox", $plan['headers']['Content-Security-Policy'] ?? null, "Private active {$mime} sets sandbox CSP");
        }

        // 6b. Private active content opted-in inline ($allowInlineActiveContent = true)
        $htmlEntry = makeBlobEntry('pages/preview.html', 'text/html', '<p>ok</p>', $now - 100);
        $inlinePlan = $responder->prepareResponse($htmlEntry, true, null, true, ['REQUEST_METHOD' => 'GET']);
        assertSame(false, isset($inlinePlan['headers']['Content-Disposition']), 'Opt-in inline omits Content-Disposition');
        assertSame(false, isset($inlinePlan['headers']['Content-Security-Policy']), 'Opt-in inline omits sandbox CSP');

        // 6c. Private non-active asset (CSS / PNG) stays inline, with strict private caching headers
        $cssEntry = makeBlobEntry('assets/app.css', 'text/css', 'body{color:#111}', $now - 100);
        $cssPlan = $responder->prepareResponse($cssEntry, true, null, false, ['REQUEST_METHOD' => 'GET']);
        assertSame(200, $cssPlan['status']);
        assertSame(false, isset($cssPlan['headers']['Content-Disposition']), 'Private CSS stays inline');
        assertSame('private, no-cache, must-revalidate', $cssPlan['headers']['Cache-Control']);
        assertSame('Cookie, Authorization', $cssPlan['headers']['Vary']);

        // 6d. Explicit downloadName sanitizes traversal & CRLF injection
        $dlPlan = $responder->prepareResponse($cssEntry, true, "../../evil\r\nSet-Cookie: a=1.css", false, ['REQUEST_METHOD' => 'GET']);
        assertTrue(isset($dlPlan['headers']['Content-Disposition']), 'Explicit downloadName sets Content-Disposition');
        assertTrue(!str_contains($dlPlan['headers']['Content-Disposition'], "\r") && !str_contains($dlPlan['headers']['Content-Disposition'], "\n"), 'No CRLF in Content-Disposition');
        assertTrue(!str_contains($dlPlan['headers']['Content-Disposition'], '..'), 'No traversal in Content-Disposition filename');

        // 6e. Public active HTML is served inline with public Cache-Control & no Vary: Cookie, Authorization
        $pubHtml = makeBlobEntry('index.html', 'text/html', '<h1>Public</h1>', $now - 100, null, CacheEntry::TIER_PUBLIC);
        $pubPlan = $responder->prepareResponse($pubHtml, false, null, false, ['REQUEST_METHOD' => 'GET']);
        assertSame(200, $pubPlan['status']);
        assertSame('public, max-age=1800', $pubPlan['headers']['Cache-Control']);
        assertSame(false, isset($pubPlan['headers']['Vary']), 'Public response omits private Vary');
        assertSame(false, isset($pubPlan['headers']['Content-Disposition']), 'Public HTML stays inline');

        // 6f. HEAD request sends headers & Content-Length without body
        $headPlan = $responder->prepareResponse($cssEntry, true, null, false, ['REQUEST_METHOD' => 'HEAD']);
        assertSame(200, $headPlan['status']);
        assertSame(false, $headPlan['sendBody'], 'HEAD must not send body');
        assertSame((string) $cssEntry->sizeBytes, $headPlan['headers']['Content-Length']);

        // 6g. 304 Not Modified via If-None-Match (and precedence over If-Modified-Since)
        $plan304Etag = $responder->prepareResponse($cssEntry, true, null, false, [
            'REQUEST_METHOD' => 'GET',
            'HTTP_IF_NONE_MATCH' => 'W/' . $cssEntry->etag,
            'HTTP_IF_MODIFIED_SINCE' => gmdate('D, d M Y H:i:s', $now - 99999) . ' GMT',
        ]);
        assertSame(304, $plan304Etag['status'], 'Matching If-None-Match returns 304');
        assertSame(false, $plan304Etag['sendBody']);
        assertSame('Cookie, Authorization', $plan304Etag['headers']['Vary']);

        // Mismatched If-None-Match overrides newer If-Modified-Since -> 200 OK
        $planMismatch = $responder->prepareResponse($cssEntry, true, null, false, [
            'REQUEST_METHOD' => 'GET',
            'HTTP_IF_NONE_MATCH' => '"different-etag"',
            'HTTP_IF_MODIFIED_SINCE' => gmdate('D, d M Y H:i:s', $now + 500) . ' GMT',
        ]);
        assertSame(200, $planMismatch['status'], 'Mismatched If-None-Match overrides If-Modified-Since per RFC 9110');

        // 304 via If-Modified-Since alone
        $plan304Ims = $responder->prepareResponse($cssEntry, true, null, false, [
            'REQUEST_METHOD' => 'GET',
            'HTTP_IF_MODIFIED_SINCE' => gmdate('D, d M Y H:i:s', $now) . ' GMT',
        ]);
        assertSame(304, $plan304Ims['status'], 'Matching If-Modified-Since returns 304');
        assertSame(false, $plan304Ims['sendBody']);

        // 6h. 206 Partial Content + If-Range mismatch fallback + 416 Range Not Satisfiable
        $plan206 = $responder->prepareResponse($cssEntry, true, null, false, [
            'REQUEST_METHOD' => 'GET',
            'HTTP_RANGE' => 'bytes=0-3',
            'HTTP_IF_RANGE' => $cssEntry->etag,
        ]);
        assertSame(206, $plan206['status'], 'Valid range with matching If-Range returns 206');
        assertSame('bytes 0-3/' . $cssEntry->sizeBytes, $plan206['headers']['Content-Range']);
        assertSame('4', $plan206['headers']['Content-Length']);
        assertSame(0, $plan206['rangeStart']);
        assertSame(3, $plan206['rangeEnd']);
        assertSame(true, $plan206['sendBody']);

        $planIfRangeFail = $responder->prepareResponse($cssEntry, true, null, false, [
            'REQUEST_METHOD' => 'GET',
            'HTTP_RANGE' => 'bytes=0-3',
            'HTTP_IF_RANGE' => '"stale-etag"',
        ]);
        assertSame(200, $planIfRangeFail['status'], 'Mismatched If-Range falls back to 200 OK');
        assertSame((string) $cssEntry->sizeBytes, $planIfRangeFail['headers']['Content-Length']);

        $plan416 = $responder->prepareResponse($cssEntry, true, null, false, [
            'REQUEST_METHOD' => 'GET',
            'HTTP_RANGE' => 'bytes=9999-10000',
        ]);
        assertSame(416, $plan416['status'], 'Out-of-bounds range returns 416');
        assertSame('bytes */' . $cssEntry->sizeBytes, $plan416['headers']['Content-Range']);
        assertSame('0', $plan416['headers']['Content-Length']);
        assertSame(false, $plan416['sendBody']);

        // 6i. Forbidden headers fail closed with no-store
        $forbiddenHeaders = HttpFileResponder::buildForbiddenHeaders();
        assertTrue(str_contains($forbiddenHeaders['Cache-Control'], 'no-store'), '403 headers must include no-store');
        assertSame('nosniff', $forbiddenHeaders['X-Content-Type-Options']);
    } finally {
        $store = null;
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 7. 64 KB Chunked Streaming for BLOB and Disk-Backed Entries (200 & 206 Slices)
// ---------------------------------------------------------------------------
runTest('HttpFileResponder::streamEntryBytes streams full and partial 206 byte slices for BLOB and >150KB disk entries', static function (): void {
    $tmpDir = makeTempDir('papihost_s4_stream');
    $store = null;

    try {
        $config = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
                'blob_threshold_bytes' => 65536,
            ],
        ]);
        $store = new CacheStore($config);
        $responder = new HttpFileResponder($store, $config);

        // 7a. BLOB entry (< 64 KB)
        $blobPayload = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
        $blobKey = hash('sha256', 's4-blob-entry');
        $inBlob = fopen('php://memory', 'r+b');
        assertTrue(is_resource($inBlob), 'Open php://memory for BLOB fixture');
        fwrite($inBlob, $blobPayload);
        rewind($inBlob);

        $blobEntry = $store->putFromStream($blobKey, [
            'tier' => CacheEntry::TIER_PRIVATE_ZIP,
            'source_id' => 'workspace:ada-dev',
            'source_hash' => hash('sha256', 'zip-v1'),
            'entry_path' => 'notes/alpha.txt',
            'mime_type' => 'text/plain',
        ], $inBlob, 1024 * 1024);
        fclose($inBlob);
        assertSame(CacheEntry::STORAGE_BLOB, $blobEntry->storageMode);

        // Stream middle slice [10..35] -> "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
        $outBlob = fopen('php://memory', 'r+b');
        assertTrue(is_resource($outBlob), 'Open output buffer for BLOB slice');
        $writtenBlob = $responder->streamEntryBytes($blobEntry, 10, 35, $outBlob, false);
        rewind($outBlob);
        $blobSlice = stream_get_contents($outBlob);
        fclose($outBlob);

        assertSame(26, $writtenBlob, 'BLOB slice written byte count');
        assertSame('ABCDEFGHIJKLMNOPQRSTUVWXYZ', $blobSlice, 'BLOB slice bytes');

        // 7b. Disk-backed entry (> 160 KB, spanning 3 x 64 KB streaming chunks)
        $diskPayload = '';
        for ($i = 0; $i < 10500; $i++) {
            $diskPayload .= sprintf('%015d|', $i); // 16 bytes each => 168,000 bytes
        }
        $diskKey = hash('sha256', 's4-disk-entry');
        $inDisk = fopen('php://temp', 'r+b');
        assertTrue(is_resource($inDisk), 'Open php://temp for disk fixture');
        fwrite($inDisk, $diskPayload);
        rewind($inDisk);

        $diskEntry = $store->putFromStream($diskKey, [
            'tier' => CacheEntry::TIER_PRIVATE_ZIP,
            'source_id' => 'workspace:ada-dev',
            'source_hash' => hash('sha256', 'zip-v1'),
            'entry_path' => 'media/large.bin',
            'mime_type' => 'application/octet-stream',
        ], $inDisk, 1024 * 1024);
        fclose($inDisk);
        assertSame(CacheEntry::STORAGE_DISK, $diskEntry->storageMode);
        assertSame(strlen($diskPayload), $diskEntry->sizeBytes);

        // Full disk stream (spans 3 x 64 KB chunks)
        $outFull = fopen('php://temp', 'r+b');
        assertTrue(is_resource($outFull), 'Open temp output for full disk stream');
        $writtenFull = $responder->streamEntryBytes($diskEntry, 0, $diskEntry->sizeBytes - 1, $outFull, false);
        rewind($outFull);
        $streamedFull = stream_get_contents($outFull);
        fclose($outFull);

        assertSame($diskEntry->sizeBytes, $writtenFull, 'Full disk stream byte count');
        assertSame($diskPayload, $streamedFull, 'Full disk stream content matches byte-for-byte');

        // Multi-chunk partial range [50000..135000] (85,001 bytes across 64KB chunk boundary)
        $range = HttpFileResponder::parseByteRange('bytes=50000-135000', $diskEntry->sizeBytes);
        assertSame(['start' => 50000, 'end' => 135000, 'unsatisfiable' => false], $range);

        $outPartial = fopen('php://temp', 'r+b');
        assertTrue(is_resource($outPartial), 'Open temp output for partial disk stream');
        $writtenPartial = $responder->streamEntryBytes($diskEntry, 50000, 135000, $outPartial, false);
        rewind($outPartial);
        $streamedPartial = stream_get_contents($outPartial);
        fclose($outPartial);

        assertSame(85001, $writtenPartial, 'Partial disk stream byte count');
        assertSame(substr($diskPayload, 50000, 85001), $streamedPartial, 'Partial disk stream bytes match exact slice');

        // Suffix range [-1024]
        $suffixRange = HttpFileResponder::parseByteRange('bytes=-1024', $diskEntry->sizeBytes);
        assertSame(
            ['start' => $diskEntry->sizeBytes - 1024, 'end' => $diskEntry->sizeBytes - 1, 'unsatisfiable' => false],
            $suffixRange
        );
        $outSuffix = fopen('php://temp', 'r+b');
        assertTrue(is_resource($outSuffix), 'Open temp output for suffix disk stream');
        $writtenSuffix = $responder->streamEntryBytes(
            $diskEntry,
            (int) $suffixRange['start'],
            (int) $suffixRange['end'],
            $outSuffix,
            false
        );
        rewind($outSuffix);
        $streamedSuffix = stream_get_contents($outSuffix);
        fclose($outSuffix);

        assertSame(1024, $writtenSuffix, 'Suffix disk stream byte count');
        assertSame(substr($diskPayload, -1024), $streamedSuffix, 'Suffix disk stream bytes match tail');
    } finally {
        $store = null;
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
fwrite(STDOUT, sprintf("\nSprint 4 Verification Complete: %d passed, %d failed.\n", $passed, $failed));
exit($failed === 0 ? 0 : 1);
