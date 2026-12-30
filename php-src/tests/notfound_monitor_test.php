<?php
declare(strict_types=1);

/**
 * Standalone PHP 8.1+ CLI test suite for NotFoundMonitor (404 spool, classification,
 * privacy sanitization, size capping, compaction, burst alerts, and retention pruning).
 *
 * Run on a PHP 8.1+ host:
 *   php php-src/tests/notfound_monitor_test.php
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit("CLI only\n");
}

require_once dirname(__DIR__) . '/bootstrap.php';

use PapiHost\NotFoundMonitor;
use PapiHost\Security;

function nfAssert(bool $condition, string $message): void
{
    if (!$condition) {
        fwrite(STDERR, "FAIL: {$message}\n");
        exit(1);
    }
}

$tmpRoot = sys_get_temp_dir() . '/papihost_nf_test_' . bin2hex(random_bytes(6));
$dataDir = $tmpRoot . '/data';
$siteDir = $tmpRoot . '/site';
mkdir($dataDir, 0750, true);
mkdir($siteDir, 0750, true);

try {
    $now = 1767090000; // Deterministic UTC timestamp
    $clock = static function () use (&$now): int {
        return $now;
    };

    $config = [
        'api_key' => 'pk_test_notfound',
        'hmac_secret' => '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        'site_root' => $siteDir,
        'data_dir' => $dataDir,
        'backup_dir' => $tmpRoot . '/backups',
        'read_only' => false,
        'notfound_monitor' => [
            'enabled' => true,
            'spool_max_bytes' => 65536,
            'max_paths' => 50,
            'retention_days' => 30,
            'burst_threshold' => 4,
        ],
    ];

    $security = new Security($config);
    $monitor = new NotFoundMonitor($security, $config, $clock);

    // 1. Path & referer sanitization strips query strings and secrets
    nfAssert(
        NotFoundMonitor::normalizePath('/old-pricing?token=secret123&utm=abc') === '/old-pricing',
        'normalizePath must strip query strings'
    );
    nfAssert(
        NotFoundMonitor::normalizePath('//blog///post-1') === '/blog/post-1',
        'normalizePath must collapse duplicate slashes'
    );
    nfAssert(
        NotFoundMonitor::sanitizeReferer('https://applh.com/docs/intro?api_key=leak#top') === 'https://applh.com/docs/intro',
        'sanitizeReferer must strip query strings and fragments'
    );
    nfAssert(
        NotFoundMonitor::sanitizeReferer('javascript:alert(1)') === '',
        'sanitizeReferer must reject non-http(s) schemes'
    );

    // 2. Classification checks
    $cProbe = NotFoundMonitor::classify('/wp-login.php', '', 'python-requests/2.31');
    nfAssert($cProbe['category'] === 'probe', 'wp-login.php must classify as probe');

    $cEnv = NotFoundMonitor::classify('/.env', '', 'curl/8.0');
    nfAssert($cEnv['category'] === 'probe', '/.env must classify as probe');

    $cNoise = NotFoundMonitor::classify('/favicon.ico', '', 'Mozilla/5.0');
    nfAssert($cNoise['category'] === 'noise', '/favicon.ico must classify as noise');

    $cSeo = NotFoundMonitor::classify('/old-pricing', 'https://applh.com/home', 'Mozilla/5.0');
    nfAssert($cSeo['category'] === 'seo', 'Clean path with referer must classify as seo');

    $cCrawler = NotFoundMonitor::classify('/moved-article', '', 'Mozilla/5.0 (compatible; Googlebot/2.1)');
    nfAssert($cCrawler['category'] === 'seo' && $cCrawler['crawler_hit'] === true, 'Googlebot clean 404 must classify as seo + crawler_hit');

    $cUnknown = NotFoundMonitor::classify('/random-typo-123', '', 'Mozilla/5.0');
    nfAssert($cUnknown['category'] === 'unknown', 'Single clean path without referer/crawler must start as unknown');

    // 3. Record events into spool (including raw IP privacy check + burst probes + recurring unknown->seo promotion)
    $monitor->record404([
        'HTTP_HOST' => 'applh.com',
        'REQUEST_URI' => '/old-pricing?secret=dontstore',
        'REQUEST_METHOD' => 'GET',
        'HTTP_REFERER' => 'https://applh.com/pricing?session=dontstore',
        'HTTP_USER_AGENT' => 'Mozilla/5.0 (compatible; Googlebot/2.1)',
        'REMOTE_ADDR' => '198.51.100.22',
    ]);

    // Recurring unknown from 2 different IPs should promote to SEO on compaction
    $monitor->record404([
        'HTTP_HOST' => 'applh.com',
        'REQUEST_URI' => '/legacy-guide',
        'REQUEST_METHOD' => 'GET',
        'HTTP_USER_AGENT' => 'Mozilla/5.0',
        'REMOTE_ADDR' => '198.51.100.31',
    ]);
    $monitor->record404([
        'HTTP_HOST' => 'applh.com',
        'REQUEST_URI' => '/legacy-guide',
        'REQUEST_METHOD' => 'GET',
        'HTTP_USER_AGENT' => 'Mozilla/5.0',
        'REMOTE_ADDR' => '198.51.100.32',
    ]);

    // Burst scanner hitting 5 probe paths from one IP
    foreach (['/wp-login.php', '/.env', '/.git/config', '/phpmyadmin/index.php', '/xmlrpc.php'] as $probePath) {
        $monitor->record404([
            'HTTP_HOST' => 'applh.com',
            'REQUEST_URI' => $probePath,
            'REQUEST_METHOD' => 'GET',
            'HTTP_USER_AGENT' => 'ScannerBot/1.0',
            'REMOTE_ADDR' => '203.0.113.99',
        ]);
    }

    // Verify raw IP and query secrets never exist in spool file
    $spoolRaw = (string) file_get_contents($monitor->spoolPath());
    nfAssert(!str_contains($spoolRaw, '198.51.100.22'), 'Spool must never store raw client IP');
    nfAssert(!str_contains($spoolRaw, '203.0.113.99'), 'Spool must never store raw scanner IP');
    nfAssert(!str_contains($spoolRaw, 'dontstore'), 'Spool must never store query-string secrets');

    // 4. Compact spool and verify stats
    $compact = $monitor->compactSpool();
    nfAssert(($compact['ok'] ?? false) === true, 'compactSpool must succeed');
    nfAssert(($compact['events_ingested'] ?? 0) === 8, 'compactSpool must ingest all 8 events');
    nfAssert(filesize($monitor->spoolPath()) === 0, 'Spool must be truncated after compaction');

    $stats = $monitor->getStats();
    nfAssert(($stats['totals']['all_hits'] ?? 0) === 8, 'Total hits must be 8');
    nfAssert(($stats['totals']['seo_paths'] ?? 0) === 2, 'SEO paths must include /old-pricing and promoted /legacy-guide');
    nfAssert(($stats['totals']['probe_hits'] ?? 0) === 5, 'Probe hits must be 5');
    nfAssert(count($stats['burst_alerts'] ?? []) === 1, 'Scanner with 5 probe hits >= threshold 4 must trigger 1 burst alert');
    nfAssert(($stats['burst_alerts'][0]['probe_hits'] ?? 0) === 5, 'Burst alert probe_hits must be 5');
    nfAssert(count($stats['top_referers'] ?? []) === 1, 'Top referers must contain sanitized pricing page');
    nfAssert(($stats['top_referers'][0]['referer'] ?? '') === 'https://applh.com/pricing', 'Top referer must have query string stripped');

    // 5. Category filter check
    $seoOnly = $monitor->getStats('seo', 'applh.com', 50);
    nfAssert(count($seoOnly['paths'] ?? []) === 2, 'SEO category filter must return 2 paths');

    // 6. Retention pruning after 31 days
    $now += 31 * 86400;
    $prunedRes = $monitor->compactSpool();
    nfAssert(($prunedRes['pruned'] ?? 0) === 7, 'All 7 expired paths must be pruned after retention_days');
    $afterPrune = $monitor->getStats();
    nfAssert(($afterPrune['totals']['unique_paths'] ?? -1) === 0, 'No paths should remain after pruning');

    echo "PASS: all NotFoundMonitor assertions succeeded.\n";
} finally {
    // Cleanup temp directory
    $it = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($tmpRoot, FilesystemIterator::SKIP_DOTS),
        RecursiveIteratorIterator::CHILD_FIRST
    );
    foreach ($it as $file) {
        if ($file->isDir()) {
            @rmdir($file->getPathname());
        } else {
            @unlink($file->getPathname());
        }
    }
    @rmdir($tmpRoot);
}
