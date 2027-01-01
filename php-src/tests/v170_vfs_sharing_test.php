<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit("Forbidden\n");
}

/**
 * PHP 8.1+ test suite for PapiHost v1.7.0:
 * - Incremental VFS sync feed with monotonic cursor, SHA-256 metadata & soft-delete tombstones
 * - Batch VFS stat & presign download/upload tools (1-50 entries, per-entry isolation)
 * - Server-side atomic VFS copy with quota, TTL, if_match, and dry_run
 * - Safe inline preview headers (PNG/JPEG/WEBP/PDF allowlist + sandbox CSP)
 * - Revocable HMAC share links (atomic max_downloads) & cross-member VFS prefix read grants
 *
 * Run: php php-src/tests/v170_vfs_sharing_test.php
 */

require_once __DIR__ . '/../bootstrap.php';

use PapiHost\Application;
use PapiHost\Cache\HttpFileResponder;
use PapiHost\McpException;
use PapiHost\McpProtocol;
use PapiHost\MemberManager;
use PapiHost\Security;
use PapiHost\WorkspaceManager;
use PapiHost\WorkspaceShareManager;

function assertV170(bool $cond, string $msg): void
{
    if (!$cond) {
        fwrite(STDERR, "FAIL: {$msg}\n");
        exit(1);
    }
}

$tmpDir = sys_get_temp_dir() . '/papihost_v170_test_' . bin2hex(random_bytes(4));
mkdir($tmpDir . '/data', 0750, true);
mkdir($tmpDir . '/backups', 0750, true);
mkdir($tmpDir . '/site', 0750, true);
mkdir($tmpDir . '/workspaces', 0750, true);

$config = [
    'api_key' => 'test_api_key_v170',
    'hmac_secret' => str_repeat('b', 64),
    'site_root' => $tmpDir . '/site',
    'data_dir' => $tmpDir . '/data',
    'backup_dir' => $tmpDir . '/backups',
    'workspaces_dir' => $tmpDir . '/workspaces',
    'read_only' => false,
    'workspaces' => [
        'max_vfs_entries' => 100,
        'max_batch_files' => 50,
        'max_single_file_bytes' => 1048576,
    ],
];

$security = new Security($config);
$members = new MemberManager($config);
$ws = new WorkspaceManager($security, $config);
$shares = new WorkspaceShareManager($security, $config);
$app = new Application();

$alice = $members->createMember(['id' => 'alice', 'name' => 'Alice', 'quota_mb' => 4]);
$bob = $members->createMember(['id' => 'bob', 'name' => 'Bob', 'quota_mb' => 4]);
$quota = (int) $alice['quota_bytes'];

// 1. Write sample files & verify incremental VFS sync feed + soft-delete tombstones
$ws->writeVfsFile('alice', 'docs/spec.txt', 'v1 spec', false, $quota);
$pngBytes = "\x89PNG\r\n\x1a\n" . str_repeat("\x00", 32);
$ws->writeVfsFile('alice', 'media/cover.png', base64_encode($pngBytes), true, $quota);
$ws->writeVfsFile('alice', 'private/secret.txt', 'do not share', false, $quota);

$feed1 = $ws->listVfsChanges('alice', ['since_cursor' => 'seq:0', 'limit' => 2]);
assertV170(count($feed1['changes']) === 2 && $feed1['has_more'] === true, 'Paginated changes page 1 should return 2 items with has_more=true');
$cursor1 = (string) $feed1['next_cursor'];

$feed2 = $ws->listVfsChanges('alice', ['since_cursor' => $cursor1, 'limit' => 10]);
assertV170(count($feed2['changes']) === 1 && $feed2['has_more'] === false, 'Paginated changes page 2 should return remaining item');
$cursor2 = (string) $feed2['next_cursor'];

$ws->deleteVfsPath('alice', 'docs/spec.txt', false, $quota);
$feed3 = $ws->listVfsChanges('alice', ['since_cursor' => $cursor2, 'include_deleted' => true]);
assertV170(count($feed3['changes']) === 1 && $feed3['changes'][0]['deleted'] === true && $feed3['changes'][0]['path'] === 'docs/spec.txt', 'Deleted file must emit a soft-delete tombstone');

$feedNoDel = $ws->listVfsChanges('alice', ['since_cursor' => $cursor2, 'include_deleted' => false]);
assertV170(count($feedNoDel['changes']) === 0, 'include_deleted=false must exclude tombstones');

// 2. Batch VFS stat & presign download/upload with per-entry isolation
$statBatch = $ws->statVfsFilesBatch('alice', ['media/cover.png', 'missing/none.txt']);
assertV170($statBatch['found_count'] === 1 && $statBatch['missing_count'] === 1, 'statVfsFilesBatch should isolate found and missing paths');

$dlBatch = $ws->presignVfsDownloadBatch('alice', [
    ['path' => 'media/cover.png', 'disposition' => 'inline'],
    ['path' => 'private/secret.txt', 'disposition' => 'inline'],
    ['path' => 'missing/file.png'],
]);
assertV170($dlBatch['ok_count'] === 2 && $dlBatch['error_count'] === 1, 'presignVfsDownloadBatch should succeed for 2 existing files and isolate 1 missing file');
assertV170($dlBatch['results'][0]['disposition'] === 'inline' && str_contains((string) $dlBatch['results'][0]['relative_url'], 'disp=inline'), 'PNG must allow safe inline disposition');
assertV170($dlBatch['results'][1]['disposition'] === 'attachment' && !str_contains((string) $dlBatch['results'][1]['relative_url'], 'disp=inline'), 'Non-allowlisted text file must fall back to attachment disposition');

$ulBatch = $ws->presignVfsUploadBatch('alice', [
    ['path' => 'media/new.jpg', 'max_bytes' => 65536],
    ['path' => 'media/evil.php'],
]);
assertV170($ulBatch['ok_count'] === 1 && $ulBatch['error_count'] === 1, 'presignVfsUploadBatch must allow safe media and reject blocked .php extension per-entry');

// 3. Atomic server-side VFS copy with dry_run, TTL, and if_match
$copyDry = $ws->copyVfsFile('alice', 'media/cover.png', 'media/cover-copy.png', $quota, ['dry_run' => true, 'ttl_seconds' => 600]);
assertV170($copyDry['dry_run'] === true && $copyDry['copied'] === false, 'copyVfsFile dry_run must not commit');

$copyCommit = $ws->copyVfsFile('alice', 'media/cover.png', 'media/cover-copy.png', $quota, ['ttl_seconds' => 600]);
assertV170($copyCommit['copied'] === true && $copyCommit['expires_at'] !== null, 'copyVfsFile must commit copy with TTL');

$copyBlockedPhp = false;
try {
    $ws->copyVfsFile('alice', 'media/cover.png', 'media/shell.php', $quota);
} catch (McpException $e) {
    $copyBlockedPhp = true;
}
assertV170($copyBlockedPhp, 'copyVfsFile must block disallowed executable destination extensions');

// 4. Safe inline preview headers via HttpFileResponder
$inlinePng = HttpFileResponder::prepareResponse($pngBytes, 'cover.png', 'image/png', [], 'inline');
assertV170(str_starts_with($inlinePng['headers']['Content-Disposition'], 'inline;'), 'PNG inline must emit inline Content-Disposition');
assertV170($inlinePng['headers']['Content-Security-Policy'] === "sandbox; default-src 'none'", 'Inline preview must include sandbox CSP');
assertV170($inlinePng['headers']['X-Content-Type-Options'] === 'nosniff', 'Inline preview must include nosniff');

$inlineHtml = HttpFileResponder::prepareResponse('<html><script>alert(1)</script></html>', 'x.html', 'text/html', [], 'inline');
assertV170(str_starts_with($inlineHtml['headers']['Content-Disposition'], 'attachment;'), 'HTML must always be forced to attachment even when inline requested');

// 5. Revocable HMAC share link with atomic max_downloads=1 and revocation
$linkRes = $shares->createShare('alice', [
    'path_or_prefix' => 'media/cover.png',
    'expires_in_seconds' => 300,
    'max_downloads' => 1,
    'disposition' => 'inline',
    'label' => 'Cover preview',
], $ws, $members, 'test');
$shareId = (string) $linkRes['share']['share_id'];
$relUrl = (string) $linkRes['share']['relative_url'];
parse_str((string) parse_url($relUrl, PHP_URL_QUERY), $q);

$v1 = $shares->verifyAndConsumeLinkShare('alice', 'media/cover.png', $q, true);
assertV170($v1['ok'] === true && ($v1['disposition'] ?? '') === 'inline', 'First download within max_downloads=1 must succeed');

$v2 = $shares->verifyAndConsumeLinkShare('alice', 'media/cover.png', $q, true);
assertV170($v2['ok'] === false && ($v2['reason'] ?? '') === 'download_limit_reached', 'Second download exceeding max_downloads=1 must be rejected');

$link2 = $shares->createShare('alice', ['path_or_prefix' => 'media/cover.png', 'expires_in_seconds' => 300], $ws, $members, 'test');
$shareId2 = (string) $link2['share']['share_id'];
parse_str((string) parse_url((string) $link2['share']['relative_url'], PHP_URL_QUERY), $q2);
$shares->revokeShare('alice', $shareId2);
$vRevoked = $shares->verifyAndConsumeLinkShare('alice', 'media/cover.png', $q2, true);
assertV170($vRevoked['ok'] === false && ($vRevoked['reason'] ?? '') === 'revoked', 'Revoked share link must be rejected immediately');

// 6. Scoped cross-member VFS prefix read grant
$grantRes = $shares->createShare('alice', [
    'path_or_prefix' => 'media',
    'target_member_id' => 'bob',
    'expires_in_seconds' => 3600,
    'label' => 'Media read-only',
], $ws, $members, 'test');
$grantId = (string) $grantRes['share']['share_id'];

$bobList = $app->dispatchAction('workspace.vfs.list', [
    'member_id' => 'bob',
    'owner_member_id' => 'alice',
    'prefix' => 'media',
], $security, $config);
assertV170($bobList['count'] >= 2, 'Bob should be able to list Alice granted media/ prefix');

$bobDeniedPrivate = false;
try {
    $app->dispatchAction('workspace.vfs.read', [
        'member_id' => 'bob',
        'owner_member_id' => 'alice',
        'path' => 'private/secret.txt',
    ], $security, $config);
} catch (McpException $e) {
    $bobDeniedPrivate = ($e->getErrorCode() === McpException::PERMISSION_DENIED);
}
assertV170($bobDeniedPrivate, 'Bob must be denied reading paths outside granted prefix');

$shares->revokeShare('alice', $grantId);
$bobDeniedAfterRevoke = false;
try {
    $app->dispatchAction('workspace.vfs.stat', [
        'member_id' => 'bob',
        'owner_member_id' => 'alice',
        'path' => 'media/cover.png',
    ], $security, $config);
} catch (McpException $e) {
    $bobDeniedAfterRevoke = ($e->getErrorCode() === McpException::PERMISSION_DENIED);
}
assertV170($bobDeniedAfterRevoke, 'Revoking cross-member grant must immediately deny access');

// 7. MCP protocol version & allowed_vfs_prefixes policy checks on new v1.7.0 tools
assertV170(McpProtocol::SERVER_VERSION === '1.7.0', 'McpProtocol::SERVER_VERSION must be 1.7.0');
$policyDenied = false;
try {
    McpProtocol::enforceTokenPolicy(
        ['capabilities' => ['vfs'], 'allowed_vfs_prefixes' => ['media/']],
        'papihost_workspace_vfs_copy',
        ['source_path' => 'media/cover.png', 'dest_path' => 'private/leak.png'],
        true
    );
} catch (McpException $e) {
    $policyDenied = ($e->getErrorCode() === McpException::FORBIDDEN);
}
assertV170($policyDenied, 'allowed_vfs_prefixes must enforce dest_path on vfs_copy');

echo "PASS: v170_vfs_sharing_test.php (7/7 assertion groups passed)\n";
