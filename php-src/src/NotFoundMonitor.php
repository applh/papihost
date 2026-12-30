<?php
declare(strict_types=1);

namespace PapiHost;

use PapiHost\Core\AgentConfig;

/**
 * Shared-hosting-safe 404 Monitor for SEO broken-link detection & attack probe tracking.
 *
 * Architecture:
 * - On live 404 responses, `record404()` performs a <1 ms append to a size-capped NDJSON
 *   spool (`storage/data/notfound_spool.ndjson`) with zero SQLite locks or queries.
 * - During `/_heartbeat` (or explicit `notfound.compact`), `compactSpool()` atomically
 *   drains the spool, aggregates into bounded `storage/data/notfound_stats.json`
 *   (capped by `max_paths` and `retention_days`), promotes recurring clean paths with
 *   referers/crawlers to `seo`, and flags burst scanning sources.
 * - Strips query strings from paths & referers, ignores Authorization/Cookie headers,
 *   and hashes `REMOTE_ADDR` with a daily server-salted HMAC for EU/GDPR privacy.
 */
final class NotFoundMonitor
{
    public const DEFAULT_SPOOL_MAX_BYTES = 1048576; // 1 MB hard cap
    public const DEFAULT_MAX_PATHS = 500;
    public const DEFAULT_RETENTION_DAYS = 30;
    public const DEFAULT_BURST_THRESHOLD = 10;

    /** @var string[] */
    private const ALLOWED_CATEGORIES = ['seo', 'probe', 'noise', 'unknown'];

    /** @var string[] */
    private const PROBE_PATTERNS = [
        '/wp-login',
        '/wp-admin',
        '/wp-content',
        '/wp-includes',
        '/xmlrpc.php',
        '/.env',
        '/.git',
        '/.svn',
        '/.hg',
        '/.htaccess',
        '/.htpasswd',
        '/phpmyadmin',
        '/pma',
        '/adminer',
        '/vendor/phpunit',
        '/eval-stdin.php',
        '/cgi-bin',
        '/boaform',
        '/actuator',
        '/config.php',
        '/configuration.php',
        '/settings.php',
        '/shell.php',
        '/webshell',
        '/c99.php',
        '/r57.php',
        '/backup.sql',
        '/dump.sql',
        '/db.sql',
        '/etc/passwd',
        '/autodiscover/',
        '/owa/',
        '/ecp/',
        '/solr/',
        '/telescope/',
        '/_ignition/',
    ];

    /** @var string[] */
    private const NOISE_PATHS = [
        '/favicon.ico',
        '/apple-touch-icon.png',
        '/apple-touch-icon-precomposed.png',
        '/browserconfig.xml',
        '/ads.txt',
        '/app-ads.txt',
        '/humans.txt',
        '/security.txt',
    ];

    private Security $security;

    /** @var array<string, mixed> */
    private array $config;

    /** @var (\Closure(): int)|null */
    private ?\Closure $clock;

    /**
     * @param array<string, mixed> $config
     * @param (callable(): int)|null $clock Optional clock override for deterministic tests.
     */
    public function __construct(Security $security, array $config, ?callable $clock = null)
    {
        $this->security = $security;
        $this->config = $config;
        $this->clock = $clock !== null ? \Closure::fromCallable($clock) : null;
    }

    public function isEnabled(): bool
    {
        $cfg = $this->monitorConfig();
        return ($cfg['enabled'] ?? true) !== false;
    }

    public function spoolMaxBytes(): int
    {
        $cfg = $this->monitorConfig();
        $raw = (int) ($cfg['spool_max_bytes'] ?? self::DEFAULT_SPOOL_MAX_BYTES);
        return max(65536, min(10 * 1024 * 1024, $raw));
    }

    public function maxPaths(): int
    {
        $cfg = $this->monitorConfig();
        $raw = (int) ($cfg['max_paths'] ?? self::DEFAULT_MAX_PATHS);
        return max(50, min(5000, $raw));
    }

    public function retentionDays(): int
    {
        $cfg = $this->monitorConfig();
        $raw = (int) ($cfg['retention_days'] ?? self::DEFAULT_RETENTION_DAYS);
        return max(1, min(365, $raw));
    }

    public function burstThreshold(): int
    {
        $cfg = $this->monitorConfig();
        $raw = (int) ($cfg['burst_threshold'] ?? self::DEFAULT_BURST_THRESHOLD);
        return max(3, min(1000, $raw));
    }

    public function spoolPath(): string
    {
        return rtrim(AgentConfig::dataDir($this->config), DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'notfound_spool.ndjson';
    }

    public function statsPath(): string
    {
        return rtrim(AgentConfig::dataDir($this->config), DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'notfound_stats.json';
    }

    public function compactLockPath(): string
    {
        return rtrim(AgentConfig::dataDir($this->config), DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'notfound_compact.lock';
    }

    /**
     * Classifies a normalized 404 path + sanitized metadata into `probe`, `noise`, `seo`, or `unknown`.
     *
     * @return array{category: string, crawler_hit: bool}
     */
    public static function classify(string $normalizedPath, string $referer, string $userAgent): array
    {
        $lowerPath = strtolower($normalizedPath);
        $lowerUa = strtolower($userAgent);
        $crawlerHit = preg_match(
            '/(googlebot|bingbot|duckduckbot|yandexbot|baiduspider|applebot|slurp|semrushbot|ahrefsbot|gptbot|claudebot)/i',
            $lowerUa
        ) === 1;

        // 1. High-confidence attack / scanner probes
        if (
            str_contains($lowerPath, '..')
            || str_contains($lowerPath, '%2e')
            || str_contains($lowerPath, '%00')
            || str_contains($lowerPath, '<script')
            || str_contains($lowerPath, 'union%20select')
            || str_contains($lowerPath, 'union select')
            || preg_match('/\.(?:php[0-9]?|phtml|phar|sql|bak|old|orig|swp|env|ini|log|zip|tar|gz|tgz|rar|7z|sh|cgi|asp|aspx|jsp)$/i', $lowerPath) === 1
        ) {
            return ['category' => 'probe', 'crawler_hit' => $crawlerHit];
        }

        foreach (self::PROBE_PATTERNS as $needle) {
            if (str_contains($lowerPath, $needle)) {
                return ['category' => 'probe', 'crawler_hit' => $crawlerHit];
            }
        }

        // Probing management / internal route prefixes with non-existent paths
        if (
            str_starts_with($lowerPath, '/mcp/')
            || str_starts_with($lowerPath, '/api/')
            || str_starts_with($lowerPath, '/_plugins/')
            || str_starts_with($lowerPath, '/workspace/')
        ) {
            return ['category' => 'probe', 'crawler_hit' => $crawlerHit];
        }

        // 2. Routine browser / convention noise
        if (
            in_array($lowerPath, self::NOISE_PATHS, true)
            || str_starts_with($lowerPath, '/apple-touch-icon')
            || str_starts_with($lowerPath, '/.well-known/')
        ) {
            return ['category' => 'noise', 'crawler_hit' => $crawlerHit];
        }

        // 3. SEO broken-link signal (valid referer or search crawler hitting a clean path)
        if ($referer !== '' || $crawlerHit) {
            return ['category' => 'seo', 'crawler_hit' => $crawlerHit];
        }

        return ['category' => 'unknown', 'crawler_hit' => false];
    }

    /**
     * Normalizes a request path: strips query string, collapses duplicate slashes,
     * removes control chars, and enforces a 160-char cardinality cap.
     */
    public static function normalizePath(string $rawUri): string
    {
        $path = (string) (parse_url($rawUri, PHP_URL_PATH) ?: $rawUri);
        $qPos = strpos($path, '?');
        if ($qPos !== false) {
            $path = substr($path, 0, $qPos);
        }
        $path = preg_replace('/[\x00-\x1F\x7F]+/', '', $path) ?? '';
        $path = str_replace('\\', '/', $path);
        $path = preg_replace('#/+#', '/', $path) ?? '/';
        if ($path === '' || !str_starts_with($path, '/')) {
            $path = '/' . ltrim($path, '/');
        }
        if (strlen($path) > 160) {
            $path = substr($path, 0, 160);
        }
        return $path;
    }

    /**
     * Sanitizes a Referer header: allows http/https only, strips query string & fragment
     * (never captures tokens/secrets in query params), and truncates to 200 chars.
     */
    public static function sanitizeReferer(string $rawReferer): string
    {
        $clean = trim(preg_replace('/[\x00-\x1F\x7F]+/', '', $rawReferer) ?? '');
        if ($clean === '') {
            return '';
        }
        $parts = parse_url($clean);
        if (!is_array($parts) || !isset($parts['scheme'], $parts['host'])) {
            return '';
        }
        $scheme = strtolower((string) $parts['scheme']);
        if ($scheme !== 'http' && $scheme !== 'https') {
            return '';
        }
        $host = strtolower(trim((string) $parts['host']));
        if ($host === '' || preg_match('/^[a-z0-9.-]+$/', $host) !== 1) {
            return '';
        }
        $path = isset($parts['path']) ? (string) $parts['path'] : '/';
        $result = $scheme . '://' . $host . $path;
        return strlen($result) > 200 ? substr($result, 0, 200) : $result;
    }

    /**
     * Appends one sanitized 404 event to the size-capped NDJSON spool (<1 ms, zero SQLite).
     *
     * @param array<string, mixed> $server
     */
    public function record404(array $server, ?string $rawUri = null): bool
    {
        if (!$this->isEnabled() || $this->security->isReadOnly()) {
            return false;
        }

        $spoolPath = $this->spoolPath();
        clearstatcache(true, $spoolPath);
        if (is_file($spoolPath)) {
            $size = @filesize($spoolPath);
            if ($size !== false && $size >= $this->spoolMaxBytes()) {
                return false; // Hard cap reached until next heartbeat compaction
            }
        }

        $dataDir = AgentConfig::dataDir($this->config);
        $this->security->ensureDirectory($dataDir);

        $now = $this->now();
        $host = $this->sanitizeHost((string) ($server['HTTP_HOST'] ?? 'unknown'));
        $uri = $rawUri ?? (string) ($server['REQUEST_URI'] ?? '/');
        $path = self::normalizePath($uri);
        $method = strtoupper(trim((string) ($server['REQUEST_METHOD'] ?? 'GET')));
        if (preg_match('/^[A-Z]{2,10}$/', $method) !== 1) {
            $method = 'GET';
        }
        $referer = self::sanitizeReferer((string) ($server['HTTP_REFERER'] ?? ''));
        $ua = $this->sanitizeUserAgent((string) ($server['HTTP_USER_AGENT'] ?? ''));
        $ipHash = $this->hashClientIp((string) ($server['REMOTE_ADDR'] ?? ''), $now);

        $classification = self::classify($path, $referer, $ua);

        $line = json_encode([
            'ts' => $now,
            'host' => $host,
            'path' => $path,
            'method' => $method,
            'cat' => $classification['category'],
            'crawler' => $classification['crawler_hit'],
            'ref' => $referer,
            'ua' => $ua,
            'ip' => $ipHash,
        ], JSON_UNESCAPED_SLASHES);

        if ($line === false) {
            return false;
        }

        $written = @file_put_contents($spoolPath, $line . "\n", FILE_APPEND | LOCK_EX);
        if ($written !== false) {
            @chmod($spoolPath, 0640);
            return true;
        }
        return false;
    }

    /**
     * Atomically drains `notfound_spool.ndjson` and merges events into bounded
     * `notfound_stats.json` (run automatically during `/_heartbeat` or manually via MCP).
     *
     * @return array<string, mixed>
     */
    public function compactSpool(): array
    {
        if (!$this->isEnabled()) {
            return ['ok' => true, 'skipped' => true, 'reason' => 'notfound_monitor_disabled', 'events_ingested' => 0];
        }
        if ($this->security->isReadOnly()) {
            return ['ok' => true, 'skipped' => true, 'reason' => 'host_read_only', 'events_ingested' => 0];
        }

        $dataDir = AgentConfig::dataDir($this->config);
        $this->security->ensureDirectory($dataDir);

        $lockPath = $this->compactLockPath();
        $lockHandle = @fopen($lockPath, 'c+');
        if ($lockHandle === false) {
            return ['ok' => false, 'skipped' => true, 'reason' => 'lock_open_failed', 'events_ingested' => 0];
        }
        @chmod($lockPath, 0640);

        if (!@flock($lockHandle, LOCK_EX | LOCK_NB)) {
            @fclose($lockHandle);
            return ['ok' => true, 'skipped' => true, 'reason' => 'compact_locked', 'events_ingested' => 0];
        }

        try {
            $now = $this->now();
            $events = $this->drainSpool();
            $stats = $this->readRawStats();
            $pathsMap = is_array($stats['paths'] ?? null) ? $stats['paths'] : [];
            $sourceProbes = is_array($stats['source_probes'] ?? null) ? $stats['source_probes'] : [];

            $cutoff = $now - ($this->retentionDays() * 86400);
            $pruned = 0;

            // Prune expired path records
            foreach ($pathsMap as $k => $entry) {
                if (!is_array($entry) || (int) ($entry['last_seen_ts'] ?? 0) < $cutoff) {
                    unset($pathsMap[$k]);
                    $pruned++;
                }
            }

            // Prune burst probe counters older than 24 hours
            $burstCutoff = $now - 86400;
            foreach ($sourceProbes as $ipKey => $meta) {
                if (!is_array($meta) || (int) ($meta['last_seen_ts'] ?? 0) < $burstCutoff) {
                    unset($sourceProbes[$ipKey]);
                }
            }

            // Merge drained events
            foreach ($events as $ev) {
                $host = (string) ($ev['host'] ?? 'unknown');
                $path = (string) ($ev['path'] ?? '/');
                $key = $host . "\0" . $path;
                $ts = isset($ev['ts']) && is_numeric($ev['ts']) ? (int) $ev['ts'] : $now;
                $cat = in_array((string) ($ev['cat'] ?? 'unknown'), self::ALLOWED_CATEGORIES, true)
                    ? (string) $ev['cat']
                    : 'unknown';
                $crawler = (bool) ($ev['crawler'] ?? false);
                $ref = is_string($ev['ref'] ?? null) ? trim($ev['ref']) : '';
                $ua = is_string($ev['ua'] ?? null) ? trim($ev['ua']) : '';
                $ipHash = is_string($ev['ip'] ?? null) ? trim($ev['ip']) : '';

                if (!isset($pathsMap[$key]) || !is_array($pathsMap[$key])) {
                    $pathsMap[$key] = [
                        'host' => $host,
                        'path' => $path,
                        'category' => $cat,
                        'hit_count' => 0,
                        'first_seen_ts' => $ts,
                        'last_seen_ts' => $ts,
                        'sample_referer' => $ref,
                        'sample_ua' => $ua,
                        'crawler_hit' => $crawler,
                        'sources' => [],
                    ];
                }

                $rec = &$pathsMap[$key];
                $rec['hit_count'] = (int) ($rec['hit_count'] ?? 0) + 1;
                $rec['first_seen_ts'] = min((int) ($rec['first_seen_ts'] ?? $ts), $ts);
                $rec['last_seen_ts'] = max((int) ($rec['last_seen_ts'] ?? $ts), $ts);
                if ($ref !== '') {
                    $rec['sample_referer'] = $ref;
                }
                if ($ua !== '') {
                    $rec['sample_ua'] = $ua;
                }
                if ($crawler) {
                    $rec['crawler_hit'] = true;
                }

                $sources = is_array($rec['sources'] ?? null) ? $rec['sources'] : [];
                if ($ipHash !== '' && !in_array($ipHash, $sources, true) && count($sources) < 32) {
                    $sources[] = $ipHash;
                }
                $rec['sources'] = $sources;

                // Category precedence: probe > noise/seo > unknown (auto-promote recurring clean hits to seo)
                $existingCat = (string) ($rec['category'] ?? 'unknown');
                if ($existingCat === 'probe' || $cat === 'probe') {
                    $rec['category'] = 'probe';
                } elseif ($existingCat === 'noise' || $cat === 'noise') {
                    $rec['category'] = 'noise';
                } elseif (
                    $existingCat === 'seo'
                    || $cat === 'seo'
                    || ($rec['sample_referer'] ?? '') !== ''
                    || ($rec['crawler_hit'] ?? false) === true
                    || (count($sources) >= 2 && (int) $rec['hit_count'] >= 2)
                ) {
                    $rec['category'] = 'seo';
                } else {
                    $rec['category'] = 'unknown';
                }

                if ($rec['category'] === 'probe' && $ipHash !== '') {
                    if (!isset($sourceProbes[$ipHash]) || !is_array($sourceProbes[$ipHash])) {
                        $sourceProbes[$ipHash] = [
                            'ip_hash' => $ipHash,
                            'probe_hits' => 0,
                            'last_seen_ts' => $ts,
                            'sample_path' => $path,
                            'host' => $host,
                        ];
                    }
                    $sourceProbes[$ipHash]['probe_hits'] = (int) ($sourceProbes[$ipHash]['probe_hits'] ?? 0) + 1;
                    $sourceProbes[$ipHash]['last_seen_ts'] = max((int) ($sourceProbes[$ipHash]['last_seen_ts'] ?? $ts), $ts);
                    $sourceProbes[$ipHash]['sample_path'] = $path;
                    $sourceProbes[$ipHash]['host'] = $host;
                }
                unset($rec);
            }

            // Enforce bounded cardinality (max_paths)
            $evicted = 0;
            $maxPaths = $this->maxPaths();
            if (count($pathsMap) > $maxPaths) {
                uasort($pathsMap, static function (array $a, array $b): int {
                    $catScore = static fn(string $c): int => match ($c) {
                        'seo' => 3,
                        'probe' => 2,
                        'unknown' => 1,
                        default => 0,
                    };
                    $sa = $catScore((string) ($a['category'] ?? 'unknown'));
                    $sb = $catScore((string) ($b['category'] ?? 'unknown'));
                    if ($sa !== $sb) {
                        return $sb <=> $sa;
                    }
                    $ha = (int) ($a['hit_count'] ?? 0);
                    $hb = (int) ($b['hit_count'] ?? 0);
                    if ($ha !== $hb) {
                        return $hb <=> $ha;
                    }
                    return ((int) ($b['last_seen_ts'] ?? 0)) <=> ((int) ($a['last_seen_ts'] ?? 0));
                });
                $evicted = count($pathsMap) - $maxPaths;
                $pathsMap = array_slice($pathsMap, 0, $maxPaths, true);
            }

            // Cap source_probes to top 100 burst sources
            if (count($sourceProbes) > 100) {
                uasort($sourceProbes, static fn(array $a, array $b): int => ((int) ($b['probe_hits'] ?? 0)) <=> ((int) ($a['probe_hits'] ?? 0)));
                $sourceProbes = array_slice($sourceProbes, 0, 100, true);
            }

            $updated = [
                'last_compacted_at' => gmdate('c', $now),
                'last_compacted_ts' => $now,
                'paths' => $pathsMap,
                'source_probes' => $sourceProbes,
            ];

            $this->writeRawStats($updated);

            if (count($events) > 0 || $pruned > 0) {
                $this->security->writeAuditLog('notfound.compact', 'ok', [
                    'events_ingested' => count($events),
                    'tracked_paths' => count($pathsMap),
                    'pruned' => $pruned,
                    'evicted' => $evicted,
                ]);
            }

            return [
                'ok' => true,
                'skipped' => false,
                'events_ingested' => count($events),
                'tracked_paths' => count($pathsMap),
                'pruned' => $pruned,
                'evicted' => $evicted,
                'last_compacted_at' => $updated['last_compacted_at'],
            ];
        } finally {
            @flock($lockHandle, LOCK_UN);
            @fclose($lockHandle);
        }
    }

    /**
     * Strictly read-only observability snapshot of compacted 404 SEO & probe metrics.
     *
     * @return array<string, mixed>
     */
    public function getStats(string $category = '', string $host = '', int $limit = 100): array
    {
        $cleanCategory = strtolower(trim($category));
        if ($cleanCategory !== '' && !in_array($cleanCategory, self::ALLOWED_CATEGORIES, true)) {
            $cleanCategory = '';
        }
        $cleanHost = strtolower(trim($host));
        $safeLimit = max(1, min(500, $limit));
        $now = $this->now();

        $spoolPath = $this->spoolPath();
        clearstatcache(true, $spoolPath);
        $spoolBytes = is_file($spoolPath) ? (int) (@filesize($spoolPath) ?: 0) : 0;
        $spoolMax = $this->spoolMaxBytes();

        $raw = $this->readRawStats();
        $pathsMap = is_array($raw['paths'] ?? null) ? $raw['paths'] : [];
        $sourceProbes = is_array($raw['source_probes'] ?? null) ? $raw['source_probes'] : [];

        $totals = [
            'all_hits' => 0,
            'seo_hits' => 0,
            'probe_hits' => 0,
            'noise_hits' => 0,
            'unknown_hits' => 0,
            'seo_paths' => 0,
            'probe_paths' => 0,
            'noise_paths' => 0,
            'unknown_paths' => 0,
            'unique_paths' => 0,
        ];

        $hostsSet = [];
        $referersCount = [];
        $filtered = [];

        foreach ($pathsMap as $entry) {
            if (!is_array($entry)) {
                continue;
            }
            $entryHost = (string) ($entry['host'] ?? 'unknown');
            $entryCat = in_array((string) ($entry['category'] ?? 'unknown'), self::ALLOWED_CATEGORIES, true)
                ? (string) $entry['category']
                : 'unknown';
            $hits = max(0, (int) ($entry['hit_count'] ?? 0));
            $sources = is_array($entry['sources'] ?? null) ? $entry['sources'] : [];
            $ref = is_string($entry['sample_referer'] ?? null) ? $entry['sample_referer'] : '';

            $hostsSet[$entryHost] = true;
            $totals['all_hits'] += $hits;
            $totals['unique_paths']++;
            $totals[$entryCat . '_hits'] += $hits;
            $totals[$entryCat . '_paths']++;

            if ($entryCat === 'seo' && $ref !== '') {
                $referersCount[$ref] = ($referersCount[$ref] ?? 0) + $hits;
            }

            if ($cleanCategory !== '' && $entryCat !== $cleanCategory) {
                continue;
            }
            if ($cleanHost !== '' && strtolower($entryHost) !== $cleanHost) {
                continue;
            }

            $filtered[] = [
                'host' => $entryHost,
                'path' => (string) ($entry['path'] ?? '/'),
                'category' => $entryCat,
                'hit_count' => $hits,
                'unique_sources' => count($sources),
                'first_seen' => gmdate('c', (int) ($entry['first_seen_ts'] ?? $now)),
                'last_seen' => gmdate('c', (int) ($entry['last_seen_ts'] ?? $now)),
                'last_seen_ts' => (int) ($entry['last_seen_ts'] ?? 0),
                'sample_referer' => $ref !== '' ? $ref : null,
                'sample_ua' => is_string($entry['sample_ua'] ?? null) && $entry['sample_ua'] !== '' ? $entry['sample_ua'] : null,
                'crawler_hit' => (bool) ($entry['crawler_hit'] ?? false),
            ];
        }

        usort($filtered, static function (array $a, array $b): int {
            if ($a['hit_count'] !== $b['hit_count']) {
                return $b['hit_count'] <=> $a['hit_count'];
            }
            return $b['last_seen_ts'] <=> $a['last_seen_ts'];
        });

        $threshold = $this->burstThreshold();
        $burstCutoff = $now - 86400;
        $burstAlerts = [];
        foreach ($sourceProbes as $meta) {
            if (!is_array($meta)) {
                continue;
            }
            $probeHits = (int) ($meta['probe_hits'] ?? 0);
            $lastTs = (int) ($meta['last_seen_ts'] ?? 0);
            if ($probeHits >= $threshold && $lastTs >= $burstCutoff) {
                $burstAlerts[] = [
                    'ip_hash' => (string) ($meta['ip_hash'] ?? ''),
                    'probe_hits' => $probeHits,
                    'last_seen' => gmdate('c', $lastTs),
                    'sample_path' => (string) ($meta['sample_path'] ?? '/'),
                    'host' => (string) ($meta['host'] ?? 'unknown'),
                ];
            }
        }
        usort($burstAlerts, static fn(array $a, array $b): int => $b['probe_hits'] <=> $a['probe_hits']);
        $burstAlerts = array_slice($burstAlerts, 0, 20);

        arsort($referersCount, SORT_NUMERIC);
        $topReferers = [];
        foreach (array_slice($referersCount, 0, 10, true) as $refUrl => $count) {
            $topReferers[] = ['referer' => (string) $refUrl, 'hits' => (int) $count];
        }

        $trackedHosts = array_keys($hostsSet);
        sort($trackedHosts, SORT_STRING);

        $pathsOut = array_map(static function (array $row): array {
            unset($row['last_seen_ts']);
            return $row;
        }, array_slice($filtered, 0, $safeLimit));

        return [
            'ok' => true,
            'server_time_utc' => gmdate('c', $now),
            'enabled' => $this->isEnabled(),
            'read_only' => $this->security->isReadOnly(),
            'spool_bytes' => $spoolBytes,
            'spool_max_bytes' => $spoolMax,
            'spool_capped' => $spoolBytes >= $spoolMax,
            'max_paths' => $this->maxPaths(),
            'retention_days' => $this->retentionDays(),
            'burst_threshold' => $threshold,
            'last_compacted_at' => isset($raw['last_compacted_at']) && is_string($raw['last_compacted_at'])
                ? $raw['last_compacted_at']
                : null,
            'totals' => $totals,
            'tracked_hosts' => $trackedHosts,
            'burst_alerts' => $burstAlerts,
            'top_referers' => $topReferers,
            'matched_paths' => count($filtered),
            'paths' => $pathsOut,
        ];
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    private function drainSpool(): array
    {
        $spoolPath = $this->spoolPath();
        if (!is_file($spoolPath)) {
            return [];
        }
        $fp = @fopen($spoolPath, 'c+');
        if ($fp === false) {
            return [];
        }

        $events = [];
        flock($fp, LOCK_EX);
        try {
            $raw = stream_get_contents($fp);
            ftruncate($fp, 0);
            rewind($fp);
            fflush($fp);

            if (is_string($raw) && $raw !== '') {
                $lines = preg_split('/\r\n|\r|\n/', trim($raw)) ?: [];
                foreach ($lines as $line) {
                    $trimmed = trim($line);
                    if ($trimmed === '') {
                        continue;
                    }
                    $decoded = json_decode($trimmed, true);
                    if (is_array($decoded)) {
                        $events[] = $decoded;
                    }
                }
            }
        } finally {
            flock($fp, LOCK_UN);
            fclose($fp);
        }

        return $events;
    }

    /**
     * @return array<string, mixed>
     */
    private function readRawStats(): array
    {
        $statsPath = $this->statsPath();
        if (!is_file($statsPath) || !is_readable($statsPath)) {
            return [];
        }
        $fp = @fopen($statsPath, 'rb');
        if ($fp === false) {
            return [];
        }
        @flock($fp, LOCK_SH);
        $raw = stream_get_contents($fp);
        @flock($fp, LOCK_UN);
        @fclose($fp);
        if (!is_string($raw) || $raw === '') {
            return [];
        }
        $decoded = json_decode($raw, true);
        return is_array($decoded) ? $decoded : [];
    }

    /**
     * @param array<string, mixed> $data
     */
    private function writeRawStats(array $data): void
    {
        $statsPath = $this->statsPath();
        $fp = @fopen($statsPath, 'c+');
        if ($fp === false) {
            return;
        }
        @chmod($statsPath, 0640);
        flock($fp, LOCK_EX);
        try {
            $encoded = json_encode($data, JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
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
    }

    private function sanitizeHost(string $rawHost): string
    {
        $host = strtolower(trim($rawHost));
        $colonPos = strpos($host, ':');
        if ($colonPos !== false) {
            $host = substr($host, 0, $colonPos);
        }
        $host = preg_replace('/[^a-z0-9.-]/', '', $host) ?? '';
        return $host !== '' ? substr($host, 0, 120) : 'unknown';
    }

    private function sanitizeUserAgent(string $rawUa): string
    {
        $clean = trim(preg_replace('/[\x00-\x1F\x7F]+/', ' ', $rawUa) ?? '');
        return strlen($clean) > 120 ? substr($clean, 0, 120) : $clean;
    }

    private function hashClientIp(string $remoteIp, int $now): string
    {
        $ip = trim($remoteIp);
        if ($ip === '') {
            return '';
        }
        $saltSeed = (string) ($this->config['hmac_secret'] ?? $this->config['api_key'] ?? 'papihost-nf');
        $dailySalt = $saltSeed . '|nf|' . gmdate('Y-m-d', $now);
        return substr(hash_hmac('sha256', $ip, $dailySalt), 0, 12);
    }

    /**
     * @return array<string, mixed>
     */
    private function monitorConfig(): array
    {
        return is_array($this->config['notfound_monitor'] ?? null) ? $this->config['notfound_monitor'] : [];
    }

    private function now(): int
    {
        if ($this->clock !== null) {
            return (int) ($this->clock)();
        }
        return time();
    }
}
