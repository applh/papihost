<?php
declare(strict_types=1);

namespace PapiHost;

final class SystemInspector
{
    private Security $security;
    /** @var array<string, mixed> */
    private array $config;

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(Security $security, array $config)
    {
        $this->security = $security;
        $this->config = $config;
    }

    /**
     * @return array<string, mixed>
     */
    public function getHealth(): array
    {
        $siteRoot = $this->security->getSiteRoot();
        $diskFree = @disk_free_space($siteRoot);
        $diskTotal = @disk_total_space($siteRoot);

        $opcacheEnabled = function_exists('opcache_get_status') && is_array(@opcache_get_status(false));
        $extensions = get_loaded_extensions();
        sort($extensions);

        return [
            'agent' => 'papihost-php',
            'protocol_version' => '1.0',
            'server_time_utc' => gmdate('c'),
            'php_version' => PHP_VERSION,
            'sapi' => PHP_SAPI,
            'os' => PHP_OS_FAMILY,
            'hostname' => gethostname() ?: 'unknown',
            'read_only' => $this->security->isReadOnly(),
            'allow_db_writes' => (bool) ($this->config['allow_db_writes'] ?? false),
            'site_root_writable' => is_writable($siteRoot),
            'limits' => [
                'memory_limit' => (string) ini_get('memory_limit'),
                'upload_max_filesize' => (string) ini_get('upload_max_filesize'),
                'post_max_size' => (string) ini_get('post_max_size'),
                'max_execution_time' => (int) ini_get('max_execution_time'),
                'max_file_bytes' => (int) ($this->config['max_file_bytes'] ?? 5 * 1024 * 1024),
            ],
            'disk' => [
                'free_bytes' => $diskFree !== false ? (int) $diskFree : null,
                'total_bytes' => $diskTotal !== false ? (int) $diskTotal : null,
            ],
            'opcache_enabled' => $opcacheEnabled,
            'extensions_count' => count($extensions),
            'key_extensions' => array_values(array_intersect($extensions, [
                'pdo_mysql',
                'pdo_sqlite',
                'curl',
                'mbstring',
                'openssl',
                'json',
                'zip',
                'gd',
                'intl',
                'fileinfo',
            ])),
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function tailLogs(int $maxLines = 80, string $source = 'php'): array
    {
        $maxLines = max(1, min(300, $maxLines));

        if ($source === 'audit') {
            $logPath = rtrim((string) $this->config['data_dir'], DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'audit.log';
        } else {
            $configured = trim((string) ($this->config['error_log_path'] ?? ''));
            $logPath = $configured !== '' ? $configured : (string) ini_get('error_log');
        }

        if ($logPath === '' || !is_file($logPath) || !is_readable($logPath)) {
            return [
                'source' => $source,
                'available' => false,
                'lines' => [],
                'message' => 'Log file is not configured or not readable by PHP.',
            ];
        }

        $size = (int) (@filesize($logPath) ?: 0);
        $readBytes = min($size, 131072);
        $fp = @fopen($logPath, 'rb');
        if ($fp === false) {
            return [
                'source' => $source,
                'available' => false,
                'lines' => [],
                'message' => 'Unable to open log file.',
            ];
        }

        if ($size > $readBytes) {
            fseek($fp, -$readBytes, SEEK_END);
        }
        $chunk = (string) fread($fp, max(1, $readBytes));
        fclose($fp);

        $allLines = preg_split('/\r\n|\r|\n/', trim($chunk)) ?: [];
        $tail = array_slice($allLines, -$maxLines);

        return [
            'source' => $source,
            'available' => true,
            'line_count' => count($tail),
            'lines' => $tail,
        ];
    }

    /**
     * @return array<int, array{id: string, exists: bool}>
     */
    public function listCronJobs(): array
    {
        $jobs = $this->resolveAllowlistedCronJobs();
        $list = [];
        foreach ($jobs as $id => $scriptPath) {
            $list[] = [
                'id' => (string) $id,
                'exists' => is_string($scriptPath) && is_file($scriptPath),
            ];
        }
        return $list;
    }

    /**
     * Runs an allowlisted PHP cron script defined in config/config.php (or built-in plugin_cron).
     *
     * @return array<string, mixed>
     */
    public function runCronJob(string $jobId): array
    {
        if ($this->security->isReadOnly()) {
            throw new \RuntimeException('Agent is running in read-only mode.');
        }

        $jobs = $this->resolveAllowlistedCronJobs();
        if (!array_key_exists($jobId, $jobs)) {
            throw new \RuntimeException('Cron job ID is not allowlisted in config/config.php.');
        }

        $scriptPath = (string) $jobs[$jobId];
        if (!is_file($scriptPath) || !is_readable($scriptPath)) {
            throw new \RuntimeException('Cron job script file does not exist.');
        }

        $start = microtime(true);
        ob_start();
        $result = (static function (string $file) {
            return include $file;
        })($scriptPath);
        $output = (string) ob_get_clean();
        $durationMs = (int) round((microtime(true) - $start) * 1000);

        return [
            'job_id' => $jobId,
            'duration_ms' => $durationMs,
            'output' => substr($output, 0, 16384),
            'return_value' => is_scalar($result) || is_array($result) ? $result : null,
        ];
    }

    /**
     * @return array<string, string>
     */
    private function resolveAllowlistedCronJobs(): array
    {
        $jobs = is_array($this->config['cron_jobs'] ?? null) ? $this->config['cron_jobs'] : [];
        $resolved = [];
        foreach ($jobs as $id => $path) {
            if (is_string($path) && trim($path) !== '') {
                $resolved[(string) $id] = $path;
            }
        }
        if (!array_key_exists('plugin_cron', $resolved)) {
            $defaultPluginCron = dirname(__DIR__) . '/bin/plugin_cron.php';
            if (is_file($defaultPluginCron)) {
                $resolved['plugin_cron'] = $defaultPluginCron;
            }
        }
        if (!array_key_exists('schedules_tick', $resolved)) {
            $defaultSchedulesCron = dirname(__DIR__) . '/bin/schedules_tick.php';
            if (is_file($defaultSchedulesCron)) {
                $resolved['schedules_tick'] = $defaultSchedulesCron;
            }
        }
        return $resolved;
    }
}
