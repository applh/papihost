<?php
declare(strict_types=1);

/**
 * Standalone CLI Verification Suite — PapiHost Multi-Domain Management (Sprints 1–6)
 *
 * Run on any PHP 8.1+ host (including IONOS SSH):
 *   php php-src/tests/multi_domain_test.php
 */

require_once dirname(__DIR__) . '/bootstrap.php';

use PapiHost\Application;
use PapiHost\Cache\CacheConfig;
use PapiHost\Cache\DomainRegistry;
use PapiHost\Cache\PublicPageCache;
use PapiHost\Domains\DomainManager;
use PapiHost\Domains\DomainRecord;
use PapiHost\Domains\ProxySecurityGuard;
use PapiHost\Domains\ReverseProxyHandler;
use PapiHost\Domains\SingleHtmlHandler;
use PapiHost\FrontController;
use PapiHost\McpServer;
use PapiHost\Security;
use PapiHost\SeoControl;

$passed = 0;
$failed = 0;

function assertTrue(bool $cond, string $message): void
{
    global $passed, $failed;
    if ($cond) {
        $passed++;
        echo "[PASS] {$message}\n";
    } else {
        $failed++;
        echo "[FAIL] {$message}\n";
    }
}

function assertThrows(callable $fn, string $expectedClass, string $message): void
{
    try {
        $fn();
        assertTrue(false, "{$message} (expected {$expectedClass}, none thrown)");
    } catch (\Throwable $e) {
        assertTrue($e instanceof $expectedClass, "{$message} (caught " . get_class($e) . ")");
    }
}

$tmpRoot = sys_get_temp_dir() . '/papihost_md_test_' . bin2hex(random_bytes(4));
@mkdir($tmpRoot . '/storage/data', 0750, true);
@mkdir($tmpRoot . '/storage/domains', 0750, true);
@mkdir($tmpRoot . '/storage/cache', 0750, true);
@mkdir($tmpRoot . '/public/cache/public', 0755, true);
@mkdir($tmpRoot . '/config', 0750, true);

$config = [
    'api_key' => 'test_key',
    'hmac_secret' => str_repeat('a', 64),
    'site_root' => $tmpRoot . '/site',
    'data_dir' => $tmpRoot . '/storage/data',
    'backup_dir' => $tmpRoot . '/storage/backups',
    'workspaces_dir' => $tmpRoot . '/storage/workspaces',
    'read_only' => false,
    'management_hosts' => ['admin.applh.com', 'applh.com'],
    'domains_manager' => [
        'storage_dir' => $tmpRoot . '/storage/domains',
        'sqlite_path' => $tmpRoot . '/storage/data/domains.sqlite',
        'max_html_bytes' => 65536,
    ],
    'cache' => [
        'enabled' => true,
        'storage_dir' => $tmpRoot . '/storage/cache',
        'public_cache_dir' => $tmpRoot . '/public/cache/public',
        'domains_cache_file' => $tmpRoot . '/config/domains.cache.php',
        'public_bypass_enabled' => true,
        'sqlite_journal_mode' => 'DELETE',
    ],
    'seo' => ['allow_bots' => false],
    'domains' => [],
];

$security = new Security($config);
$manager = new DomainManager($security, $config);

// 1. Single-HTML domain creation, OPcache compilation & alias collision check
$res1 = $manager->upsertDomain([
    'host' => 'Launch.Example.com',
    'mode' => DomainRecord::MODE_SINGLE_HTML,
    'aliases' => ['www.launch.example.com'],
    'canonical_redirect' => true,
    'cache_public' => true,
    'cache_ttl_sec' => 1800,
    'seo_allow_bots' => true,
    'html' => '<!doctype html><html><body><h1>Hello IONOS</h1></body></html>',
]);
assertTrue($res1['created'] === true, 'Creates new single_html domain');
assertTrue($res1['domain']['host'] === 'launch.example.com', 'Normalizes hostname to lowercase');
assertTrue($res1['compiled_hosts'] === 2, 'Compiles primary host + alias into DomainRegistry');

assertThrows(
    static fn() => $manager->upsertDomain([
        'host' => 'other.example.com',
        'mode' => DomainRecord::MODE_SINGLE_HTML,
        'aliases' => ['www.launch.example.com'],
    ]),
    \InvalidArgumentException::class,
    'Rejects duplicate alias across domains'
);

// 2. Single-HTML serving, ETag 304, canonical alias 301, and cache warm + purge
$fc = new FrontController($config);
$htmlPlan = $fc->prepareFrontSiteResponse('/', [
    'REQUEST_METHOD' => 'GET',
    'HTTP_HOST' => 'launch.example.com',
    'QUERY_STRING' => '',
]);
assertTrue($htmlPlan !== null && $htmlPlan['status'] === 200, 'Serves single_html domain with HTTP 200');
assertTrue(is_string($htmlPlan['cached_path']) && is_file($htmlPlan['cached_path']), 'Warms PublicPageCache for single_html domain');

$etag = $htmlPlan['headers']['ETag'] ?? '';
$notModPlan = $fc->prepareFrontSiteResponse('/', [
    'REQUEST_METHOD' => 'GET',
    'HTTP_HOST' => 'launch.example.com',
    'HTTP_IF_NONE_MATCH' => $etag,
]);
assertTrue($notModPlan !== null && $notModPlan['status'] === 304, 'Returns 304 Not Modified when ETag matches');

$aliasPlan = $fc->prepareFrontSiteResponse('/promo', [
    'REQUEST_METHOD' => 'GET',
    'HTTP_HOST' => 'www.launch.example.com',
    'HTTPS' => 'on',
    'QUERY_STRING' => 'ref=test',
]);
assertTrue(
    $aliasPlan !== null
    && $aliasPlan['status'] === 301
    && ($aliasPlan['headers']['Location'] ?? '') === 'https://launch.example.com/promo?ref=test',
    'Redirects alias hostname to primary canonical host with 301'
);

$subpath404 = $fc->prepareFrontSiteResponse('/missing-page', [
    'REQUEST_METHOD' => 'GET',
    'HTTP_HOST' => 'launch.example.com',
]);
assertTrue($subpath404 !== null && $subpath404['status'] === 404, 'Returns 404 on unknown subpath for single_html domain');

// Updating HTML must immediately purge cached file
$oldCachePath = (string) $htmlPlan['cached_path'];
$manager->setHtml('launch.example.com', '<!doctype html><html><body><h1>Updated v2</h1></body></html>');
assertTrue(!is_file($oldCachePath), 'Purges PublicPageCache immediately on setHtml()');

// 3. ProxySecurityGuard IPv4/IPv6 private, loopback, metadata & self-host checks
assertTrue(ProxySecurityGuard::isPublicIp('93.184.216.34') === true, 'Allows public IPv4');
assertTrue(ProxySecurityGuard::isPublicIp('127.0.0.1') === false, 'Blocks loopback IPv4');
assertTrue(ProxySecurityGuard::isPublicIp('10.0.0.5') === false, 'Blocks RFC1918 10/8');
assertTrue(ProxySecurityGuard::isPublicIp('172.16.4.2') === false, 'Blocks RFC1918 172.16/12');
assertTrue(ProxySecurityGuard::isPublicIp('192.168.1.10') === false, 'Blocks RFC1918 192.168/16');
assertTrue(ProxySecurityGuard::isPublicIp('169.254.169.254') === false, 'Blocks cloud metadata 169.254.169.254');
assertTrue(ProxySecurityGuard::isPublicIp('100.64.0.1') === false, 'Blocks CGNAT 100.64/10');
assertTrue(ProxySecurityGuard::isPublicIp('::1') === false, 'Blocks IPv6 loopback');
assertTrue(ProxySecurityGuard::isPublicIp('fc00::1') === false, 'Blocks IPv6 unique-local');
assertTrue(ProxySecurityGuard::isPublicIp('fe80::1') === false, 'Blocks IPv6 link-local');
assertTrue(ProxySecurityGuard::isPublicIp('::ffff:127.0.0.1') === false, 'Blocks IPv4-mapped loopback IPv6');

assertThrows(
    static fn() => ProxySecurityGuard::validateTargetUrlSyntax('ftp://example.com'),
    \InvalidArgumentException::class,
    'Rejects non-http/https proxy scheme'
);
assertThrows(
    static fn() => ProxySecurityGuard::validateTargetUrlSyntax('https://user:pass@example.com'),
    \InvalidArgumentException::class,
    'Rejects embedded credentials in proxy URL'
);
assertThrows(
    static fn() => ProxySecurityGuard::validateTargetUrlSyntax('https://launch.example.com', ['launch.example.com']),
    \InvalidArgumentException::class,
    'Rejects self-proxying to managed domain'
);

// 4. ReverseProxyHandler with injected deterministic DNS & transport
$manager->upsertDomain([
    'host' => 'app.example.com',
    'mode' => DomainRecord::MODE_PROXY,
    'proxy_target_url' => 'https://upstream.partner.org',
    'proxy_path_mode' => DomainRecord::PATH_MODE_PASSTHROUGH,
    'proxy_rewrite_redirects' => true,
    'cache_public' => true,
    'cache_ttl_sec' => 120,
    'seo_allow_bots' => false,
]);

$mockDns = static fn(string $host): array => ['93.184.216.34'];
$mockTransport = static function (array $req): array {
    if (str_contains((string) $req['url'], '/old')) {
        return [
            'status' => 302,
            'headers' => [
                'Location' => 'https://upstream.partner.org/new-home?ok=1',
                'Set-Cookie' => 'secret=1; HttpOnly',
            ],
            'body' => '',
        ];
    }
    return [
        'status' => 200,
        'headers' => [
            'Content-Type' => 'text/html; charset=utf-8',
            'Set-Cookie' => 'session=should-be-stripped',
            'Connection' => 'keep-alive',
        ],
        'body' => '<html><body>Proxied OK from ' . $req['pinned_ip'] . '</body></html>',
    ];
};

$proxyPlan = $fc->prepareFrontSiteResponse('/docs/start', [
    'REQUEST_METHOD' => 'GET',
    'HTTP_HOST' => 'app.example.com',
    'HTTPS' => 'on',
    'QUERY_STRING' => '',
], $mockTransport, $mockDns);

assertTrue($proxyPlan !== null && $proxyPlan['status'] === 200, 'Proxies GET request through pinned IP');
assertTrue(!isset($proxyPlan['headers']['Set-Cookie']), 'Strips Set-Cookie from read-only proxied response');
assertTrue(!isset($proxyPlan['headers']['Connection']), 'Strips hop-by-hop Connection header');
assertTrue(($proxyPlan['headers']['X-Robots-Tag'] ?? '') === 'noindex, nofollow, noarchive', 'Applies per-domain noindex header');

$redirectPlan = $fc->prepareFrontSiteResponse('/old', [
    'REQUEST_METHOD' => 'GET',
    'HTTP_HOST' => 'app.example.com',
    'HTTPS' => 'on',
], $mockTransport, $mockDns);
assertTrue(
    $redirectPlan !== null
    && $redirectPlan['status'] === 302
    && ($redirectPlan['headers']['Location'] ?? '') === 'https://app.example.com/new-home?ok=1',
    'Rewrites upstream Location redirect to hosted domain'
);

$postBlocked = $fc->prepareFrontSiteResponse('/submit', [
    'REQUEST_METHOD' => 'POST',
    'HTTP_HOST' => 'app.example.com',
], $mockTransport, $mockDns);
assertTrue($postBlocked !== null && $postBlocked['status'] === 405, 'Rejects POST on read-only proxy with 405');

$loopBlocked = $fc->prepareFrontSiteResponse('/', [
    'REQUEST_METHOD' => 'GET',
    'HTTP_HOST' => 'app.example.com',
    'HTTP_VIA' => '1.1 papihost-proxy',
], $mockTransport, $mockDns);
assertTrue($loopBlocked !== null && $loopBlocked['status'] === 508, 'Rejects proxy loop Via header with 508');

// 5. Management-plane isolation & host-aware SeoControl
assertTrue(FrontController::isManagementHost($config, ['HTTP_HOST' => 'admin.applh.com']) === true, 'Allows configured management host');
assertTrue(FrontController::isManagementHost($config, ['HTTP_HOST' => 'launch.example.com']) === false, 'Blocks non-management host from /api and /mcp');

$seo = new SeoControl($config);
$registry = new DomainRegistry(CacheConfig::fromArray($config));
$robotsLaunch = $seo->buildRobotsTxt($registry->resolveHost('launch.example.com'), 'launch.example.com');
$robotsProxy = $seo->buildRobotsTxt($registry->resolveHost('app.example.com'), 'app.example.com');
assertTrue(str_contains($robotsLaunch, 'https://launch.example.com/sitemap.xml'), 'Host-aware robots.txt emits domain sitemap when seo_allow_bots=true');
assertTrue(str_contains($robotsProxy, 'Disallow: /'), 'Host-aware robots.txt disallows crawling when seo_allow_bots=false');

// 6. MCP RBAC: root_admin permitted, admin & member denied on papihost_domains_*
$mcp = new McpServer();
$app = new Application();
$adminDenied = $mcp->handleJsonRpc(
    ['jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/call', 'params' => ['name' => 'papihost_domains_list', 'arguments' => []]],
    ['tier' => 'admin', 'actor' => 'delegated-admin', 'scope' => ['kind' => 'admin']],
    $security,
    $config,
    $app
);
assertTrue(($adminDenied['result']['isError'] ?? false) === true, 'Denies delegated admin tier from papihost_domains_list');

$rootAllowed = $mcp->handleJsonRpc(
    ['jsonrpc' => '2.0', 'id' => 2, 'method' => 'tools/call', 'params' => ['name' => 'papihost_domains_list', 'arguments' => []]],
    ['tier' => 'root_admin', 'actor' => 'root', 'scope' => ['kind' => 'admin']],
    $security,
    $config,
    $app
);
assertTrue(($rootAllowed['result']['isError'] ?? true) === false, 'Allows root_admin tier to call papihost_domains_list');

// Cleanup temporary test directory
$it = new \RecursiveIteratorIterator(
    new \RecursiveDirectoryIterator($tmpRoot, \FilesystemIterator::SKIP_DOTS),
    \RecursiveIteratorIterator::CHILD_FIRST
);
foreach ($it as $file) {
    $file->isDir() ? @rmdir($file->getPathname()) : @unlink($file->getPathname());
}
@rmdir($tmpRoot);

echo "\nMulti-Domain Test Summary: {$passed} passed, {$failed} failed.\n";
exit($failed === 0 ? 0 : 1);
