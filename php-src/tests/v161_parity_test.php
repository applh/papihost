<?php
declare(strict_types=1);

/**
 * PHP 8.1+ parity & regression test suite for v1.6.1 Agent Hub features:
 *  1. Strict unknown-argument validation & deterministic tools_schema_hash (feat_25811bda90459e47)
 *  2. Workspace upload limits in mcp://quotas & consistent optional member_id (feat_065fa7294d915211)
 *
 * Run: php php-src/tests/v161_parity_test.php
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit;
}

require_once __DIR__ . '/../bootstrap.php';

use PapiHost\Actions\ToolSpec;
use PapiHost\Actions\WorkspaceActionGroup;
use PapiHost\Core\BinaryUploadValidator;
use PapiHost\McpProtocol;
use PapiHost\McpServer;
use PapiHost\Plugins\PluginManager;
use PapiHost\Security;
use PapiHost\WorkspaceManager;

function assertTrue(bool $cond, string $msg): void
{
    if (!$cond) {
        fwrite(STDERR, "FAIL: {$msg}\n");
        exit(1);
    }
}

$tmpDir = sys_get_temp_dir() . '/papihost_v161_test_' . bin2hex(random_bytes(4));
mkdir($tmpDir . '/data', 0750, true);
mkdir($tmpDir . '/backups', 0750, true);
mkdir($tmpDir . '/site', 0750, true);
mkdir($tmpDir . '/workspaces', 0750, true);
mkdir($tmpDir . '/plugins', 0750, true);

$cleanup = static function (string $dir): void {
    if (!is_dir($dir)) {
        return;
    }
    $it = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($dir, FilesystemIterator::SKIP_DOTS),
        RecursiveIteratorIterator::CHILD_FIRST
    );
    foreach ($it as $entry) {
        if ($entry->isDir()) {
            @rmdir($entry->getPathname());
        } else {
            @unlink($entry->getPathname());
        }
    }
    @rmdir($dir);
};

try {
    // 1. ToolSpec defaults to additionalProperties => false
    $spec = ToolSpec::def(
        'papihost_demo_tool',
        'Demo tool',
        ['path' => ['type' => 'string']],
        ['path']
    );
    $mcpTool = $spec->toMcpTool();
    assertTrue(($mcpTool['inputSchema']['additionalProperties'] ?? null) === false, 'ToolSpec must emit additionalProperties=false by default');

    $openSpec = ToolSpec::def('papihost_open_tool', 'Open tool', [], [], true);
    assertTrue(($openSpec->toMcpTool()['inputSchema']['additionalProperties'] ?? null) === true, 'ToolSpec supports explicit additionalProperties=true');

    // 2. McpProtocol::validateToolArguments rejects unknown args (including code vs php_code)
    $validateToolDef = [
        'name' => 'papihost_plugins_validate',
        'inputSchema' => [
            'type' => 'object',
            'properties' => [
                'manifest' => ['type' => 'object'],
                'manifest_json' => ['type' => 'string'],
                'php_code' => ['type' => 'string'],
            ],
            'additionalProperties' => false,
        ],
    ];
    $err = McpProtocol::validateToolArguments('papihost_plugins_validate', ['code' => '<?php exec("id");'], $validateToolDef, false);
    assertTrue($err !== null, 'Passing `code` to papihost_plugins_validate must be rejected');
    assertTrue(($err['unexpected_keys'] ?? []) === ['code'], 'Unexpected keys must list `code`');
    assertTrue(str_contains((string) ($err['message'] ?? ''), 'php_code'), 'Error message must hint `php_code`');

    $okErr = McpProtocol::validateToolArguments('papihost_plugins_validate', ['php_code' => '<?php echo 1;'], $validateToolDef, false);
    assertTrue($okErr === null, 'Passing declared `php_code` must succeed');

    // Recognized aliases are accepted only when their canonical target exists on the tool
    $dbBatchDef = [
        'name' => 'papihost_workspace_db_batch',
        'inputSchema' => [
            'type' => 'object',
            'properties' => [
                'member_id' => ['type' => 'string'],
                'db_name' => ['type' => 'string'],
                'statements' => ['type' => 'array'],
                'dry_run' => ['type' => 'boolean'],
            ],
            'additionalProperties' => false,
        ],
    ];
    $aliasOk = McpProtocol::validateToolArguments(
        'papihost_workspace_db_batch',
        ['db' => 'main', 'dryRun' => true, 'memberId' => 'ada', 'statements' => []],
        $dbBatchDef,
        true
    );
    assertTrue($aliasOk === null, 'Declared aliases (db, dryRun, memberId) must be accepted when canonical property exists');

    $badAlias = McpProtocol::validateToolArguments('papihost_plugins_validate', ['db' => 'main'], $validateToolDef, false);
    assertTrue($badAlias !== null && ($badAlias['unexpected_keys'] ?? []) === ['db'], 'Undeclared alias target must be rejected');

    // 3. Deterministic tools_schema_hash across tool and property order permutations
    $toolA = [
        'name' => 'papihost_alpha',
        'description' => 'Alpha',
        'inputSchema' => [
            'type' => 'object',
            'properties' => ['z' => ['type' => 'string'], 'a' => ['type' => 'number']],
            'required' => ['a'],
            'additionalProperties' => false,
        ],
    ];
    $toolB = [
        'name' => 'papihost_beta',
        'description' => 'Beta',
        'inputSchema' => [
            'additionalProperties' => false,
            'required' => ['b'],
            'properties' => ['b' => ['type' => 'boolean']],
            'type' => 'object',
        ],
    ];
    $hash1 = McpProtocol::computeToolsSchemaHash([$toolA, $toolB]);
    $hash2 = McpProtocol::computeToolsSchemaHash([
        [
            'description' => 'Beta',
            'name' => 'papihost_beta',
            'inputSchema' => [
                'type' => 'object',
                'properties' => ['b' => ['type' => 'boolean']],
                'required' => ['b'],
                'additionalProperties' => false,
            ],
        ],
        [
            'inputSchema' => [
                'additionalProperties' => false,
                'properties' => ['a' => ['type' => 'number'], 'z' => ['type' => 'string']],
                'required' => ['a'],
                'type' => 'object',
            ],
            'name' => 'papihost_alpha',
            'description' => 'Alpha',
        ],
    ]);
    assertTrue(preg_match('/^[a-f0-9]{64}$/', $hash1) === 1, 'tools_schema_hash must be 64-char lowercase hex SHA-256');
    assertTrue($hash1 === $hash2, 'tools_schema_hash must be deterministic across tool and key ordering');

    // 4. PluginManager::validateManifest defense-in-depth rejects `code`
    $config = [
        'api_key' => 'test_api_key_v161',
        'hmac_secret' => str_repeat('b', 64),
        'site_root' => $tmpDir . '/site',
        'data_dir' => $tmpDir . '/data',
        'backup_dir' => $tmpDir . '/backups',
        'workspaces_dir' => $tmpDir . '/workspaces',
        'read_only' => false,
        'plugins' => [
            'enabled' => true,
            'dir' => $tmpDir . '/plugins',
            'sqlite_path' => $tmpDir . '/data/plugins.sqlite',
        ],
    ];
    $pluginMgr = new PluginManager($config);
    $threwCodeError = false;
    try {
        $pluginMgr->validateManifest(['code' => '<?php exec("id");']);
    } catch (\InvalidArgumentException $e) {
        $threwCodeError = str_contains($e->getMessage(), 'php_code');
    }
    assertTrue($threwCodeError, 'PluginManager::validateManifest must reject unexpected `code` key with php_code hint');

    // 5. BinaryUploadValidator::disallowedExtensions() returns canonical 46 sorted extensions excluding bin
    $disallowed = BinaryUploadValidator::disallowedExtensions();
    assertTrue(count($disallowed) === 46, 'Expected 46 disallowed upload extensions');
    assertTrue(in_array('php', $disallowed, true), 'php must be disallowed');
    assertTrue(in_array('svg', $disallowed, true), 'svg must be disallowed');
    assertTrue(!in_array('bin', $disallowed, true), 'bin must NOT be disallowed');

    // 6. WorkspaceManager upload limits & status fields
    $security = new Security($config);
    $wsMgr = new WorkspaceManager($security, $config);
    $wsMgr->provisionWorkspace('mem_v161');
    $wsMgr->writeVfsFile('mem_v161', 'docs/hello.txt', 'hello world');
    $status = $wsMgr->getWorkspaceStatus('mem_v161', 50 * 1024 * 1024);
    $quota = $status['quota'] ?? [];
    assertTrue(($quota['max_single_file_bytes'] ?? 0) === 25 * 1024 * 1024, 'max_single_file_bytes must default to 25 MB');
    assertTrue(($quota['workspace_quota_bytes'] ?? 0) === 50 * 1024 * 1024, 'workspace_quota_bytes must match member quota');
    assertTrue(is_int($quota['used_bytes'] ?? null) && $quota['used_bytes'] > 0, 'used_bytes must be populated');
    assertTrue(is_int($quota['free_bytes'] ?? null) && $quota['free_bytes'] >= 0, 'free_bytes must be populated');
    assertTrue(($quota['active_file_count'] ?? 0) >= 1, 'active_file_count must count written VFS files');
    assertTrue(($quota['disallowed_extensions'] ?? []) === $disallowed, 'disallowed_extensions must match BinaryUploadValidator');
    assertTrue(is_array($status['upload_limits'] ?? null), 'upload_limits block must be populated');

    $hostDefaults = $wsMgr->getUploadLimits();
    assertTrue(($hostDefaults['max_single_file_bytes'] ?? 0) === 25 * 1024 * 1024, 'Host default max_single_file_bytes must be 25 MB');
    assertTrue(($hostDefaults['disallowed_extensions'] ?? []) === $disallowed, 'Host default disallowed_extensions must match');

    // 7. WorkspaceActionGroup keeps member_id optional in all 36 tool specs
    $wsGroup = new WorkspaceActionGroup();
    $wsSpecs = $wsGroup->mcpToolSpecs();
    assertTrue(count($wsSpecs) === 36, 'Expected 36 workspace tool specs');
    foreach ($wsSpecs as $toolSpec) {
        $tool = $toolSpec->toMcpTool();
        $required = $tool['inputSchema']['required'] ?? [];
        assertTrue(!in_array('member_id', $required, true), 'WorkspaceActionGroup spec must not require member_id: ' . $tool['name']);
        assertTrue(($tool['inputSchema']['additionalProperties'] ?? null) === false, 'WorkspaceActionGroup spec must set additionalProperties=false: ' . $tool['name']);
    }

    // 8. McpServer tier-aware member_id schema enforcement via Reflection
    $mcpServer = new McpServer(new \PapiHost\Application($config), $config);
    $getTools = new ReflectionMethod(McpServer::class, 'getPermittedTools');
    $getTools->setAccessible(true);

    /** @var array<int, array<string, mixed>> $memberTools */
    $memberTools = $getTools->invoke($mcpServer, ['tier' => 'member', 'member_id' => 'mem_v161', 'allow_email' => false]);
    /** @var array<int, array<string, mixed>> $adminTools */
    $adminTools = $getTools->invoke($mcpServer, ['tier' => 'admin']);

    foreach ($memberTools as $t) {
        if (str_starts_with((string) $t['name'], 'papihost_workspace_')) {
            $req = $t['inputSchema']['required'] ?? [];
            assertTrue(!in_array('member_id', $req, true), 'Member tier must keep member_id optional for ' . $t['name']);
        }
    }
    foreach ($adminTools as $t) {
        if (str_starts_with((string) $t['name'], 'papihost_workspace_')) {
            $req = $t['inputSchema']['required'] ?? [];
            assertTrue(in_array('member_id', $req, true), 'Admin tier must require member_id for ' . $t['name']);
        }
    }

    echo "PASS: v1.6.1 parity test suite succeeded.\n";
} finally {
    $cleanup($tmpDir);
}
