<?php
declare(strict_types=1);

namespace PapiHost;

use PapiHost\Cache\CacheConfig;
use PapiHost\Cache\CacheGarbageCollector;
use PapiHost\Cache\CacheStore;
use PapiHost\Core\AgentConfig;
use PapiHost\Plugins\PluginManager;

/**
 * Hardened public heartbeat runner & observability store for shared PHP hosting.
 *
 * Designed for environments without native OS cron where external HTTP pings
 * (e.g. GitHub Actions hourly schedule or free uptime monitors) wake PHP up:
 * - Coarse file-mtime cooldown (`storage/data/heartbeat.stamp`) short-circuits
 *   excess traffic in <1 ms with zero SQLite or disk writes.
 * - Non-blocking exclusive lock (`storage/data/heartbeat.lock`) prevents
 *   concurrent double-execution across overlapping pings.
 * - Optional `$beforeWork` callback lets FrontController flush a constant
 *   `200 OK {"ok":true}` response (via `fastcgi_finish_request()`) before
 *   executing pending tasks with fault isolation.
 * - Persists bounded execution statistics (UTC timestamps, intervals, durations,
 *   and success rate) privately in `storage/data/heartbeat_stats.json` for
 *   authenticated inspection via `papihost_heartbeat_stats` / `/api/heartbeat.stats`.
 */
final class HeartbeatManager
{
    public const DEFAULT_COOLDOWN_SEC = 60;
    public const MIN_COOLDOWN_SEC = 10;
    public const MAX_COOLDOWN_SEC = 86400;
    public const DEFAULT_SCHEDULES_LIMIT = 10;
    public const DEFAULT_MAX_HISTORY = 200;

    private Security $security;

    /** @var array<string, mixed> */
    private array $config;

    /** @var (\Closure(): int)|null */
    private ?\Closure $clock;

    /** @var (\Closure(array<string, mixed>): array<string, mixed>)|null */
    private ?\Closure $runnerOverride;

    /**
     * @param array<string, mixed> $config
     * @param (callable(): int)|null $clock Optional clock override for deterministic tests.
     * @param (callable(array<string, mixed>): array<string, mixed>)|null $runnerOverride Optional task runner override for tests.
     */
    public function __construct(
        Security $security,
        array $config,
        ?callable $clock = null,
        ?callable $runnerOverride = null
    ) {
        $this->security = $security;
        $this->config = $config;
        $this->clock = $clock !== null ? \Closure::fromCallable($clock) : null;
        $this->runnerOverride = $runnerOverride !== null ? \Closure::fromCallable($runnerOverride) : null;
    }

    public function isEnabled(): bool
    {
        $cfg = $this->heartbeatConfig();
        return ($cfg['enabled'] ?? true) !== false;
    }

    public function cooldownSec(): int
    {
        $cfg = $this->heartbeatConfig();
        $raw = (int) ($cfg['cooldown_sec'] ?? self::DEFAULT_COOLDOWN_SEC);
        return max(self::MIN_COOLDOWN_SEC, min(self::MAX_COOLDOWN_SEC, $raw));
    }

    public function schedulesLimit(): int
    {
        $cfg = $this->heartbeatConfig();
        $raw = (int) ($cfg['schedules_limit'] ?? self::DEFAULT_SCHEDULES_LIMIT);
        return max(1, min(50, $raw));
    }

    public function maxHistory(): int
    {
        $cfg = $this->heartbeatConfig();
        $raw = (int) ($cfg['max_history'] ?? self::DEFAULT_MAX_HISTORY);
        return max(10, min(1000, $raw));
    }

    public function stampPath(): string
    {
        return rtrim(AgentConfig::dataDir($this->config), DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'heartbeat.stamp';
    }

    public function lockPath(): string
    {
        return rtrim(AgentConfig::dataDir($this->config), DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'heartbeat.lock';
    }

    public function statsPath(): string
    {
        return rtrim(AgentConfig::dataDir($this->config), DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'heartbeat_stats.json';
    }

    /**
     * Checks whether the heartbeat cooldown window is currently active using a
     * single read-only filesystem stat (no SQLite or disk writes).
     */
    public function cooldownRemainingSec(?int $now = null): int
    {
        $ts = $now ?? $this->now();
        $stampPath = $this->stampPath();
        clearstatcache(true, $stampPath);
        if (!is_file($stampPath)) {
            return 0;
        }
        $mtime = @filemtime($stampPath);
        if ($mtime === false) {
            return 0;
        }
        $elapsed = $ts - $mtime;
        if ($elapsed < 0) {
            return 0;
        }
        $remaining = $this->cooldownSec() - $elapsed;
        return $remaining > 0 ? $remaining : 0;
    }

    /**
     * Evaluates cooldown & exclusive lock, optionally invokes `$beforeWork` to
     * flush an immediate HTTP 200 response, then executes due background tasks
     * and records private statistics.
     *
     * @param (callable(): void)|null $beforeWork Called once the lock is held and stamp updated, before running tasks.
     * @return array<string, mixed>
     */
    public function trigger(?callable $beforeWork = null, string $source = 'public_heartbeat'): array
    {
        $cleanSource = preg_replace('/[^a-zA-Z0-9._-]/', '', trim($source)) ?: 'public_heartbeat';
        $cleanSource = substr($cleanSource, 0, 40);

        if (!$this->isEnabled()) {
            if ($beforeWork !== null) {
                $beforeWork();
            }
            return [
                'ok' => true,
                'executed' => false,
                'reason' => 'disabled',
            ];
        }

        $now = $this->now();
        $remaining = $this->cooldownRemainingSec($now);
        if ($remaining > 0) {
            if ($beforeWork !== null) {
                $beforeWork();
            }
            return [
                'ok' => true,
                'executed' => false,
                'reason' => 'cooldown',
                'cooldown_remaining_sec' => $remaining,
            ];
        }

        $dataDir = AgentConfig::dataDir($this->config);
        $this->security->ensureDirectory($dataDir);

        $lockPath = $this->lockPath();
        $lockHandle = @fopen($lockPath, 'c+');
        if ($lockHandle === false) {
            if ($beforeWork !== null) {
                $beforeWork();
            }
            return [
                'ok' => false,
                'executed' => false,
                'reason' => 'lock_open_failed',
            ];
        }
        @chmod($lockPath, 0640);

        if (!@flock($lockHandle, LOCK_EX | LOCK_NB)) {
            @fclose($lockHandle);
            if ($beforeWork !== null) {
                $beforeWork();
            }
            return [
                'ok' => true,
                'executed' => false,
                'reason' => 'locked',
            ];
        }

        try {
            // Double-check cooldown inside the exclusive lock to prevent stampedes
            $now = $this->now();
            $remainingLocked = $this->cooldownRemainingSec($now);
            if ($remainingLocked > 0) {
                if ($beforeWork !== null) {
                    $beforeWork();
                }
                return [
                    'ok' => true,
                    'executed' => false,
                    'reason' => 'cooldown',
                    'cooldown_remaining_sec' => $remainingLocked,
                ];
            }

            // Stamp immediately before flushing response / executing work
            $stampPath = $this->stampPath();
            @touch($stampPath, $now);
            @chmod($stampPath, 0640);

            if ($beforeWork !== null) {
                $beforeWork();
            }

            $startedAt = microtime(true);
            $tasks = $this->executeTasks($cleanSource);
            $durationMs = (int) round((microtime(true) - $startedAt) * 1000);

            $allOk = true;
            foreach ($tasks as $taskResult) {
                if (is_array($taskResult) && (($taskResult['ok'] ?? true) === false)) {
                    $allOk = false;
                    break;
                }
            }

            $runRecord = [
                'ts' => gmdate('c', $now),
                'unix_ts' => $now,
                'ok' => $allOk,
                'duration_ms' => $durationMs,
                'source' => $cleanSource,
                'tasks' => $tasks,
            ];

            $recorded = $this->appendRunStat($runRecord);
            $this->security->writeAuditLog('heartbeat.run', $allOk ? 'ok' : 'error', [
                'source' => $cleanSource,
                'duration_ms' => $durationMs,
                'interval_sec' => $recorded['interval_sec'] ?? null,
            ]);

            return [
                'ok' => $allOk,
                'executed' => true,
                'ts' => $runRecord['ts'],
                'duration_ms' => $durationMs,
                'interval_sec' => $recorded['interval_sec'] ?? null,
                'tasks' => $tasks,
            ];
        } finally {
            @flock($lockHandle, LOCK_UN);
            @fclose($lockHandle);
        }
    }

    /**
     * Strictly read-only observability report: returns heartbeat timestamps,
     * success rate, cooldown status, and inter-run periodicity statistics.
     *
     * @return array<string, mixed>
     */
    public function getStats(int $limit = 50): array
    {
        $safeLimit = max(1, min(200, $limit));
        $now = $this->now();
        $statsPath = $this->statsPath();

        $raw = null;
        if (is_file($statsPath) && is_readable($statsPath)) {
            $fp = @fopen($statsPath, 'rb');
            if ($fp !== false) {
                @flock($fp, LOCK_SH);
                $contents = stream_get_contents($fp);
                @flock($fp, LOCK_UN);
                @fclose($fp);
                if (is_string($contents) && $contents !== '') {
                    $decoded = json_decode($contents, true);
                    if (is_array($decoded)) {
                        $raw = $decoded;
                    }
                }
            }
        }

        $totalRuns = (int) ($raw['total_runs'] ?? 0);
        $successCount = (int) ($raw['success_count'] ?? 0);
        $errorCount = (int) ($raw['error_count'] ?? 0);
        $lastRunAt = isset($raw['last_run_at']) && is_string($raw['last_run_at']) ? $raw['last_run_at'] : null;
        $lastRunTs = isset($raw['last_run_ts']) && is_numeric($raw['last_run_ts']) ? (int) $raw['last_run_ts'] : null;
        $lastOk = array_key_exists('last_ok', $raw ?? []) ? (bool) $raw['last_ok'] : null;
        $lastDurationMs = isset($raw['last_duration_ms']) && is_numeric($raw['last_duration_ms']) ? (int) $raw['last_duration_ms'] : null;

        $runs = is_array($raw['runs'] ?? null) ? array_values($raw['runs']) : [];
        $intervals = [];
        foreach ($runs as $entry) {
            if (is_array($entry) && isset($entry['interval_sec']) && is_numeric($entry['interval_sec'])) {
                $val = (int) $entry['interval_sec'];
                if ($val >= 0) {
                    $intervals[] = $val;
                }
            }
        }

        $periodicity = [
            'sample_intervals' => count($intervals),
            'avg_interval_sec' => null,
            'min_interval_sec' => null,
            'max_interval_sec' => null,
            'median_interval_sec' => null,
        ];
        if (count($intervals) > 0) {
            $sorted = $intervals;
            sort($sorted, SORT_NUMERIC);
            $count = count($sorted);
            $mid = intdiv($count, 2);
            $median = ($count % 2 === 1)
                ? (float) $sorted[$mid]
                : round(($sorted[$mid - 1] + $sorted[$mid]) / 2, 1);

            $periodicity = [
                'sample_intervals' => $count,
                'avg_interval_sec' => round(array_sum($sorted) / $count, 1),
                'min_interval_sec' => $sorted[0],
                'max_interval_sec' => $sorted[$count - 1],
                'median_interval_sec' => $median,
            ];
        }

        $successRatePct = $totalRuns > 0 ? round(($successCount / $totalRuns) * 100, 2) : null;
        $secondsSinceLast = $lastRunTs !== null ? max(0, $now - $lastRunTs) : null;

        return [
            'ok' => true,
            'server_time_utc' => gmdate('c', $now),
            'enabled' => $this->isEnabled(),
            'read_only' => $this->security->isReadOnly(),
            'cooldown_sec' => $this->cooldownSec(),
            'cooldown_remaining_sec' => $this->cooldownRemainingSec($now),
            'schedules_limit' => $this->schedulesLimit(),
            'total_runs' => $totalRuns,
            'success_count' => $successCount,
            'error_count' => $errorCount,
            'success_rate_pct' => $successRatePct,
            'last_run_at' => $lastRunAt,
            'last_ok' => $lastOk,
            'last_duration_ms' => $lastDurationMs,
            'seconds_since_last_run' => $secondsSinceLast,
            'periodicity' => $periodicity,
            'retained_runs' => count($runs),
            'recent_runs' => array_slice($runs, 0, $safeLimit),
        ];
    }

    /**
     * @return array<string, array<string, mixed>>
     */
    private function executeTasks(string $source): array
    {
        if ($this->security->isReadOnly()) {
            return [
                'read_only_guard' => [
                    'ok' => true,
                    'skipped' => true,
                    'reason' => 'host_read_only',
                ],
            ];
        }

        if ($this->runnerOverride !== null) {
            $override = ($this->runnerOverride)([
                'source' => $source,
                'schedules_limit' => $this->schedulesLimit(),
            ]);
            return is_array($override) ? $override : [];
        }

        $cfg = $this->heartbeatConfig();
        $results = [];

        // 1. Workspace due scheduled webhooks (lock-guarded inside ScheduleManager)
        if (($cfg['run_schedules'] ?? true) !== false) {
            $t0 = microtime(true);
            if (!extension_loaded('pdo_sqlite')) {
                $results['schedules'] = ['ok' => true, 'skipped' => true, 'reason' => 'no_pdo_sqlite'];
            } else {
                try {
                    $schedules = new ScheduleManager($this->security, $this->config);
                    $tick = $schedules->tickDueSchedules($this->schedulesLimit());
                    $results['schedules'] = [
                        'ok' => (bool) ($tick['ok'] ?? true),
                        'skipped' => (bool) ($tick['skipped'] ?? false),
                        'processed' => (int) ($tick['processed'] ?? 0),
                        'duration_ms' => (int) round((microtime(true) - $t0) * 1000),
                    ];
                } catch (\Throwable $e) {
                    $results['schedules'] = [
                        'ok' => false,
                        'duration_ms' => (int) round((microtime(true) - $t0) * 1000),
                        'error' => mb_substr($e->getMessage(), 0, 200, 'UTF-8'),
                    ];
                }
            }
        }

        // 2. Active plugin cron.tick hooks (fault-isolated per plugin)
        if (($cfg['run_plugin_cron'] ?? true) !== false) {
            $t0 = microtime(true);
            if (($this->config['plugins']['enabled'] ?? true) === false) {
                $results['plugin_cron'] = ['ok' => true, 'skipped' => true, 'reason' => 'plugins_disabled'];
            } elseif (!extension_loaded('pdo_sqlite')) {
                $results['plugin_cron'] = ['ok' => true, 'skipped' => true, 'reason' => 'no_pdo_sqlite'];
            } else {
                try {
                    $pm = new PluginManager($this->config);
                    $cronRes = $pm->runtime()->runCronTick(['source' => $source]);
                    $results['plugin_cron'] = [
                        'ok' => true,
                        'dispatched' => is_array($cronRes) ? count($cronRes) : 0,
                        'duration_ms' => (int) round((microtime(true) - $t0) * 1000),
                    ];
                } catch (\Throwable $e) {
                    $results['plugin_cron'] = [
                        'ok' => false,
                        'duration_ms' => (int) round((microtime(true) - $t0) * 1000),
                        'error' => mb_substr($e->getMessage(), 0, 200, 'UTF-8'),
                    ];
                }
            }
        }

        // 3. Cache LRU & orphan garbage collection (non-blocking lock inside CacheGarbageCollector)
        if (($cfg['run_cache_gc'] ?? true) !== false) {
            $t0 = microtime(true);
            if (($this->config['cache']['enabled'] ?? true) === false) {
                $results['cache_gc'] = ['ok' => true, 'skipped' => true, 'reason' => 'cache_disabled'];
            } elseif (!extension_loaded('pdo_sqlite')) {
                $results['cache_gc'] = ['ok' => true, 'skipped' => true, 'reason' => 'no_pdo_sqlite'];
            } else {
                try {
                    $cacheConfig = CacheConfig::fromArray($this->config);
                    $store = new CacheStore($cacheConfig);
                    $gc = new CacheGarbageCollector($store, $cacheConfig);
                    $gcRes = $gc->run(true);
                    $results['cache_gc'] = [
                        'ok' => true,
                        'skipped' => (bool) ($gcRes['skipped'] ?? false),
                        'expired_deleted' => (int) ($gcRes['expired_deleted'] ?? 0),
                        'lru_deleted' => (int) ($gcRes['lru_deleted'] ?? 0),
                        'duration_ms' => (int) round((microtime(true) - $t0) * 1000),
                    ];
                } catch (\Throwable $e) {
                    $results['cache_gc'] = [
                        'ok' => false,
                        'duration_ms' => (int) round((microtime(true) - $t0) * 1000),
                        'error' => mb_substr($e->getMessage(), 0, 200, 'UTF-8'),
                    ];
                }
            }
        }

        // 4. 404 Monitor spool compaction (drains size-capped NDJSON spool into bounded stats JSON)
        if (($cfg['run_notfound_compact'] ?? true) !== false) {
            $t0 = microtime(true);
            if (($this->config['notfound_monitor']['enabled'] ?? true) === false) {
                $results['notfound_compact'] = ['ok' => true, 'skipped' => true, 'reason' => 'notfound_monitor_disabled'];
            } else {
                try {
                    $nf = new NotFoundMonitor($this->security, $this->config);
                    $nfRes = $nf->compactSpool();
                    $results['notfound_compact'] = [
                        'ok' => (bool) ($nfRes['ok'] ?? true),
                        'skipped' => (bool) ($nfRes['skipped'] ?? false),
                        'events_ingested' => (int) ($nfRes['events_ingested'] ?? 0),
                        'duration_ms' => (int) round((microtime(true) - $t0) * 1000),
                    ];
                } catch (\Throwable $e) {
                    $results['notfound_compact'] = [
                        'ok' => false,
                        'duration_ms' => (int) round((microtime(true) - $t0) * 1000),
                        'error' => mb_substr($e->getMessage(), 0, 200, 'UTF-8'),
                    ];
                }
            }
        }

        return $results;
    }

    /**
     * Appends one executed run to `storage/data/heartbeat_stats.json` under an
     * exclusive file lock and computes `interval_sec` from the previous run.
     *
     * @param array<string, mixed> $runRecord
     * @return array<string, mixed>
     */
    private function appendRunStat(array $runRecord): array
    {
        $statsPath = $this->statsPath();
        $fp = @fopen($statsPath, 'c+');
        if ($fp === false) {
            return $runRecord;
        }
        @chmod($statsPath, 0640);

        flock($fp, LOCK_EX);
        try {
            $raw = stream_get_contents($fp);
            $data = (is_string($raw) && $raw !== '') ? json_decode($raw, true) : [];
            if (!is_array($data)) {
                $data = [];
            }

            $prevTs = isset($data['last_run_ts']) && is_numeric($data['last_run_ts'])
                ? (int) $data['last_run_ts']
                : null;
            $currentTs = (int) ($runRecord['unix_ts'] ?? $this->now());
            $intervalSec = $prevTs !== null ? max(0, $currentTs - $prevTs) : null;
            $runRecord['interval_sec'] = $intervalSec;

            $isOk = (bool) ($runRecord['ok'] ?? false);
            $runs = is_array($data['runs'] ?? null) ? array_values($data['runs']) : [];
            array_unshift($runs, $runRecord);
            $runs = array_slice($runs, 0, $this->maxHistory());

            $updated = [
                'total_runs' => (int) ($data['total_runs'] ?? 0) + 1,
                'success_count' => (int) ($data['success_count'] ?? 0) + ($isOk ? 1 : 0),
                'error_count' => (int) ($data['error_count'] ?? 0) + ($isOk ? 0 : 1),
                'last_run_at' => (string) ($runRecord['ts'] ?? gmdate('c', $currentTs)),
                'last_run_ts' => $currentTs,
                'last_ok' => $isOk,
                'last_duration_ms' => (int) ($runRecord['duration_ms'] ?? 0),
                'runs' => $runs,
            ];

            $encoded = json_encode($updated, JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
            if ($encoded !== false) {
                ftruncate($fp, 0);
                rewind($fp);
                fwrite($fp, $encoded . "\n");
                fflush($fp);
            }
        } finally {
            flock($fp, LOCK_UN);
            fclose($fp);
        }

        return $runRecord;
    }

    /**
     * @return array<string, mixed>
     */
    private function heartbeatConfig(): array
    {
        return is_array($this->config['heartbeat'] ?? null) ? $this->config['heartbeat'] : [];
    }

    private function now(): int
    {
        if ($this->clock !== null) {
            return (int) ($this->clock)();
        }
        return time();
    }
}
