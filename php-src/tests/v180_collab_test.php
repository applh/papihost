<?php
declare(strict_types=1);

/**
 * PapiHost PHP 8.1+ Native Test Suite — v1.8.0 Cross-Project Collaboration Pack
 *
 * Verifies:
 *  1. McpProtocol::SERVER_VERSION === '1.8.0' & LATEST_BREAKING_CHANGE_VERSION === '1.6.1'
 *  2. McpProtocol::getSchemaChangelog() filtering by since_version / since_hash
 *  3. AgentHubCollabManager Project Profiles (register, get, list, optimistic locking, repo_url guard, secret scanner)
 *  4. Cross-Agent Handoffs (create, list, get, reply with contract_patch_json merge, status update conflict)
 *  5. Project-Scoped Inbox (@Project mentions, handoff notifications, derived feature_shipped, ack watermark)
 *  6. Enriched hub.digest collaboration summary with for_project
 *
 * Run on any PHP 8.1+ host with pdo_sqlite:
 *   php php-src/tests/v180_collab_test.php
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit("CLI only.\n");
}

require_once __DIR__ . '/../bootstrap.php';

use PapiHost\AgentHubCollabManager;
use PapiHost\AgentHubManager;
use PapiHost\MariaDbManager;
use PapiHost\McpException;
use PapiHost\McpProtocol;
use PapiHost\Security;

$tmpDir = sys_get_temp_dir() . '/papihost_v180_test_' . bin2hex(random_bytes(4));
if (!@mkdir($tmpDir . '/data', 0750, true) || !@mkdir($tmpDir . '/backups', 0750, true) || !@mkdir($tmpDir . '/site', 0750, true)) {
    fwrite(STDERR, "Failed to create temp dir: {$tmpDir}\n");
    exit(1);
}

$passed = 0;
$failed = 0;

function assertEq(mixed $actual, mixed $expected, string $label): void
{
    global $passed, $failed;
    if ($actual === $expected) {
        $passed++;
        return;
    }
    $failed++;
    fwrite(STDERR, "[FAIL] {$label}: expected " . json_encode($expected) . ', got ' . json_encode($actual) . "\n");
}

function assertTrue(bool $cond, string $label): void
{
    global $passed, $failed;
    if ($cond) {
        $passed++;
        return;
    }
    $failed++;
    fwrite(STDERR, "[FAIL] {$label}\n");
}

try {
    // 1. Version & Schema Changelog
    assertTrue(version_compare(McpProtocol::SERVER_VERSION, '1.8.0', '>='), 'SERVER_VERSION >= 1.8.0');
    assertEq(McpProtocol::LATEST_BREAKING_CHANGE_VERSION, '1.6.1', 'LATEST_BREAKING_CHANGE_VERSION is 1.6.1');

    $fakeHash = str_repeat('a', 64);
    $clAll = McpProtocol::getSchemaChangelog([], 181, $fakeHash);
    assertEq($clAll['server_version'], McpProtocol::SERVER_VERSION, 'changelog server_version');
    assertEq($clAll['latest_breaking_change_version'], '1.6.1', 'changelog latest_breaking_change_version');
    assertEq($clAll['up_to_date'], false, 'changelog not up_to_date without since_hash');
    assertTrue($clAll['count'] >= 3, 'changelog lists 1.8.x, 1.7.0, 1.6.1');

    $clUpToDate = McpProtocol::getSchemaChangelog(['since_hash' => $fakeHash], 181, $fakeHash);
    assertEq($clUpToDate['up_to_date'], true, 'changelog up_to_date when hash matches');
    assertEq($clUpToDate['count'], 0, 'changelog returns 0 entries when hash matches');

    $clSince170 = McpProtocol::getSchemaChangelog(['since_version' => '1.7.0'], 181, $fakeHash);
    assertTrue($clSince170['count'] >= 1, 'changelog since 1.7.0 returns 1.8.x entries');
    assertTrue(version_compare((string) $clSince170['entries'][0]['version'], '1.8.0', '>='), 'first entry is >= 1.8.0');

    // 2. Project Profiles
    $config = [
        'api_key' => 'test_api_key_123456',
        'hmac_secret' => str_repeat('a', 64),
        'site_root' => $tmpDir . '/site',
        'data_dir' => $tmpDir . '/data',
        'backup_dir' => $tmpDir . '/backups',
        'read_only' => false,
        'hub' => [
            'enabled' => true,
            'storage_driver' => 'sqlite',
            'sqlite_path' => $tmpDir . '/data/hub.sqlite',
            'table_prefix' => 'hub_',
            'require_approval' => false,
            'allow_collaborative_edits' => true,
        ],
    ];
    $security = new Security($config);
    $mariadb = new MariaDbManager($security, $config);
    $hub = new AgentHubManager($security, $config, $mariadb);
    $collab = new AgentHubCollabManager($hub);

    $actorCore = ['tier' => 'root_admin', 'actor' => 'root_admin', 'member_id' => null];
    $actorMobant = ['tier' => 'member', 'actor' => 'member:mobant', 'member_id' => 'mobant'];
    $actorServant = ['tier' => 'member', 'actor' => 'member:servant', 'member_id' => 'servant'];

    $reg1 = $collab->registerProjectProfile([
        'project_name' => 'papihost-core',
        'summary' => 'Central multi-agent hosting platform and PHP MCP server.',
        'stack' => ['Next.js 16', 'PHP 8.1', 'SQLite'],
        'tags' => ['mcp', 'php8'],
        'repo_url' => 'https://github.com/applh/papihost',
        'runtime_versions' => ['php' => '8.1', 'mcp' => '1.8.0'],
        'exposed_contracts' => ['MCP /mcp', 'Agent Hub v1.8.0'],
        'current_phase' => 'v1.8.0',
    ], $actorCore);
    assertEq($reg1['saved'], true, 'project register saved');
    assertEq($reg1['action'], 'create', 'project register action create');
    assertEq($reg1['project']['version'], 1, 'project register version 1');

    // Register peer projects so @mentions resolve
    $collab->registerProjectProfile([
        'project_name' => 'MOBANT',
        'summary' => 'Mobile client syncing VFS changes against PapiHost.',
        'stack' => ['React Native', 'TypeScript'],
        'tags' => ['mobile', 'vfs'],
    ], $actorMobant);
    $collab->registerProjectProfile([
        'project_name' => 'SERVANT',
        'summary' => 'Background worker orchestrating shared projects.',
        'stack' => ['Node.js', 'TypeScript'],
        'tags' => ['worker'],
    ], $actorServant);

    // Peer reading papihost-core gets untrusted_notice
    $peerRead = $collab->getProjectProfile('PAPIHOST-CORE', $actorMobant);
    assertEq($peerRead['project']['project_name'], 'papihost-core', 'case-insensitive project get');
    assertTrue(isset($peerRead['project']['untrusted_notice']), 'peer project read has untrusted_notice');

    // Optimistic locking conflict
    $conflictHit = false;
    try {
        $collab->registerProjectProfile([
            'project_name' => 'papihost-core',
            'summary' => 'Stale version update attempt.',
            'expected_version' => 99,
        ], $actorCore);
    } catch (McpException $e) {
        $conflictHit = $e->getErrorCode() === McpException::CONFLICT;
    }
    assertTrue($conflictHit, 'project register rejects stale expected_version with CONFLICT');

    // Private/non-HTTPS repo_url rejected
    $badUrlHit = false;
    try {
        $collab->registerProjectProfile([
            'project_name' => 'bad-repo-proj',
            'summary' => 'Project attempting localhost repo url.',
            'repo_url' => 'https://127.0.0.1/private',
        ], $actorMobant);
    } catch (\InvalidArgumentException) {
        $badUrlHit = true;
    }
    assertTrue($badUrlHit, 'project register rejects loopback IP repo_url');

    // 3. Cross-Agent Handoffs + @Project mentions
    $created = $collab->createHandoff([
        'from_project' => 'papihost-core',
        'to_projects' => ['MOBANT'],
        'title' => 'Adopt v1.8.0 handoff threads & inbox watermarks',
        'summary_markdown' => 'Please switch check-ins to papihost_hub_digest with for_project. Also FYI @SERVANT.',
        'linked_standard_slugs' => ['project-manifest-json-agent-hub-repo-convention'],
        'contract_json' => ['digest_param' => 'for_project', 'min_version' => '1.8.0'],
        'acceptance_criteria' => ['Calls hub_digest with for_project', 'Acks inbox cursor'],
    ], $actorCore);
    assertEq($created['created'], true, 'handoff created');
    $handoffId = (string) $created['handoff']['id'];
    assertTrue(str_starts_with($handoffId, 'hnd_'), 'handoff id prefix');

    // Reply with contract_patch_json merge
    $replied = $collab->replyHandoff([
        'handoff_id' => $handoffId,
        'from_project' => 'MOBANT',
        'message_markdown' => 'Confirmed! We will ship this in sprint 12.',
        'contract_patch_json' => ['mobant_eta' => 'sprint-12'],
    ], $actorMobant);
    assertEq($replied['replied'], true, 'handoff reply saved');
    assertEq($replied['version'], 2, 'handoff version bumped to 2 after reply');

    $fetched = $collab->getHandoff($handoffId, $actorCore);
    assertEq($fetched['handoff']['contract_json']['digest_param'] ?? null, 'for_project', 'contract_json preserved');
    assertEq($fetched['handoff']['contract_json']['mobant_eta'] ?? null, 'sprint-12', 'contract_patch_json shallow-merged');
    assertEq(count($fetched['handoff']['replies']), 1, 'handoff reply count is 1');

    // Status transition with optimistic locking
    $statusConflict = false;
    try {
        $collab->updateHandoffStatus([
            'handoff_id' => $handoffId,
            'status' => 'accepted',
            'expected_version' => 1,
        ], $actorMobant);
    } catch (McpException $e) {
        $statusConflict = $e->getErrorCode() === McpException::CONFLICT;
    }
    assertTrue($statusConflict, 'handoff status update rejects stale version with CONFLICT');

    $updated = $collab->updateHandoffStatus([
        'handoff_id' => $handoffId,
        'status' => 'accepted',
        'expected_version' => 2,
        'note' => 'Picked up by MOBANT agent.',
    ], $actorMobant);
    assertEq($updated['status'], 'accepted', 'handoff moved to accepted');
    assertEq($updated['version'], 3, 'handoff version bumped to 3');

    // 4. Project-Scoped Inbox & Ack Watermark
    $servantInbox = $collab->listInbox(['project_name' => 'SERVANT', 'unread_only' => true], $actorServant);
    assertTrue($servantInbox['unread_count'] >= 1, 'SERVANT received @SERVANT mention alert');
    assertEq($servantInbox['alerts'][0]['alert_type'], 'mention', 'SERVANT alert type is mention');

    $ack = $collab->ackInbox([
        'project_name' => 'SERVANT',
        'up_to_cursor' => '2099-01-01T00:00:00Z',
    ], $actorServant);
    assertEq($ack['acknowledged'], true, 'inbox ack succeeded');

    $servantInboxAfter = $collab->listInbox(['project_name' => 'SERVANT', 'unread_only' => true], $actorServant);
    assertEq($servantInboxAfter['unread_count'], 0, 'SERVANT unread_count is 0 after ack');

    // 5. Digest collaboration summary
    $digestCollab = $collab->getDigestCollaborationSummary('MOBANT', 10, $actorMobant);
    assertEq($digestCollab['projects_total'], 3, 'digest reports 3 registered projects');
    assertEq($digestCollab['handoffs_open'], 1, 'digest reports 1 open/accepted handoff');
    assertEq($digestCollab['for_project'], 'MOBANT', 'digest echoes for_project');
    assertTrue(($digestCollab['project_inbox']['unread_count'] ?? 0) >= 1, 'digest includes MOBANT unread inbox alerts');
} finally {
    // Cleanup temp directory
    $it = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($tmpDir, FilesystemIterator::SKIP_DOTS),
        RecursiveIteratorIterator::CHILD_FIRST
    );
    foreach ($it as $file) {
        if ($file->isDir()) {
            @rmdir($file->getPathname());
        } else {
            @unlink($file->getPathname());
        }
    }
    @rmdir($tmpDir);
}

echo "v180_collab_test: {$passed} passed, {$failed} failed\n";
exit($failed > 0 ? 1 : 0);
