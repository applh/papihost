<?php
declare(strict_types=1);

/**
 * Standalone PHP 8.1+ verification suite for PapiHost MCP Server v1.4.0.
 * Run on the target shared PHP host:
 *   php php-src/tests/mcp_v14_test.php
 */

require_once dirname(__DIR__) . '/bootstrap.php';

use PapiHost\Application;
use PapiHost\KvStoreManager;
use PapiHost\MailService;
use PapiHost\McpException;
use PapiHost\McpProtocol;
use PapiHost\McpServer;
use PapiHost\MemberManager;
use PapiHost\ScheduleManager;
use PapiHost\Security;
use PapiHost\WorkspaceManager;

$passed = 0;
$failed = 0;

function assertTrue(bool $cond, string $label): void
{
    global $passed, $failed;
    if ($cond) {
        $passed++;
        echo "[PASS] {$label}\n";
    } else {
        $failed++;
        fwrite(STDERR, "[FAIL] {$label}\n");
    }
}

$tmpRoot = sys_get_temp_dir() . '/papihost_mcp_v14_' . bin2hex(random_bytes(5));
@mkdir($tmpRoot . '/site', 0750, true);
@mkdir($tmpRoot . '/data', 0750, true);
@mkdir($tmpRoot . '/backups', 0750, true);
@mkdir($tmpRoot . '/workspaces', 0750, true);

$config = [
    'api_key' => 'test_api_key_0123456789abcdef',
    'hmac_secret' => 'test_hmac_secret_0123456789abcdef',
    'site_root' => $tmpRoot . '/site',
    'data_dir' => $tmpRoot . '/data',
    'backup_dir' => $tmpRoot . '/backups',
    'workspaces_dir' => $tmpRoot . '/workspaces',
    'read_only' => false,
    'allow_db_writes' => true,
    'mcp' => ['enabled' => true, 'token' => 'test_root_mcp_token_0123456789'],
    'mail' => ['enabled' => true, 'from' => 'noreply@example.com', 'rate_limit_per_hour' => 50],
];

$security = new Security($config);
$members = new MemberManager($security, $config);
$ws = new WorkspaceManager($security, $config);
$kv = new KvStoreManager($security, $config);
$schedules = new ScheduleManager($security, $config);
$mail = new MailService($config);
$server = new McpServer();
$app = new Application();

// 1. Discovery & protocol helpers
$manifest = McpProtocol::buildWellKnownManifest('https://host.example.com');
assertTrue(($manifest['server']['version'] ?? '') === '1.4.0', 'Well-known manifest reports version 1.4.0');
assertTrue(($manifest['protocol_version'] ?? '') === '2025-03-26', 'Well-known manifest reports 2025-03-26');

$norm = McpProtocol::normalizeArguments('papihost_workspace_db_batch', ['dbName' => 'app_main', 'autoCreate' => true, 'dryRun' => true]);
assertTrue(($norm['db_name'] ?? '') === 'app_main' && $norm['auto_create'] === true && $norm['dry_run'] === true, 'camelCase argument normalization works');

// 2. Member + Scoped Token Policy
$createdMember = $members->createMember(['id' => 'ada-dev', 'email' => 'ada@example.com', 'name' => 'Ada Dev'], $ws);
assertTrue(($createdMember['id'] ?? '') === 'ada-dev', 'Member workspace provisioned');

$tok = $members->createToken([
    'scope' => 'member',
    'member_id' => 'ada-dev',
    'allow_email' => true,
    'label' => 'Staging Bot',
    'policy' => [
        'tenant' => 'fraise-staging',
        'allowed_db_prefixes' => ['staging_'],
        'allowed_vfs_prefixes' => ['staging/'],
        'allowed_kv_prefixes' => ['rl:'],
        'email_sandbox' => true,
    ],
], 'root_admin');
assertTrue(isset($tok['policy']['tenant']) && $tok['policy']['tenant'] === 'fraise-staging', 'Scoped token policy persisted');

$auth = $members->authenticateMcpToken((string) $tok['token']);
assertTrue($auth['ok'] === true && ($auth['policy']['email_sandbox'] ?? false) === true, 'Token auth restores scoped policy');

// 3. SQLite batch atomicity + read_only + info + backup to VFS
$batchDry = $ws->batchDatabase('ada-dev', 'staging_app', [
    ['sql' => 'CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL)'],
    ['sql' => 'INSERT INTO items (name) VALUES (?)', 'params' => ['alpha']],
], true, true, false, 26214400);
assertTrue(($batchDry['dry_run'] ?? false) === true, 'SQLite batch dry_run succeeds without mutating');

$batchOk = $ws->batchDatabase('ada-dev', 'staging_app', [
    ['sql' => 'CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL)'],
    ['sql' => 'INSERT INTO items (name) VALUES (?)', 'params' => ['alpha']],
    ['sql' => 'SELECT COUNT(*) AS c FROM items'],
], true, false, false, 26214400);
assertTrue(($batchOk['committed'] ?? false) === true && (int) ($batchOk['results'][2]['rows'][0]['c'] ?? 0) === 1, 'SQLite batch auto_create & commit work');

$roBlocked = false;
try {
    $ws->queryDatabaseReadOnly('ada-dev', 'staging_app', 'INSERT INTO items (name) VALUES (?)', ['beta'], 100, 26214400);
} catch (McpException $e) {
    $roBlocked = $e->errorCode() === McpException::FORBIDDEN;
}
assertTrue($roBlocked, 'queryDatabaseReadOnly blocks writes with FORBIDDEN');

$info = $ws->getDatabaseInfo('ada-dev', 'staging_app');
assertTrue(($info['table_count'] ?? 0) >= 1 && array_key_exists('fts5_supported', $info), 'SQLite getDatabaseInfo reports tables and FTS5');

$backup = $ws->backupDatabaseToVfs('ada-dev', 'staging_app', 'staging/backup.sqlite', false, 26214400);
assertTrue(($backup['size_bytes'] ?? 0) > 0 && strlen((string) ($backup['sha256'] ?? '')) === 64, 'SQLite backup_to_vfs writes snapshot with SHA-256');

// 4. VFS sidecar ETag + if_match + move + search + presign
$w1 = $ws->writeVfsFile('ada-dev', 'staging/notes.txt', "hello v1.4\nsecond line", false, 26214400, ['ttl_seconds' => 3600]);
$sha1 = (string) ($w1['sha256'] ?? '');
assertTrue(strlen($sha1) === 64 && $w1['expires_at'] !== null, 'VFS write stores SHA-256 and TTL');

$etagConflict = false;
try {
    $ws->writeVfsFile('ada-dev', 'staging/notes.txt', 'conflict', false, 26214400, ['if_match' => str_repeat('0', 64)]);
} catch (McpException $e) {
    $etagConflict = $e->errorCode() === McpException::CONFLICT;
}
assertTrue($etagConflict, 'VFS write rejects stale if_match ETag with CONFLICT');

$search = $ws->searchVfsFiles('ada-dev', 'hello v1.4', 'staging');
assertTrue(($search['count'] ?? 0) === 1, 'VFS search finds matching line');

$presigned = $ws->presignVfsDownload('ada-dev', 'staging/notes.txt', 300);
assertTrue(str_contains((string) ($presigned['relative_url'] ?? ''), 'sig='), 'VFS presign generates HMAC download URL');

// 5. KV store atomic incr + TTL
$kv->set('ada-dev', 'rl:cfg', ['limit' => 5], 600);
$inc1 = $kv->incr('ada-dev', 'rl:req', 1, 60, 'fixed');
$inc2 = $kv->incr('ada-dev', 'rl:req', 2, 60, 'fixed');
assertTrue(($inc1['value'] ?? 0) === 1 && ($inc2['value'] ?? 0) === 3, 'KV atomic incr accumulates accurately');

// 6. Email sandbox + idempotency + masked logs
$e1 = $mail->sendEmail([
    'to' => 'user@example.com',
    'subject' => 'Test v1.4',
    'text' => 'Hello sandbox',
    'idempotency_key' => 'idem-1',
    'sandbox' => true,
], 'php-mcp-member:ada-dev', $ws, 'ada-dev', $auth['policy']);
$e2 = $mail->sendEmail([
    'to' => 'user@example.com',
    'subject' => 'Test v1.4',
    'text' => 'Hello sandbox',
    'idempotency_key' => 'idem-1',
    'sandbox' => true,
], 'php-mcp-member:ada-dev', $ws, 'ada-dev', $auth['policy']);
assertTrue(($e1['status'] ?? '') === 'sandbox' && ($e2['deduplicated'] ?? false) === true && $e1['id'] === $e2['id'], 'Email sandbox & idempotency deduplication work');

$masked = $mail->listMaskedLogs('member:ada-dev', 10);
assertTrue(($masked['count'] ?? 0) >= 1 && ($masked['logs'][0]['masked_recipients'][0] ?? '') === 'u***@example.com', 'Email masked logs hide recipient PII');

// 7. Schedule outbound SSRF protection
$ssrfBlocked = false;
try {
    $schedules->validateOutboundHttpsUrl('https://127.0.0.1/hook');
} catch (McpException $e) {
    $ssrfBlocked = $e->errorCode() === McpException::FORBIDDEN;
}
assertTrue($ssrfBlocked, 'ScheduleManager blocks loopback SSRF webhook URLs');

// 8. MCP JSON-RPC tools/list + resources/templates/list + whoami
$ctx = [
    'tier' => 'member',
    'actor' => 'php-mcp-member:ada-dev',
    'scope' => ['kind' => 'member', 'member_id' => 'ada-dev', 'allow_email' => true],
    'policy' => $auth['policy'],
];
$init = $server->handleJsonRpc(['jsonrpc' => '2.0', 'id' => 1, 'method' => 'initialize', 'params' => ['protocolVersion' => '2025-03-26']], $ctx, $security, $config, $app);
assertTrue(($init['result']['serverInfo']['version'] ?? '') === '1.4.0', 'MCP initialize returns version 1.4.0');

$tpl = $server->handleJsonRpc(['jsonrpc' => '2.0', 'id' => 2, 'method' => 'resources/templates/list', 'params' => []], $ctx, $security, $config, $app);
assertTrue(count($tpl['result']['resourceTemplates'] ?? []) === 2, 'MCP resources/templates/list returns 2 templates');

$whoami = $server->handleJsonRpc(['jsonrpc' => '2.0', 'id' => 3, 'method' => 'tools/call', 'params' => ['name' => 'papihost_whoami', 'arguments' => []]], $ctx, $security, $config, $app);
assertTrue(($whoami['result']['structuredContent']['ok'] ?? false) === true && ($whoami['result']['structuredContent']['policy']['tenant'] ?? '') === 'fraise-staging', 'papihost_whoami returns structuredContent with token policy');

echo "\nTotal: {$passed} passed, {$failed} failed.\n";
exit($failed > 0 ? 1 : 0);
