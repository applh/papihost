<?php
declare(strict_types=1);

/**
 * PHP 8.1+ test suite for WorkspaceManager::writeVfsFilesBatch() and MCP batch VFS policy checks.
 * Run: php php-src/tests/vfs_write_batch_test.php
 */

require_once __DIR__ . '/../bootstrap.php';

use PapiHost\McpException;
use PapiHost\McpProtocol;
use PapiHost\Security;
use PapiHost\WorkspaceManager;

function assertTrue(bool $cond, string $msg): void
{
    if (!$cond) {
        fwrite(STDERR, "FAIL: {$msg}\n");
        exit(1);
    }
}

$tmpDir = sys_get_temp_dir() . '/papihost_vfs_batch_test_' . bin2hex(random_bytes(4));
mkdir($tmpDir . '/data', 0750, true);
mkdir($tmpDir . '/backups', 0750, true);
mkdir($tmpDir . '/site', 0750, true);
mkdir($tmpDir . '/workspaces', 0750, true);

$config = [
    'api_key' => 'test_api_key_123456',
    'hmac_secret' => str_repeat('a', 64),
    'site_root' => $tmpDir . '/site',
    'data_dir' => $tmpDir . '/data',
    'backup_dir' => $tmpDir . '/backups',
    'workspaces_dir' => $tmpDir . '/workspaces',
    'read_only' => false,
    'workspaces' => [
        'max_vfs_entries' => 50,
        'max_batch_files' => 25,
        'max_single_file_bytes' => 1048576,
    ],
];

$security = new Security($config);
$ws = new WorkspaceManager($security, $config);
$memberId = 'ada-batch';
$quotaBytes = 2 * 1024 * 1024;

// 1. Dry-run validates multiple files without modifying workspace.zip
$dryRes = $ws->writeVfsFilesBatch($memberId, [
    ['path' => 'templates/index.html', 'content' => '<h1>Hello</h1>', 'encoding' => 'utf-8'],
    ['path' => 'assets/pixel.bin', 'content' => base64_encode("\x89PNG\r\n\x1a\n"), 'encoding' => 'base64'],
], $quotaBytes, ['dry_run' => true]);

assertTrue($dryRes['dry_run'] === true, 'dry_run response must set dry_run=true');
assertTrue($dryRes['committed'] === false, 'dry_run response must set committed=false');
assertTrue($dryRes['count'] === 2 && $dryRes['created_count'] === 2, 'dry_run should preview 2 new files');

$listAfterDry = $ws->listVfs($memberId, 'templates', '', $quotaBytes);
assertTrue($listAfterDry['count'] === 0, 'dry_run must not persist any files into workspace.zip');

// 2. Atomic multi-file commit writes UTF-8 and base64 files in a single ZipArchive flush
$commitRes = $ws->writeVfsFilesBatch($memberId, [
    ['path' => 'templates/index.html', 'content' => '<h1>Hello Batch</h1>', 'encoding' => 'utf-8'],
    ['path' => 'templates/about.html', 'content' => '<p>About</p>'],
    ['path' => 'assets/pixel.bin', 'content' => base64_encode("\x89PNG\r\n\x1a\n"), 'encoding' => 'base64', 'ttl_seconds' => 3600],
], $quotaBytes);

assertTrue($commitRes['committed'] === true && $commitRes['written'] === true, 'Batch commit should succeed');
assertTrue($commitRes['count'] === 3 && $commitRes['created_count'] === 3 && $commitRes['updated_count'] === 0, 'Batch counts should match');

$readHtml = $ws->readVfsFile($memberId, 'templates/index.html');
assertTrue($readHtml['content'] === '<h1>Hello Batch</h1>', 'UTF-8 batch file content should round-trip');
$indexSha = (string) $readHtml['sha256'];

$statBin = $ws->statVfsFile($memberId, 'assets/pixel.bin');
assertTrue($statBin['expires_at'] !== null, 'Per-file ttl_seconds should be persisted in vfs_meta.sqlite');

// 3. Atomic conflict rollback: overwrite=false on second file aborts ENTIRE batch (first file must not be written)
$conflictHit = false;
try {
    $ws->writeVfsFilesBatch($memberId, [
        ['path' => 'templates/should-not-exist.html', 'content' => 'partial'],
        ['path' => 'templates/index.html', 'content' => 'overwritten'],
    ], $quotaBytes, ['overwrite' => false]);
} catch (McpException $e) {
    $conflictHit = ($e->getErrorCode() === McpException::CONFLICT);
}
assertTrue($conflictHit, 'overwrite=false conflict must throw CONFLICT');

$listAfterConflict = $ws->listVfs($memberId, 'templates/should-not-exist.html', '', $quotaBytes);
assertTrue($listAfterConflict['count'] === 0, 'Conflict must roll back entire batch atomically');

// 4. Atomic if_match ETag mismatch aborts entire batch; matching if_match commits atomically
$etagMismatch = false;
try {
    $ws->writeVfsFilesBatch($memberId, [
        ['path' => 'templates/new-with-etag.html', 'content' => 'should not persist'],
        ['path' => 'templates/index.html', 'content' => 'v2', 'if_match' => str_repeat('0', 64)],
    ], $quotaBytes);
} catch (McpException $e) {
    $etagMismatch = ($e->getErrorCode() === McpException::CONFLICT);
}
assertTrue($etagMismatch, 'Mismatched if_match must throw CONFLICT');
assertTrue($ws->listVfs($memberId, 'templates/new-with-etag.html', '', $quotaBytes)['count'] === 0, 'if_match failure must leave workspace unchanged');

$updateRes = $ws->writeVfsFilesBatch($memberId, [
    ['path' => 'templates/new-with-etag.html', 'content' => 'persisted'],
    ['path' => 'templates/index.html', 'content' => '<h1>Updated v2</h1>', 'if_match' => $indexSha],
], $quotaBytes);
assertTrue($updateRes['created_count'] === 1 && $updateRes['updated_count'] === 1, 'Matching if_match batch should create 1 and update 1');

// 5. Reject duplicate normalized paths and directory traversal
$dupBlocked = false;
try {
    $ws->writeVfsFilesBatch($memberId, [
        ['path' => 'templates/dup.txt', 'content' => 'a'],
        ['path' => '/templates/./dup.txt', 'content' => 'b'],
    ], $quotaBytes);
} catch (McpException $e) {
    $dupBlocked = ($e->getErrorCode() === McpException::VALIDATION_ERROR);
}
assertTrue($dupBlocked, 'Duplicate normalized paths in a single batch must be rejected');

$travBlocked = false;
try {
    $ws->writeVfsFilesBatch($memberId, [
        ['path' => 'templates/../../escape.txt', 'content' => 'evil'],
    ], $quotaBytes);
} catch (McpException $e) {
    $travBlocked = ($e->getErrorCode() === McpException::VALIDATION_ERROR);
}
assertTrue($travBlocked, 'Path traversal inside batch entry must be rejected');

// 6. MCP token policy enforces allowed_vfs_prefixes across every batch file item
$policy = ['capabilities' => ['vfs'], 'allowed_vfs_prefixes' => ['templates/']];
McpProtocol::enforceTokenPolicy($policy, 'papihost_workspace_vfs_write_batch', [
    'files' => [
        ['path' => 'templates/a.html', 'content' => 'ok'],
        ['path' => 'templates/sub/b.html', 'content' => 'ok'],
    ],
], true);

$prefixDenied = false;
try {
    McpProtocol::enforceTokenPolicy($policy, 'papihost_workspace_vfs_write_batch', [
        'files' => [
            ['path' => 'templates/a.html', 'content' => 'ok'],
            ['path' => 'secrets/private.txt', 'content' => 'blocked'],
        ],
    ], true);
} catch (McpException $e) {
    $prefixDenied = ($e->getErrorCode() === McpException::FORBIDDEN);
}
assertTrue($prefixDenied, 'allowed_vfs_prefixes must reject batch if any file is outside allowed prefixes');

// 7. Argument alias normalization maps items -> files and camelCase item options
$normalized = McpProtocol::normalizeArguments('papihost_workspace_vfs_write_batch', [
    'memberId' => 'ada-batch',
    'dryRun' => true,
    'items' => [
        ['path' => 'templates/a.html', 'content' => 'hi', 'ifMatch' => $indexSha, 'ttlSeconds' => 120],
    ],
]);
assertTrue($normalized['member_id'] === 'ada-batch' && $normalized['dry_run'] === true, 'Top-level aliases normalized');
assertTrue(isset($normalized['files'][0]['if_match']) && $normalized['files'][0]['ttl_seconds'] === 120, 'Per-file aliases normalized');

echo "PASS: vfs_write_batch_test.php (7/7 assertions groups passed)\n";
