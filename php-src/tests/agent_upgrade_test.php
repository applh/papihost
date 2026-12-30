<?php
declare(strict_types=1);

/**
 * Unit tests for Deployer::upgradeAgent() pre-flight PHP syntax checks,
 * plan_hash enforcement, atomic rollback, and rollbackAgent() created_files cleanup.
 *
 * Run with: php php-src/tests/agent_upgrade_test.php
 */

$tmpRoot = sys_get_temp_dir() . '/papihost_agent_upgrade_test_' . bin2hex(random_bytes(4));
@mkdir($tmpRoot . '/src', 0750, true);
@mkdir($tmpRoot . '/public', 0750, true);
@mkdir($tmpRoot . '/storage/backups', 0750, true);
@mkdir($tmpRoot . '/storage/logs', 0750, true);
@mkdir($tmpRoot . '/storage/site', 0750, true);

define('PAPIHOST_ROOT', $tmpRoot);

require_once __DIR__ . '/../src/Security.php';
require_once __DIR__ . '/../src/Deployer.php';

use PapiHost\Deployer;
use PapiHost\Security;

function assertTrue(bool $cond, string $msg): void
{
    if (!$cond) {
        fwrite(STDERR, "FAIL: {$msg}\n");
        exit(1);
    }
}

$config = [
    'api_key' => 'test-secret-key-at-least-32-chars-long-0123456789',
    'site_root' => $tmpRoot . '/storage/site',
    'backup_dir' => $tmpRoot . '/storage/backups',
    'audit_log' => $tmpRoot . '/storage/logs/audit.log',
    'read_only' => false,
    'storage_dir' => $tmpRoot . '/storage',
];

// Seed existing agent files
file_put_contents($tmpRoot . '/public/index.php', "<?php\ndeclare(strict_types=1);\n// v1\n");
file_put_contents($tmpRoot . '/src/Sample.php', "<?php\ndeclare(strict_types=1);\nfinal class SampleV1 {}\n");

$security = new Security($config);
$deployer = new Deployer($security, $config);

// 1. Dry-run catches PHP syntax errors BEFORE any disk write
$syntaxCaught = false;
try {
    $deployer->upgradeAgent([
        'dry_run' => true,
        'files' => [
            ['path' => 'src/Sample.php', 'content' => "<?php\nfunction broken( { return 1;\n"],
        ],
    ]);
} catch (\InvalidArgumentException $e) {
    $syntaxCaught = str_contains($e->getMessage(), 'PHP syntax error');
}
assertTrue($syntaxCaught, 'Syntax errors must be rejected during dry_run before touching disk');

// 2. UTF-8 BOM before <?php is rejected
$bomCaught = false;
try {
    $deployer->upgradeAgent([
        'dry_run' => true,
        'files' => [
            ['path' => 'src/Sample.php', 'content' => "\xEF\xBB\xBF<?php\necho 1;\n"],
        ],
    ]);
} catch (\InvalidArgumentException $e) {
    $bomCaught = str_contains($e->getMessage(), 'UTF-8 BOM');
}
assertTrue($bomCaught, 'UTF-8 BOM must be rejected on PHP agent files');

// 3. Dry-run returns deterministic plan_hash and syntax_checked_count
$v2Content = "<?php\ndeclare(strict_types=1);\nfinal class SampleV2 {}\n";
$newFileContent = "<?php\ndeclare(strict_types=1);\nfinal class NewlyAdded {}\n";
$dry = $deployer->upgradeAgent([
    'dry_run' => true,
    'files' => [
        ['path' => 'src/Sample.php', 'content' => $v2Content],
        ['path' => 'src/NewlyAdded.php', 'content' => $newFileContent],
    ],
]);
assertTrue($dry['dry_run'] === true, 'dry_run flag should be true');
assertTrue($dry['syntax_valid'] === true && $dry['syntax_checked_count'] === 2, 'Both PHP files should pass syntax check');
assertTrue(is_string($dry['plan_hash']) && strlen($dry['plan_hash']) === 64, 'plan_hash must be 64-char SHA-256');
assertTrue(file_get_contents($tmpRoot . '/src/Sample.php') === "<?php\ndeclare(strict_types=1);\nfinal class SampleV1 {}\n", 'dry_run must not mutate disk');

// 4. Mismatched expected_plan_hash aborts apply
$mismatchCaught = false;
try {
    $deployer->upgradeAgent([
        'dry_run' => false,
        'expected_plan_hash' => str_repeat('0', 64),
        'files' => [
            ['path' => 'src/Sample.php', 'content' => $v2Content],
        ],
    ]);
} catch (\InvalidArgumentException $e) {
    $mismatchCaught = str_contains($e->getMessage(), 'plan_hash mismatch');
}
assertTrue($mismatchCaught, 'expected_plan_hash mismatch must abort apply');

// 5. Apply succeeds with matching plan_hash and creates snapshot
$applied = $deployer->upgradeAgent([
    'dry_run' => false,
    'expected_plan_hash' => $dry['plan_hash'],
    'files' => [
        ['path' => 'src/Sample.php', 'content' => $v2Content],
        ['path' => 'src/NewlyAdded.php', 'content' => $newFileContent],
    ],
]);
assertTrue($applied['dry_run'] === false, 'Apply should succeed');
assertTrue(str_starts_with((string) $applied['snapshot_id'], 'agent_'), 'Snapshot ID must use agent_ prefix');
assertTrue(is_file($tmpRoot . '/src/NewlyAdded.php'), 'Newly created agent file must exist');
assertTrue(file_get_contents($tmpRoot . '/src/Sample.php') === $v2Content, 'Updated agent file must contain v2');

// 6. Regular rollback blocks agent_upgrade snapshot when allowAgentSnapshots = false
$blockedRollback = false;
try {
    $deployer->rollback((string) $applied['snapshot_id'], true, false);
} catch (\RuntimeException $e) {
    $blockedRollback = str_contains($e->getMessage(), 'Access denied');
}
assertTrue($blockedRollback, 'rollback with allowAgentSnapshots=false must reject agent_upgrade snapshots');

// 7. rollbackAgent restores modified files AND removes newly created files
$rolled = $deployer->rollbackAgent((string) $applied['snapshot_id']);
assertTrue($rolled['type'] === 'agent_upgrade', 'rollbackAgent must report agent_upgrade type');
assertTrue($rolled['restored_count'] === 1, 'rollbackAgent must restore 1 updated file');
assertTrue($rolled['removed_created_count'] === 1, 'rollbackAgent must remove 1 newly created file');
assertTrue(!file_exists($tmpRoot . '/src/NewlyAdded.php'), 'Newly created agent file must be removed on rollback');
assertTrue(file_get_contents($tmpRoot . '/src/Sample.php') === "<?php\ndeclare(strict_types=1);\nfinal class SampleV1 {}\n", 'Original v1 file must be restored');

echo "PASS: agent_upgrade_test.php (7/7 assertions)\n";
