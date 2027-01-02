<?php
declare(strict_types=1);

/**
 * PapiHost PHP 8.1+ Native Test Suite — v1.8.1 Release Integration Tests
 *
 * Covers all 5 agreed v1.8.1 features + the member-token `id` scoping bugfix:
 *  1. feat_946ac776b4856e57 — Allowlisted read-only GitHub public repo reader
 *     (SafeHttpClient allowlist, ETag 304 cache, manifest/tree/file/readme, SHA-256 verification, redaction, github_read gate)
 *  2. feat_dabc4a9d5d31e507 — Project Doc Index & hash-pinned contract artifacts via cross-member share grants
 *  3. feat_bfc826c1b0e5e81f — Redacted CI status ingest (fail-closed 503, 413 16 KB cap, ci_ingest blocked from /mcp,
 *     ##[error] centering, Post job cleanup. stripping, secret scanning exclusion, retention pruning)
 *  4. feat_4510a67e74588f4c — Per-project vote & endorsement attribution (project_key + allowed_projects policy)
 *  5. feat_83b81139a3e07092 — sync_capabilities in mcp://quotas + metadata-only share_granted/share_revoked alerts
 *  6. Member-token `id` scoping bugfix (papihost_features_get(id: "feat_...") succeeds on member token)
 *
 * Run on any PHP 8.1+ host with pdo_sqlite and zip:
 *   php php-src/tests/v181_integration_test.php
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit("CLI only.\n");
}

require_once __DIR__ . '/../bootstrap.php';

use PapiHost\AgentHubCollabManager;
use PapiHost\AgentHubManager;
use PapiHost\Application;
use PapiHost\CiStatusManager;
use PapiHost\Core\SafeHttpClient;
use PapiHost\FrontController;
use PapiHost\GitHubRepoReader;
use PapiHost\MariaDbManager;
use PapiHost\McpException;
use PapiHost\McpProtocol;
use PapiHost\McpServer;
use PapiHost\MemberManager;
use PapiHost\Security;
use PapiHost\WorkspaceManager;
use PapiHost\WorkspaceShareManager;

$tmpDir = sys_get_temp_dir() . '/papihost_v181_test_' . bin2hex(random_bytes(4));
foreach (['/data', '/backups', '/site', '/workspaces'] as $sub) {
    if (!@mkdir($tmpDir . $sub, 0750, true)) {
        fwrite(STDERR, "Failed to create temp dir: {$tmpDir}{$sub}\n");
        exit(1);
    }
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

function invokePrivate(object $obj, string $method, array $args): mixed
{
    $ref = new \ReflectionMethod($obj, $method);
    $ref->setAccessible(true);
    return $ref->invokeArgs($obj, $args);
}

try {
    // 1. Version, capabilities, and changelog
    assertEq(McpProtocol::SERVER_VERSION, '1.8.1', 'SERVER_VERSION is 1.8.1');
    $sanitizedPolicy = McpProtocol::sanitizePolicy([
        'capabilities' => ['hub', 'github_read', 'invalid_cap'],
        'allowed_projects' => ['MOBANT', 'SERVANT'],
    ]);
    assertEq($sanitizedPolicy['capabilities'], ['hub', 'github_read'], 'github_read capability accepted');
    assertEq($sanitizedPolicy['allowed_projects'], ['mobant', 'servant'], 'allowed_projects sanitized lowercase');

    // Enforce github_read gate (must NOT map papihost_github_read_file to files)
    $deniedGithub = false;
    try {
        McpProtocol::enforceTokenPolicy(['capabilities' => ['hub', 'files']], 'papihost_github_read_file', ['owner' => 'o', 'repo' => 'r', 'path' => 'README.md'], false);
    } catch (McpException $e) {
        $deniedGithub = $e->getErrorCode() === McpException::FORBIDDEN;
    }
    assertTrue($deniedGithub, 'github_read capability gate blocks papihost_github_read_file even if files is granted');

    // Allowed when github_read is present
    McpProtocol::enforceTokenPolicy(['capabilities' => ['github_read']], 'papihost_github_read_file', ['owner' => 'o', 'repo' => 'r', 'path' => 'README.md'], false);
    assertTrue(true, 'github_read capability permits papihost_github_read_file');

    $changelog = McpProtocol::getSchemaChangelog(['since_version' => '1.8.0'], 181, str_repeat('b', 64));
    assertEq($changelog['count'], 1, 'changelog since 1.8.0 returns 1.8.1');
    assertEq($changelog['entries'][0]['version'], '1.8.1', 'changelog entry is 1.8.1');
    assertEq(count($changelog['entries'][0]['added_tools']), 9, '1.8.1 adds 9 MCP tools');

    // 2. SafeHttpClient allowlist & GitHubRepoReader ETag/SHA-256/redaction
    $blockedHost = false;
    try {
        $client = new SafeHttpClient(static fn(string $u, array $h, int $t, int $m): array => ['status' => 200, 'headers' => [], 'body' => 'ok']);
        $client->get('https://evil.example.com/secret', ['api.github.com']);
    } catch (\Throwable) {
        $blockedHost = true;
    }
    assertTrue($blockedHost, 'SafeHttpClient rejects non-allowlisted host');

    $config = [
        'api_key' => 'test_api_key_v181',
        'hmac_secret' => str_repeat('c', 64),
        'site_root' => $tmpDir . '/site',
        'data_dir' => $tmpDir . '/data',
        'backup_dir' => $tmpDir . '/backups',
        'workspaces_dir' => $tmpDir . '/workspaces',
        'read_only' => false,
        'mcp' => [
            'enabled' => true,
            'token' => 'ph_mcp_test_root_token_v181_1234567890abcdef',
            'tokens' => [],
        ],
        'hub' => [
            'enabled' => true,
            'storage_driver' => 'sqlite',
            'sqlite_path' => $tmpDir . '/data/hub.sqlite',
            'table_prefix' => 'hub_',
            'require_approval' => false,
            'allow_collaborative_edits' => true,
            'github_reader_enabled' => true,
            'github_cache_ttl_sec' => 1,
            'github_allowed_repos' => [],
            'ci_ingest_token' => '',
            'ci_max_runs_per_project' => 3,
            'ci_retention_days' => 30,
        ],
    ];

    $docContent = "line 1 hello\nline 2 token=ghp_123456789012345678901234567890123456\nline 3 end\n";
    $docSha = hash('sha256', $docContent);
    $manifestBody = json_encode([
        'project' => 'demo-repo',
        'docs_index' => [
            ['path' => 'docs/spec.md', 'sha256' => $docSha],
        ],
    ], JSON_UNESCAPED_SLASHES);

    $calls = 0;
    $mockTransport = static function (string $url, array $headers, int $timeout, int $maxBytes) use (&$calls, $manifestBody, $docContent): array {
        $calls++;
        if (str_contains($url, 'project-manifest.json')) {
            if (($headers['If-None-Match'] ?? '') === '"etag-manifest-1"') {
                return ['status' => 304, 'headers' => ['etag' => '"etag-manifest-1"'], 'body' => ''];
            }
            return ['status' => 200, 'headers' => ['etag' => '"etag-manifest-1"'], 'body' => (string) $manifestBody];
        }
        if (str_contains($url, 'docs/spec.md')) {
            return ['status' => 200, 'headers' => ['etag' => '"etag-doc-1"'], 'body' => $docContent];
        }
        if (str_contains($url, '/git/trees/')) {
            return [
                'status' => 200,
                'headers' => ['etag' => '"etag-tree-1"'],
                'body' => (string) json_encode([
                    'sha' => 'abc123',
                    'truncated' => false,
                    'tree' => [
                        ['path' => 'README.md', 'type' => 'blob', 'size' => 42, 'sha' => '111'],
                        ['path' => 'docs/spec.md', 'type' => 'blob', 'size' => strlen($docContent), 'sha' => '222'],
                    ],
                ]),
            ];
        }
        if (str_contains($url, '/readme')) {
            return [
                'status' => 200,
                'headers' => ['etag' => '"etag-readme-1"'],
                'body' => (string) json_encode([
                    'name' => 'README.md',
                    'path' => 'README.md',
                    'encoding' => 'base64',
                    'content' => base64_encode("# Demo\nWelcome!"),
                ]),
            ];
        }
        return ['status' => 404, 'headers' => [], 'body' => '{"message":"Not Found"}'];
    };

    $gh = new GitHubRepoReader($config, $mockTransport);
    $m1 = $gh->getManifest(['owner' => 'applh', 'repo' => 'demo-repo', 'ref' => 'main']);
    assertEq($m1['manifest']['project'], 'demo-repo', 'GitHub manifest parsed');
    assertTrue(isset($m1['untrusted_notice']), 'GitHub manifest includes untrusted_notice');
    assertEq($calls, 1, 'First manifest call hits network');

    $m2 = $gh->getManifest(['owner' => 'applh', 'repo' => 'demo-repo', 'ref' => 'main']);
    assertEq($m2['cache_status'], 'hit', 'Second manifest call hits fresh SQLite cache');
    assertEq($calls, 1, 'Cached manifest avoids second network call');

    $fileRes = $gh->readFile([
        'owner' => 'applh',
        'repo' => 'demo-repo',
        'ref' => 'main',
        'path' => 'docs/spec.md',
        'start_line' => 1,
        'max_lines' => 2,
        'verify_manifest_sha256' => true,
    ]);
    assertEq($fileRes['sha256'], $docSha, 'GitHub file returns raw SHA-256');
    assertEq($fileRes['manifest_sha256_verified'], true, 'GitHub file verified against manifest docs_index');
    assertTrue(!str_contains($fileRes['content'], 'ghp_1234567890'), 'GitHub file redacts ghp_ secrets');
    assertEq($fileRes['returned_lines'], 2, 'GitHub file respects max_lines slicing');

    $treeRes = $gh->listTree(['owner' => 'applh', 'repo' => 'demo-repo', 'ref' => 'main', 'path_prefix' => 'docs/']);
    assertEq($treeRes['count'], 1, 'GitHub tree filters by path_prefix');

    $readmeRes = $gh->getReadme(['owner' => 'applh', 'repo' => 'demo-repo', 'ref' => 'main']);
    assertTrue(str_contains($readmeRes['content'], '# Demo'), 'GitHub readme decodes base64 content');

    // 3. Per-project vote & endorsement attribution + allowed_projects enforcement
    $security = new Security($config);
    $mariadb = new MariaDbManager($security, $config);
    $hub = new AgentHubManager($security, $config, $mariadb);
    $collab = new AgentHubCollabManager($hub);
    $workspaces = new WorkspaceManager($security, $config);
    $shares = new WorkspaceShareManager($security, $config);
    $members = new MemberManager($security, $config, $workspaces);

    $sharedAdmin = ['tier' => 'root_admin', 'actor' => 'root_admin', 'member_id' => null, 'policy' => null];
    $pub = $hub->publishStandard([
        'slug' => 'strict-v181-standard',
        'title' => 'Strict v1.8.1 Standard',
        'category' => 'security',
        'severity' => 'must',
        'summary' => 'Verifies per-project endorsement attribution on shared tokens.',
        'content_markdown' => 'Always attribute endorsements per project_key.',
        'trust_level' => 'verified',
    ], $sharedAdmin);
    assertEq($pub['standard']['slug'], 'strict-v181-standard', 'standard published');

    // Same actor endorses under two distinct projects -> both preserved!
    $hub->endorseStandard(['slug' => 'strict-v181-standard', 'kind' => 'adopted', 'project_name' => 'MOBANT', 'note' => 'Mobant adopted'], $sharedAdmin);
    $hub->endorseStandard(['slug' => 'strict-v181-standard', 'kind' => 'adopted', 'project_name' => 'SERVANT', 'note' => 'Servant adopted'], $sharedAdmin);
    $stdDetail = $hub->getStandard('strict-v181-standard', false, $sharedAdmin);
    assertEq($stdDetail['standard']['adopted_count'], 2, 'Two distinct projects on same actor yield adopted_count = 2');
    assertEq(count($stdDetail['standard']['projects_adopted']), 2, 'projects_adopted lists both projects');

    // Enforce allowed_projects token policy
    $restrictedActor = [
        'tier' => 'member',
        'actor' => 'member:proj-mobant',
        'member_id' => 'proj-mobant',
        'policy' => ['allowed_projects' => ['mobant']],
    ];
    $blockedProject = false;
    try {
        $hub->endorseStandard(['slug' => 'strict-v181-standard', 'kind' => 'adopted', 'project_name' => 'SERVANT'], $restrictedActor);
    } catch (McpException $e) {
        $blockedProject = $e->getErrorCode() === McpException::FORBIDDEN;
    }
    assertTrue($blockedProject, 'allowed_projects policy blocks endorsing under unauthorized project');

    // Feature votes per project on shared actor
    $feat = $hub->createFeatureRequest([
        'title' => 'Per-project attribution check',
        'problem_statement' => 'Shared tokens must not collapse votes from different projects.',
        'use_case_project' => 'MOBANT',
    ], $sharedAdmin);
    $featId = $feat['feature']['id'];
    $hub->voteFeatureRequest(['id' => $featId, 'project_name' => 'SERVANT', 'use_case_note' => 'Servant needs this'], $sharedAdmin);
    $featDetail = $hub->getFeatureRequest($featId);
    assertEq($featDetail['feature']['votes_count'], 2, 'Feature votes preserved per project on shared actor');
    assertEq(count($featDetail['feature']['voting_projects']), 2, 'voting_projects lists both projects');

    // 4. Project Doc Index & cross-member share grant + share inbox alerts
    $members->createMember(['id' => 'proj-mobant', 'name' => 'MOBANT', 'email' => 'mobant@example.invalid']);
    $members->createMember(['id' => 'proj-servant', 'name' => 'SERVANT', 'email' => 'servant@example.invalid']);
    $collab->registerProjectProfile([
        'project_name' => 'SERVANT',
        'summary' => 'Peer project receiving share alerts.',
    ], ['tier' => 'member', 'actor' => 'member:proj-servant', 'member_id' => 'proj-servant']);

    $workspaces->writeVfsFile('proj-mobant', 'contracts/api-v1.md', "# API v1\nContract payload.", false, null, null);
    $mobantActor = ['tier' => 'member', 'actor' => 'member:proj-mobant', 'member_id' => 'proj-mobant'];
    $servantActor = ['tier' => 'member', 'actor' => 'member:proj-servant', 'member_id' => 'proj-servant'];

    $docPub = $collab->publishProjectDoc([
        'project_name' => 'MOBANT',
        'doc_type' => 'contract',
        'logical_path' => 'contracts/api-v1.md',
        'vfs_path' => 'contracts/api-v1.md',
        'title' => 'MOBANT API Contract v1',
        'visibility' => 'member_grant',
    ], $mobantActor, $workspaces, $config);
    assertEq($docPub['published'], true, 'project doc published');
    $docId = $docPub['doc']['id'];

    // Peer without share grant is denied
    $deniedDoc = false;
    try {
        $collab->getProjectDoc(['doc_id' => $docId], $servantActor, $workspaces, $shares);
    } catch (McpException $e) {
        $deniedDoc = $e->getErrorCode() === McpException::FORBIDDEN;
    }
    assertTrue($deniedDoc, 'member_grant project doc denied without WorkspaceShareManager grant');

    // Create cross-member share grant + emit share_granted inbox alert
    $grant = $shares->createShare('proj-mobant', [
        'mode' => 'member_grant',
        'path_or_prefix' => 'contracts/',
        'target_member_id' => 'proj-servant',
        'expires_in_seconds' => 3600,
    ]);
    $emittedGrant = $collab->emitShareAlert('share_granted', $grant['share'], $mobantActor);
    assertTrue($emittedGrant >= 1, 'share_granted inbox alert emitted');

    // Peer can now read the hash-pinned doc
    $docRead = $collab->getProjectDoc(['doc_id' => $docId], $servantActor, $workspaces, $shares);
    assertEq($docRead['sha256_verified'], true, 'peer reads hash-pinned project doc with valid grant');
    assertTrue(str_contains((string) $docRead['content'], 'Contract payload.'), 'doc content matches VFS');

    // Verify metadata-only share_granted alert in SERVANT inbox (zero signed URLs/tokens)
    $inbox = $collab->listInbox(['project_name' => 'SERVANT', 'unread_only' => true], $servantActor);
    $shareAlerts = array_values(array_filter($inbox['alerts'], static fn(array $a): bool => ($a['type'] ?? '') === 'share_granted'));
    assertTrue(count($shareAlerts) >= 1, 'SERVANT inbox contains share_granted alert');
    assertEq($shareAlerts[0]['metadata']['owner_member_id'], 'proj-mobant', 'share alert carries owner_member_id metadata');
    assertTrue(!isset($shareAlerts[0]['metadata']['token']) && !isset($shareAlerts[0]['metadata']['url']), 'share alert contains no token or signed URL');

    // 5. Redacted CI Status Ingest (fail-closed 503, 413 cap, ci_ingest blocked from /mcp, centering & retention)
    $auth503 = $security->authenticateCiIngestRequest('ph_ci_anything');
    assertEq($auth503['status'], 503, 'CI ingest fails closed with 503 when no token configured');

    $ciToken = $members->createToken([
        'scope' => 'ci_ingest',
        'label' => 'GitHub Actions CI',
    ]);
    assertEq($ciToken['scope'], 'ci_ingest', 'ci_ingest token minted');
    $rawCiToken = $ciToken['token'];

    // ci_ingest token MUST be blocked on /mcp
    $mcpBlocked = $members->authenticateMcpToken($rawCiToken);
    assertEq($mcpBlocked['ok'], false, 'ci_ingest token rejected on /mcp');
    assertEq($mcpBlocked['status'], 403, 'ci_ingest token returns 403 on /mcp');

    // ci_ingest token accepted by authenticateCiIngestRequest
    $ciAuthOk = $security->authenticateCiIngestRequest($rawCiToken);
    assertEq($ciAuthOk['ok'], true, 'ci_ingest token accepted on /ci/ingest');

    // FrontController 413 byte-cap check (post-read > 16 KB)
    $fc = new FrontController();
    $oversizedResp = $fc->prepareCiIngestResponse($config, $rawCiToken, str_repeat('x', 17000), null);
    assertEq($oversizedResp['status'], 413, 'CI ingest enforces 16 KB post-read 413 cap');

    // Secret scanning rejection & error tail centering/redaction & retention pruning (max 3)
    $ci = new CiStatusManager($hub, $config);
    $rejectedSecretAlert = false;
    try {
        $ci->ingest([
            'project' => 'papihost-core',
            'status' => 'failed',
            'secret_scanning_alerts' => [['rule' => 'aws']],
        ]);
    } catch (\InvalidArgumentException) {
        $rejectedSecretAlert = true;
    }
    assertTrue($rejectedSecretAlert, 'CI ingest unconditionally rejects secret_scanning_alerts');

    $ingested = $ci->ingest([
        'project' => 'papihost-core',
        'branch' => 'main',
        'commit_sha' => 'abcdef1',
        'workflow' => 'CI',
        'status' => 'failed',
        'tests_passed' => 10,
        'tests_failed' => 1,
        'failing_tests' => ['testAuth'],
        'short_redacted_error_tail' => "setup ok\n##[error]Assertion failed with token ph_mcp_0123456789abcdef0123456789abcdef0123456789abcdef\nPost job cleanup.\nCleaning up orphan processes",
    ]);
    $tail = (string) $ingested['run']['short_redacted_error_tail'];
    assertTrue(str_contains($tail, '##[error]'), 'CI error tail preserves ##[error]');
    assertTrue(!str_contains($tail, 'Post job cleanup.'), 'CI error tail strips Post job cleanup.');
    assertTrue(!str_contains($tail, 'ph_mcp_012345'), 'CI error tail redacts ph_mcp_ tokens');

    // Retention cap = 3 per project
    for ($i = 0; $i < 4; $i++) {
        $ci->ingest(['project' => 'papihost-core', 'status' => 'passed', 'workflow' => 'run-' . $i]);
    }
    $ciList = $ci->listRuns(['project' => 'papihost-core', 'limit' => 20]);
    assertEq($ciList['count'], 3, 'CI ingest enforces bounded per-project retention cap');

    // 6. Member-token `id` bugfix & sync_capabilities in mcp://quotas
    $mcpServer = new McpServer();
    $app = new Application();
    $memberCtx = [
        'tier' => 'member',
        'actor' => 'member:proj-mobant',
        'scope' => ['kind' => 'member', 'member_id' => 'proj-mobant', 'allow_email' => false],
        'policy' => null,
    ];
    $featRpc = invokePrivate($mcpServer, 'handleJsonRpc', [[
        'jsonrpc' => '2.0',
        'id' => 1,
        'method' => 'tools/call',
        'params' => [
            'name' => 'papihost_features_get',
            'arguments' => ['id' => $featId],
        ],
    ], $memberCtx, $security, $config, $app]);
    assertEq($featRpc['result']['isError'], false, 'Member token can call papihost_features_get(id: feat_...) without member_id collision');

    $quotasRpc = invokePrivate($mcpServer, 'handleJsonRpc', [[
        'jsonrpc' => '2.0',
        'id' => 2,
        'method' => 'resources/read',
        'params' => ['uri' => 'mcp://quotas'],
    ], $memberCtx, $security, $config, $app]);
    $quotasJson = json_decode((string) ($quotasRpc['result']['contents'][0]['text'] ?? '{}'), true);
    assertEq($quotasJson['sync_capabilities']['storage_engine'] ?? null, 'zip_vfs', 'mcp://quotas exposes sync_capabilities.storage_engine');
    assertEq($quotasJson['sync_capabilities']['delta_changes'] ?? null, true, 'mcp://quotas exposes sync_capabilities.delta_changes');
    assertEq($quotasJson['sync_capabilities']['content_addressed_dedup'] ?? null, false, 'mcp://quotas exposes sync_capabilities.content_addressed_dedup');

    echo sprintf("v1.8.1 PHP integration test complete: %d passed, %d failed\n", $passed, $failed);
    exit($failed > 0 ? 1 : 0);
} finally {
    // Cleanup temp directory
    $it = new \RecursiveIteratorIterator(
        new \RecursiveDirectoryIterator($tmpDir, \FilesystemIterator::SKIP_DOTS),
        \RecursiveIteratorIterator::CHILD_FIRST
    );
    foreach ($it as $fileInfo) {
        if ($fileInfo->isDir()) {
            @rmdir($fileInfo->getPathname());
        } else {
            @unlink($fileInfo->getPathname());
        }
    }
    @rmdir($tmpDir);
}
