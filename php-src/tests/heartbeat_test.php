<?php
declare(strict_types=1);

/**
 * Heartbeat & Schedule Locking Verification Suite — PapiHost PHP Agent
 *
 * Verifies:
 * 1. FrontController::matchRoute() routes /_heartbeat and ?__route=heartbeat to 'heartbeat'.
 * 2. HeartbeatManager::getStats() is strictly read-only on an uninitialized storage directory.
 * 3. HeartbeatManager::trigger() enforces file-mtime cooldown, invokes $beforeWork prior to tasks,
 *    tracks UTC timestamps, inter-run intervals, and success rate across ok/error runs.
 * 4. HeartbeatManager::trigger() skips cleanly when heartbeat.lock is already held.
 * 5. HeartbeatManager::trigger() respects read_only and heartbeat.enabled=false flags.
 * 6. ScheduleManager::tickDueSchedules() skips cleanly when schedules_tick.lock is held.
 * 7. McpProtocol::enforceTokenPolicy() scopes papihost_heartbeat_stats to the 'cron' capability.
 *
 * Usage:
 *   php php-src/tests/heartbeat_test.php
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit("CLI only.\n");
}

require_once dirname(__DIR__) . '/bootstrap.php';

use PapiHost\FrontController;
use PapiHost\HeartbeatManager;
use PapiHost\McpException;
use PapiHost\McpProtocol;
use PapiHost\ScheduleManager;
use PapiHost\Security;

$passed = 0;
$failed = 0;

/**
 * @param callable(): void $fn
 */
function hbTest(string $name, callable $fn): void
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

function hbAssertSame(mixed $expected, mixed $actual, string $msg = ''): void
{
    if ($expected !== $actual) {
        $prefix = $msg !== '' ? ($msg . ' — ') : '';
        throw new \RuntimeException(
            sprintf('%sExpected %s, got %s.', $prefix, var_export($expected, true), var_export($actual, true))
        );
    }
}

function hbMakeTempDir(string $prefix): string
{
    $dir = sys_get_temp_dir() . DIRECTORY_SEPARATOR . $prefix . '_' . bin2hex(random_bytes(6));
    if (!mkdir($dir, 0750, true) && !is_dir($dir)) {
        throw new \RuntimeException("Failed to create temp directory: {$dir}");
    }
    return $dir;
}

function hbRemoveDir(string $dir): void
{
    if (!is_dir($dir) || is_link($dir)) {
        return;
    }
    $items = scandir($dir);
    if (!is_array($items)) {
        return;
    }
    foreach ($items as $item) {
        if ($item === '.' || $item === '..') {
            continue;
        }
        $path = $dir . DIRECTORY_SEPARATOR . $item;
        if (is_dir($path) && !is_link($path)) {
            hbRemoveDir($path);
        } else {
            @unlink($path);
        }
    }
    @rmdir($dir);
}

/**
 * @return array<string, mixed>
 */
function hbBaseConfig(string $tmpDir, array $overrides = []): array
{
    return array_replace_recursive([
        'api_key' => 'pk_test_1234567890abcdef',
        'hmac_secret' => str_repeat('a', 64),
        'site_root' => $tmpDir . '/site',
        'data_dir' => $tmpDir . '/data',
        'backup_dir' => $tmpDir . '/backups',
        'workspaces_dir' => $tmpDir . '/workspaces',
        'read_only' => false,
        'heartbeat' => [
            'enabled' => true,
            'cooldown_sec' => 60,
            'schedules_limit' => 10,
            'max_history' => 50,
        ],
    ], $overrides);
}

hbTest('FrontController::matchRoute matches /_heartbeat and ?__route=heartbeat', static function (): void {
    $r1 = FrontController::matchRoute('/_heartbeat');
    hbAssertSame('heartbeat', $r1['type'] ?? null);

    $r2 = FrontController::matchRoute('/', ['__route' => 'heartbeat']);
    hbAssertSame('heartbeat', $r2['type'] ?? null);
});

hbTest('HeartbeatManager::getStats is strictly read-only on fresh data_dir', static function (): void {
    $tmp = hbMakeTempDir('papihost_hb_ro');
    try {
        $cfg = hbBaseConfig($tmp);
        $security = new Security($cfg);
        $hb = new HeartbeatManager($security, $cfg, static fn(): int => 1700000000);
        $stats = $hb->getStats();

        hbAssertSame(true, $stats['ok']);
        hbAssertSame(0, $stats['total_runs']);
        hbAssertSame(null, $stats['success_rate_pct']);
        hbAssertSame(0, $stats['periodicity']['sample_intervals']);
        hbAssertSame(false, file_exists($hb->statsPath()), 'stats file must not be created on read');
    } finally {
        hbRemoveDir($tmp);
    }
});

hbTest('HeartbeatManager enforces cooldown, flushes before work, and records periodicity & success rate', static function (): void {
    $tmp = hbMakeTempDir('papihost_hb_runs');
    try {
        $now = 1700000000;
        $clock = static function () use (&$now): int {
            return $now;
        };

        $callOrder = [];
        $runIndex = 0;
        $runner = static function (array $ctx) use (&$callOrder, &$runIndex): array {
            $callOrder[] = 'tasks';
            $runIndex++;
            if ($runIndex === 2) {
                return ['schedules' => ['ok' => false, 'error' => 'simulated failure']];
            }
            return ['schedules' => ['ok' => true, 'processed' => 1]];
        };

        $cfg = hbBaseConfig($tmp, ['heartbeat' => ['cooldown_sec' => 60]]);
        $security = new Security($cfg);
        $hb = new HeartbeatManager($security, $cfg, $clock, $runner);

        // Run 1 (t = 0)
        $res1 = $hb->trigger(static function () use (&$callOrder): void {
            $callOrder[] = 'flush';
        });
        hbAssertSame(true, $res1['executed']);
        hbAssertSame(true, $res1['ok']);
        hbAssertSame(['flush', 'tasks'], $callOrder, 'beforeWork must run before tasks');

        // Flood ping inside cooldown (t = +15s) -> skipped without invoking tasks
        $now += 15;
        $resSkip = $hb->trigger();
        hbAssertSame(false, $resSkip['executed']);
        hbAssertSame('cooldown', $resSkip['reason']);
        hbAssertSame(45, $resSkip['cooldown_remaining_sec']);
        hbAssertSame(1, $runIndex, 'runner must not execute during cooldown');

        // Run 2 (t = +3600s, simulated error)
        $now += 3585; // total delta from Run 1 = 3600s
        $res2 = $hb->trigger();
        hbAssertSame(true, $res2['executed']);
        hbAssertSame(false, $res2['ok']);
        hbAssertSame(3600, $res2['interval_sec']);

        // Run 3 (t = +3720s after Run 2, ok)
        $now += 3720;
        $res3 = $hb->trigger();
        hbAssertSame(true, $res3['executed']);
        hbAssertSame(true, $res3['ok']);
        hbAssertSame(3720, $res3['interval_sec']);

        $stats = $hb->getStats(10);
        hbAssertSame(3, $stats['total_runs']);
        hbAssertSame(2, $stats['success_count']);
        hbAssertSame(1, $stats['error_count']);
        hbAssertSame(66.67, $stats['success_rate_pct']);
        hbAssertSame(2, $stats['periodicity']['sample_intervals']);
        hbAssertSame(3600, $stats['periodicity']['min_interval_sec']);
        hbAssertSame(3720, $stats['periodicity']['max_interval_sec']);
        hbAssertSame(3660.0, $stats['periodicity']['avg_interval_sec']);
        hbAssertSame(3660.0, $stats['periodicity']['median_interval_sec']);
        hbAssertSame(3, count($stats['recent_runs']));
    } finally {
        hbRemoveDir($tmp);
    }
});

hbTest('HeartbeatManager skips cleanly when heartbeat.lock is held', static function (): void {
    $tmp = hbMakeTempDir('papihost_hb_lock');
    try {
        $cfg = hbBaseConfig($tmp);
        $security = new Security($cfg);
        $hb = new HeartbeatManager($security, $cfg, static fn(): int => 1700000000);

        $fp = fopen($hb->lockPath(), 'c+');
        if ($fp === false) {
            throw new \RuntimeException('Unable to open lock file.');
        }
        flock($fp, LOCK_EX | LOCK_NB);
        try {
            $res = $hb->trigger();
            hbAssertSame(false, $res['executed']);
            hbAssertSame('locked', $res['reason']);
        } finally {
            flock($fp, LOCK_UN);
            fclose($fp);
        }
    } finally {
        hbRemoveDir($tmp);
    }
});

hbTest('HeartbeatManager respects read_only and disabled config flags', static function (): void {
    $tmp = hbMakeTempDir('papihost_hb_flags');
    try {
        $cfgDisabled = hbBaseConfig($tmp, ['heartbeat' => ['enabled' => false]]);
        $hbDisabled = new HeartbeatManager(new Security($cfgDisabled), $cfgDisabled, static fn(): int => 1700000000);
        $rDisabled = $hbDisabled->trigger();
        hbAssertSame(false, $rDisabled['executed']);
        hbAssertSame('disabled', $rDisabled['reason']);

        $cfgRo = hbBaseConfig($tmp, ['read_only' => true]);
        $hbRo = new HeartbeatManager(new Security($cfgRo), $cfgRo, static fn(): int => 1700000100);
        $rRo = $hbRo->trigger();
        hbAssertSame(true, $rRo['executed']);
        hbAssertSame('host_read_only', $rRo['tasks']['read_only_guard']['reason'] ?? null);
    } finally {
        hbRemoveDir($tmp);
    }
});

hbTest('ScheduleManager::tickDueSchedules skips cleanly when lock is held', static function (): void {
    $tmp = hbMakeTempDir('papihost_sched_lock');
    try {
        $cfg = hbBaseConfig($tmp);
        $security = new Security($cfg);
        $manager = new ScheduleManager($security, $cfg);

        $lockPath = $cfg['data_dir'] . DIRECTORY_SEPARATOR . 'schedules_tick.lock';
        $fp = fopen($lockPath, 'c+');
        if ($fp === false) {
            throw new \RuntimeException('Unable to open schedule lock file.');
        }
        flock($fp, LOCK_EX | LOCK_NB);
        try {
            $res = $manager->tickDueSchedules(10);
            hbAssertSame(true, $res['ok']);
            hbAssertSame(true, $res['skipped']);
            hbAssertSame('tick_locked', $res['reason']);
            hbAssertSame(0, $res['processed']);
        } finally {
            flock($fp, LOCK_UN);
            fclose($fp);
        }
    } finally {
        hbRemoveDir($tmp);
    }
});

hbTest('McpProtocol scopes papihost_heartbeat_stats to cron capability', static function (): void {
    McpProtocol::enforceTokenPolicy(['capabilities' => ['cron']], 'papihost_heartbeat_stats', [], false);

    $blocked = false;
    try {
        McpProtocol::enforceTokenPolicy(['capabilities' => ['vfs']], 'papihost_heartbeat_stats', [], false);
    } catch (McpException $e) {
        $blocked = true;
    }
    hbAssertSame(true, $blocked, 'papihost_heartbeat_stats must be blocked when cron capability is absent');
});

fwrite(STDOUT, sprintf("\nHeartbeat test summary: %d passed, %d failed\n", $passed, $failed));
exit($failed > 0 ? 1 : 0);
