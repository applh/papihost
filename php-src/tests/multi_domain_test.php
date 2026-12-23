<?php
declare(strict_types=1);

/**
 * Standalone CLI Verification Suite — PapiHost Multi-Domain Management (Phase 1 & Phase 2, Sprints 1–12)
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
use PapiHost\Domains\DomainStore;
use PapiHost\Domains\DomainZipService;
use PapiHost\Domains\ProxySecurityGuard;
use PapiHost\Domains\ReverseProxyHandler;
use PapiHost\Domains\SingleHtmlHandler;
use PapiHost\Domains\ZipSiteHandler;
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

// =========================================================================
// Phase 2 (Sprints 7–12): ZIP Site + Remote GitHub/HTTPS URL Verification
// =========================================================================

/**
 * Helper to create a real ZIP archive on disk for deterministic CLI tests.
 *
 * @param array<string, string> $entries Map of entry path => content
 * @param array<string, int> $posixModes Optional map of entry path => POSIX mode (e.g. 0120777 for symlink)
 */
function buildTestZip(string $zipPath, array $entries, array $posixModes = []): void
{
    if (is_file($zipPath)) {
        @unlink($zipPath);
    }
    $zip = new \ZipArchive();
    $opened = $zip->open($zipPath, \ZipArchive::CREATE | \ZipArchive::OVERWRITE);
    if ($opened !== true) {
        throw new \RuntimeException('Failed to create test ZIP archive: ' . $zipPath);
    }
    foreach ($entries as $name => $content) {
        $zip->addFromString($name, $content);
        if (isset($posixModes[$name])) {
            $zip->setExternalAttributesName($name, \ZipArchive::OPSYS_UNIX, $posixModes[$name] << 16);
        }
    }
    $zip->close();
}

if (!class_exists(\ZipArchive::class)) {
    assertTrue(false, 'PHP ZipArchive extension is required for Phase 2 tests');
} else {
    // 7. Legacy Phase 1 -> Phase 2 SQLite additive auto-migration
    $legacyDbPath = $tmpRoot . '/storage/data/legacy_phase1.sqlite';
    $legacyPdo = new \PDO('sqlite:' . $legacyDbPath);
    $legacyPdo->setAttribute(\PDO::ATTR_ERRMODE, \PDO::ERRMODE_EXCEPTION);
    $legacyPdo->exec(<<<'SQL'
        CREATE TABLE domains (
            host TEXT PRIMARY KEY,
            enabled INTEGER NOT NULL DEFAULT 1,
            mode TEXT NOT NULL,
            aliases_json TEXT NOT NULL DEFAULT '[]',
            canonical_redirect INTEGER NOT NULL DEFAULT 1,
            cache_public INTEGER NOT NULL DEFAULT 1,
            cache_ttl_sec INTEGER NOT NULL DEFAULT 3600,
            seo_allow_bots INTEGER NOT NULL DEFAULT 0,
            html_sha256 TEXT,
            html_size_bytes INTEGER NOT NULL DEFAULT 0,
            html_updated_at TEXT,
            proxy_target_url TEXT,
            proxy_path_mode TEXT NOT NULL DEFAULT 'passthrough',
            proxy_rewrite_redirects INTEGER NOT NULL DEFAULT 1,
            proxy_timeout_sec INTEGER NOT NULL DEFAULT 12,
            proxy_max_bytes INTEGER NOT NULL DEFAULT 5242880,
            notes TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
    SQL);
    $legacyPdo->exec("INSERT INTO domains (host, enabled, mode, created_at, updated_at) VALUES ('legacy.example.com', 1, 'single_html', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')");
    $legacyPdo = null;

    $migratedStore = new DomainStore($legacyDbPath, 'DELETE');
    $legacyRecord = $migratedStore->findByHost('legacy.example.com');
    assertTrue($legacyRecord !== null && $legacyRecord->mode === DomainRecord::MODE_SINGLE_HTML, 'Preserves legacy Phase 1 domain row across Phase 2 SQLite migration');
    $checkPdo = new \PDO('sqlite:' . $legacyDbPath);
    $cols = $checkPdo->query('PRAGMA table_info(domains)')->fetchAll(\PDO::FETCH_COLUMN, 1);
    $checkPdo = null;
    assertTrue(
        is_array($cols)
        && in_array('zip_docroot', $cols, true)
        && in_array('zip_sha256', $cols, true)
        && in_array('zip_spa_fallback', $cols, true)
        && in_array('zip_source_type', $cols, true)
        && in_array('zip_source_url', $cols, true),
        'Adds all Phase 2 zip_* columns via idempotent ALTER TABLE migration'
    );

    // 8. Chunked staging, SHA-256 mismatch rejection & stale staging TTL pruning
    $siteZipSrc = $tmpRoot . '/fixture_site.zip';
    buildTestZip($siteZipSrc, [
        'site/secret.txt' => 'TOP_SECRET_SIBLING_FILE',
        'site/dist/index.html' => '<!doctype html><html><body><h1>ZIP Site v1</h1></body></html>',
        'site/dist/about/index.html' => '<!doctype html><html><body><h1>About Page</h1></body></html>',
        'site/dist/assets/app.js' => 'console.log("hello zip_site");',
        'site/dist/shell.php' => '<?php echo "blocked"; ?>',
        'site/dist/web.config' => '<configuration/>',
        'site/dist/.env' => 'SECRET=123',
        'site/dist/.htaccess' => 'Deny from all',
        '__MACOSX/site/dist/._index.html' => 'apple-double',
        'site/v2/index.html' => '<!doctype html><html><body><h1>ZIP Site v2 Switched</h1></body></html>',
        'site/v2/style.css' => 'body { color: #0f172a; }',
    ]);
    $siteZipBytes = (string) file_get_contents($siteZipSrc);
    $siteZipSha = hash('sha256', $siteZipBytes);
    $half = (int) floor(strlen($siteZipBytes) / 2);
    $chunk0 = substr($siteZipBytes, 0, $half);
    $chunk1 = substr($siteZipBytes, $half);

    // Seed a stale staged file (> 1 hour old) to verify TTL pruning
    $stagingDir = $tmpRoot . '/storage/domains/_staging';
    @mkdir($stagingDir, 0750, true);
    $staleZip = $stagingDir . '/dzip_0000000000000001.zip';
    $staleJson = $stagingDir . '/dzip_0000000000000001.json';
    file_put_contents($staleZip, 'stale');
    file_put_contents($staleJson, '{}');
    @touch($staleZip, time() - 7200);
    @touch($staleJson, time() - 7200);

    // SHA-256 mismatch must fail closed
    assertThrows(
        static fn() => $manager->stageZip([
            'chunk_index' => 0,
            'total_chunks' => 1,
            'chunk_base64' => base64_encode($siteZipBytes),
            'sha256' => str_repeat('0', 64),
        ]),
        \InvalidArgumentException::class,
        'Rejects staged ZIP upload when SHA-256 checksum does not match'
    );
    assertTrue(!is_file($staleZip) && !is_file($staleJson), 'Prunes stale staged ZIP uploads older than TTL');

    // Valid 2-chunk staging
    $stage0 = $manager->stageZip([
        'chunk_index' => 0,
        'total_chunks' => 2,
        'chunk_base64' => base64_encode($chunk0),
    ]);
    assertTrue(($stage0['complete'] ?? true) === false && is_string($stage0['upload_id'] ?? null), 'Stages chunk 0 of multi-chunk ZIP upload');
    $uploadId = (string) $stage0['upload_id'];

    $stage1 = $manager->stageZip([
        'upload_id' => $uploadId,
        'chunk_index' => 1,
        'total_chunks' => 2,
        'chunk_base64' => base64_encode($chunk1),
        'sha256' => $siteZipSha,
    ]);
    assertTrue(($stage1['complete'] ?? false) === true && ($stage1['sha256'] ?? '') === $siteZipSha, 'Completes chunked ZIP upload and verifies SHA-256');

    // 9. GitHub URL normalization & remote-URL safety guards
    $zipSvc = new DomainZipService($config);
    $ghRoot = $zipSvc->resolveRemoteZipUrl('https://github.com/octocat/hello-world.git');
    assertTrue(
        $ghRoot['source_type'] === DomainRecord::ZIP_SOURCE_GITHUB
        && $ghRoot['download_url'] === 'https://github.com/octocat/hello-world/archive/HEAD.zip',
        'Normalizes GitHub repo URL (.git) to archive/HEAD.zip'
    );
    $ghTree = $zipSvc->resolveRemoteZipUrl('https://github.com/octocat/hello-world/tree/main/site/dist');
    assertTrue(
        $ghTree['download_url'] === 'https://github.com/octocat/hello-world/archive/refs/heads/main.zip'
        && $ghTree['suggested_subpath'] === 'site/dist',
        'Normalizes GitHub /tree/<branch>/<subpath> URL and extracts suggested_subpath'
    );
    $ghRelease = $zipSvc->resolveRemoteZipUrl('https://github.com/octocat/hello-world/releases/download/v1.0/site.zip');
    assertTrue(
        $ghRelease['source_type'] === DomainRecord::ZIP_SOURCE_GITHUB
        && $ghRelease['download_url'] === 'https://github.com/octocat/hello-world/releases/download/v1.0/site.zip',
        'Accepts GitHub Release asset .zip URL'
    );

    // Remote URL safety blocks
    assertThrows(
        static fn() => $zipSvc->resolveRemoteZipUrl('http://github.com/octocat/hello-world'),
        \InvalidArgumentException::class,
        'Blocks non-HTTPS http:// remote ZIP URL'
    );
    assertThrows(
        static fn() => $zipSvc->resolveRemoteZipUrl('https://user:pass@example.com/site.zip'),
        \InvalidArgumentException::class,
        'Blocks embedded credentials in remote ZIP URL'
    );
    assertThrows(
        static fn() => $zipSvc->resolveRemoteZipUrl('https://launch.example.com/site.zip', null, ['launch.example.com']),
        \InvalidArgumentException::class,
        'Blocks self-host remote ZIP URL'
    );
    assertThrows(
        static fn() => $manager->fetchZipFromUrl(
            'https://127.0.0.1/site.zip',
            null,
            null,
            static fn(string $h): array => ['127.0.0.1']
        ),
        \InvalidArgumentException::class,
        'Blocks loopback IP remote ZIP URL'
    );
    assertThrows(
        static fn() => $manager->fetchZipFromUrl(
            'https://metadata.internal/site.zip',
            null,
            null,
            static fn(string $h): array => ['169.254.169.254']
        ),
        \InvalidArgumentException::class,
        'Blocks DNS resolving to cloud metadata IP 169.254.169.254'
    );

    // Redirect to non-HTTPS or private IP must be blocked
    assertThrows(
        static fn() => $manager->fetchZipFromUrl(
            'https://github.com/octocat/hello-world',
            null,
            null,
            static fn(string $h): array => ['140.82.121.4'],
            static fn(string $u, string $h, int $p, string $ip, string $dest, int $max): array => [
                'status' => 302,
                'headers' => ['Location' => 'http://codeload.github.com/octocat/hello-world/zip/HEAD'],
                'bytes_written' => 0,
            ]
        ),
        \InvalidArgumentException::class,
        'Blocks remote ZIP redirect downgrading to http://'
    );
    assertThrows(
        static fn() => $manager->fetchZipFromUrl(
            'https://github.com/octocat/hello-world',
            null,
            null,
            static fn(string $h): array => $h === 'evil.internal' ? ['10.0.0.5'] : ['140.82.121.4'],
            static fn(string $u, string $h, int $p, string $ip, string $dest, int $max): array => [
                'status' => 302,
                'headers' => ['Location' => 'https://evil.internal/archive.zip'],
                'bytes_written' => 0,
            ]
        ),
        \InvalidArgumentException::class,
        'Blocks remote ZIP redirect pointing to RFC1918 private IP'
    );
    assertThrows(
        static fn() => $manager->fetchZipFromUrl(
            'https://github.com/octocat/hello-world',
            null,
            null,
            static fn(string $h): array => ['140.82.121.4'],
            static fn(string $u, string $h, int $p, string $ip, string $dest, int $max): array => [
                'status' => 302,
                'headers' => ['Location' => 'file:///etc/passwd'],
                'bytes_written' => 0,
            ]
        ),
        \InvalidArgumentException::class,
        'Blocks remote ZIP redirect using non-HTTPS file:// scheme'
    );

    // allowed_zip_hosts allowlist check
    $allowlistConfig = $config;
    $allowlistConfig['domains_manager']['allowed_zip_hosts'] = ['github.com', 'codeload.github.com'];
    $allowlistSvc = new DomainZipService($allowlistConfig);
    assertThrows(
        static fn() => $allowlistSvc->fetchZipFromUrl(
            'https://releases.unlisted.example.org/site.zip',
            null,
            null,
            [],
            static fn(string $h): array => ['93.184.216.34']
        ),
        \InvalidArgumentException::class,
        'Enforces domains_manager.allowed_zip_hosts allowlist on remote ZIP fetch'
    );

    // Valid remote GitHub URL fetch with 302 redirect to codeload.github.com + suggested_subpath auto-match
    $ghArchiveSrc = $tmpRoot . '/fixture_github_repo.zip';
    buildTestZip($ghArchiveSrc, [
        'hello-world-main/README.md' => '# Hello',
        'hello-world-main/docs/index.html' => '<!doctype html><html><body><h1>GitHub Docs</h1></body></html>',
    ]);
    $ghArchiveBytes = (string) file_get_contents($ghArchiveSrc);
    $ghFetch = $manager->fetchZipFromUrl(
        'https://github.com/octocat/hello-world/tree/main/docs',
        null,
        hash('sha256', $ghArchiveBytes),
        static fn(string $h): array => ['140.82.121.4'],
        static function (string $url, string $host, int $port, string $ip, string $dest, int $max) use ($ghArchiveBytes): array {
            if ($host === 'github.com') {
                return [
                    'status' => 302,
                    'headers' => ['Location' => 'https://codeload.github.com/octocat/hello-world/zip/refs/heads/main'],
                    'bytes_written' => 0,
                ];
            }
            file_put_contents($dest, $ghArchiveBytes);
            return [
                'status' => 200,
                'headers' => ['Content-Type' => 'application/zip'],
                'bytes_written' => strlen($ghArchiveBytes),
            ];
        }
    );
    assertTrue(
        ($ghFetch['source_type'] ?? '') === DomainRecord::ZIP_SOURCE_GITHUB
        && ($ghFetch['redirects'] ?? -1) === 1
        && ($ghFetch['suggested_docroot'] ?? '') === 'hello-world-main/docs',
        'Downloads GitHub /tree/<branch>/<subpath> via validated HTTPS redirect and auto-matches wrapper subpath'
    );

    // 10. Folder inspection & static-only warnings
    $insp = $manager->inspectZip($uploadId);
    assertTrue(
        in_array('site/dist', $insp['candidate_docroots'] ?? [], true)
        && in_array('site/v2', $insp['candidate_docroots'] ?? [], true),
        'Detects multiple index.html candidate document roots in staged ZIP'
    );
    assertTrue(
        ($insp['suggested_docroot'] ?? '') === 'site/dist',
        'Prioritizes preferred build folder (site/dist) as suggested_docroot'
    );
    $folderNamesPresent = true;
    foreach (($insp['folders'] ?? []) as $f) {
        if (!isset($f['name']) || !is_string($f['name']) || $f['name'] === '') {
            $folderNamesPresent = false;
            break;
        }
    }
    assertTrue($folderNamesPresent && count($insp['folders'] ?? []) >= 4, 'Includes non-empty name label on every inspected folder entry');
    $warningsText = implode(' | ', $insp['warnings'] ?? []);
    assertTrue(
        str_contains($warningsText, 'executable')
        && str_contains($warningsText, 'dotfile')
        && str_contains($warningsText, '__MACOSX'),
        'Emits static-only skip warnings for scripts/config, dotfiles, and __MACOSX metadata'
    );

    // 11. Adversarial ZIP rejection (Zip Slip, POSIX symlink, duplicate entry, Zip Bomb limits)
    $slipZip = $tmpRoot . '/evil_slip.zip';
    buildTestZip($slipZip, ['../../evil.html' => '<h1>pwn</h1>']);
    assertThrows(
        static fn() => $zipSvc->inspectZipFolders($slipZip),
        \InvalidArgumentException::class,
        'Rejects Zip Slip traversal entry (../../evil.html)'
    );

    $symlinkZip = $tmpRoot . '/evil_symlink.zip';
    buildTestZip($symlinkZip, ['dist/link.html' => '/etc/passwd'], ['dist/link.html' => 0120777]);
    assertThrows(
        static fn() => $zipSvc->inspectZipFolders($symlinkZip),
        \InvalidArgumentException::class,
        'Rejects POSIX symlink entry inside ZIP archive'
    );

    $dupZip = $tmpRoot . '/evil_dup.zip';
    $dz = new \ZipArchive();
    $dz->open($dupZip, \ZipArchive::CREATE | \ZipArchive::OVERWRITE);
    $dz->addFromString('dist/index.html', '<h1>first</h1>');
    $dz->addFromString('./dist/index.html', '<h1>shadow</h1>');
    $dz->close();
    assertThrows(
        static fn() => $zipSvc->inspectZipFolders($dupZip),
        \InvalidArgumentException::class,
        'Rejects duplicate normalized ZIP entry path smuggling'
    );

    $tightCfg = $config;
    $tightCfg['domains_manager']['max_zip_files'] = 100;
    $tightCfg['domains_manager']['max_zip_uncompressed_bytes'] = 1024 * 1024;
    $tightSvc = new DomainZipService($tightCfg);
    $bombZip = $tmpRoot . '/evil_bomb.zip';
    $manyEntries = [];
    for ($n = 0; $n < 105; $n++) {
        $manyEntries["dist/f{$n}.txt"] = 'x';
    }
    buildTestZip($bombZip, $manyEntries);
    assertThrows(
        static fn() => $tightSvc->inspectZipFolders($bombZip),
        \InvalidArgumentException::class,
        'Rejects ZIP archive exceeding max_zip_files ceiling'
    );

    // 12. Publish zip_site, nested docroot confinement, Tier-1 cache warm-up, ETag/304, sibling/script 404
    $pub = $manager->publishZip([
        'host' => 'zip.example.com',
        'upload_id' => $uploadId,
        'zip_docroot' => 'site/dist',
        'zip_spa_fallback' => false,
        'cache_public' => true,
        'cache_ttl_sec' => 1800,
        'seo_allow_bots' => true,
    ]);
    assertTrue(
        ($pub['created'] ?? false) === true
        && ($pub['zip_docroot'] ?? '') === 'site/dist'
        && is_file($tmpRoot . '/storage/domains/zip.example.com/site.zip'),
        'Publishes zip_site domain atomically to storage/domains/<host>/site.zip'
    );

    $zipRootPlan = $fc->prepareFrontSiteResponse('/', [
        'REQUEST_METHOD' => 'GET',
        'HTTP_HOST' => 'zip.example.com',
    ]);
    assertTrue(
        $zipRootPlan !== null
        && $zipRootPlan['status'] === 200
        && is_string($zipRootPlan['cached_path'])
        && is_file($zipRootPlan['cached_path'])
        && str_contains((string) file_get_contents($zipRootPlan['cached_path']), 'ZIP Site v1'),
        'Serves / from nested zip_docroot (site/dist) and warms Tier-1 PublicPageCache'
    );

    $zipEtag = $zipRootPlan['headers']['ETag'] ?? '';
    $zip304 = $fc->prepareFrontSiteResponse('/', [
        'REQUEST_METHOD' => 'GET',
        'HTTP_HOST' => 'zip.example.com',
        'HTTP_IF_NONE_MATCH' => $zipEtag,
    ]);
    assertTrue($zip304 !== null && $zip304['status'] === 304, 'Returns 304 Not Modified for zip_site when ETag matches');

    $zipAbout = $fc->prepareFrontSiteResponse('/about', [
        'REQUEST_METHOD' => 'GET',
        'HTTP_HOST' => 'zip.example.com',
    ]);
    assertTrue(
        $zipAbout !== null
        && $zipAbout['status'] === 200
        && is_string($zipAbout['cached_path'])
        && str_contains((string) file_get_contents($zipAbout['cached_path']), 'About Page'),
        'Resolves clean directory URL /about to <zip_docroot>/about/index.html'
    );

    $zipJs = $fc->prepareFrontSiteResponse('/assets/app.js', [
        'REQUEST_METHOD' => 'GET',
        'HTTP_HOST' => 'zip.example.com',
    ]);
    assertTrue(
        $zipJs !== null
        && $zipJs['status'] === 200
        && str_contains(strtolower((string) ($zipJs['headers']['Content-Type'] ?? '')), 'javascript'),
        'Serves static JS asset from ZIP with JavaScript Content-Type'
    );

    foreach (['/../secret.txt', '/secret.txt', '/site/secret.txt', '/shell.php', '/web.config', '/.env', '/.htaccess'] as $blockedUri) {
        $blockedPlan = $fc->prepareFrontSiteResponse($blockedUri, [
            'REQUEST_METHOD' => 'GET',
            'HTTP_HOST' => 'zip.example.com',
        ]);
        assertTrue(
            $blockedPlan !== null
            && ($blockedPlan['status'] === 404 || $blockedPlan['status'] === 400)
            && ($blockedPlan['cached_path'] ?? null) === null,
            "Blocks {$blockedUri} on zip_site without writing to public cache"
        );
    }

    // 13. Instant setZipDocroot() switch + cache purge & zip_spa_fallback
    $oldZipCachePath = (string) $zipRootPlan['cached_path'];
    $switched = $manager->setZipDocroot('zip.example.com', 'site/v2', true);
    assertTrue(
        ($switched['zip_docroot'] ?? '') === 'site/v2'
        && ($switched['zip_spa_fallback'] ?? false) === true
        && !is_file($oldZipCachePath),
        'Switches zip_docroot to site/v2 without re-upload and purges PublicPageCache immediately'
    );

    $v2Plan = $fc->prepareFrontSiteResponse('/', [
        'REQUEST_METHOD' => 'GET',
        'HTTP_HOST' => 'zip.example.com',
    ]);
    assertTrue(
        $v2Plan !== null
        && $v2Plan['status'] === 200
        && is_string($v2Plan['cached_path'])
        && str_contains((string) file_get_contents($v2Plan['cached_path']), 'ZIP Site v2 Switched'),
        'Serves updated content from new zip_docroot (site/v2)'
    );

    $spaPlan = $fc->prepareFrontSiteResponse('/pricing/enterprise', [
        'REQUEST_METHOD' => 'GET',
        'HTTP_HOST' => 'zip.example.com',
    ]);
    assertTrue(
        $spaPlan !== null
        && $spaPlan['status'] === 200
        && ($spaPlan['headers']['X-PapiHost-SPA-Fallback'] ?? '') === '1'
        && ($spaPlan['cached_path'] ?? null) === null,
        'Serves SPA fallback for extensionless 404 without polluting PublicPageCache'
    );

    $spaMissingAsset = $fc->prepareFrontSiteResponse('/assets/missing.js', [
        'REQUEST_METHOD' => 'GET',
        'HTTP_HOST' => 'zip.example.com',
    ]);
    assertTrue(
        $spaMissingAsset !== null && $spaMissingAsset['status'] === 404,
        'Returns 404 for missing file with extension even when zip_spa_fallback is enabled'
    );

    // 14. Root-Admin MCP RBAC for papihost_domains_zip_*
    $memberDeniedZip = $mcp->handleJsonRpc(
        ['jsonrpc' => '2.0', 'id' => 10, 'method' => 'tools/call', 'params' => ['name' => 'papihost_domains_zip_inspect', 'arguments' => ['host' => 'zip.example.com']]],
        ['tier' => 'member', 'actor' => 'alice', 'scope' => ['kind' => 'member', 'member_id' => 'alice']],
        $security,
        $config,
        $app
    );
    assertTrue(($memberDeniedZip['result']['isError'] ?? false) === true, 'Denies member tier from papihost_domains_zip_inspect');

    $adminDeniedZip = $mcp->handleJsonRpc(
        ['jsonrpc' => '2.0', 'id' => 11, 'method' => 'tools/call', 'params' => ['name' => 'papihost_domains_zip_publish', 'arguments' => ['host' => 'zip.example.com', 'upload_id' => 'dzip_0000000000000001']]],
        ['tier' => 'admin', 'actor' => 'delegated-admin', 'scope' => ['kind' => 'admin']],
        $security,
        $config,
        $app
    );
    assertTrue(($adminDeniedZip['result']['isError'] ?? false) === true, 'Denies delegated admin tier from papihost_domains_zip_publish');

    $rootZipInspect = $mcp->handleJsonRpc(
        ['jsonrpc' => '2.0', 'id' => 12, 'method' => 'tools/call', 'params' => ['name' => 'papihost_domains_zip_inspect', 'arguments' => ['host' => 'zip.example.com']]],
        ['tier' => 'root_admin', 'actor' => 'root', 'scope' => ['kind' => 'admin']],
        $security,
        $config,
        $app
    );
    assertTrue(($rootZipInspect['result']['isError'] ?? true) === false, 'Allows root_admin tier to call papihost_domains_zip_inspect');

    $roConfig = $config;
    $roConfig['read_only'] = true;
    $roSecurity = new Security($roConfig);
    $roDeniedDocroot = $mcp->handleJsonRpc(
        ['jsonrpc' => '2.0', 'id' => 13, 'method' => 'tools/call', 'params' => ['name' => 'papihost_domains_zip_set_docroot', 'arguments' => ['host' => 'zip.example.com', 'zip_docroot' => 'site/dist']]],
        ['tier' => 'root_admin', 'actor' => 'root', 'scope' => ['kind' => 'admin']],
        $roSecurity,
        $roConfig,
        $app
    );
    assertTrue(($roDeniedDocroot['result']['isError'] ?? false) === true, 'Blocks papihost_domains_zip_set_docroot when host is read_only=true');

    // 15. deleteDomain() removes site.zip and public cache cleanly
    $deleted = $manager->deleteDomain('zip.example.com');
    assertTrue(
        ($deleted['deleted'] ?? false) === true
        && !is_file($tmpRoot . '/storage/domains/zip.example.com/site.zip')
        && !is_dir($tmpRoot . '/public/cache/public/zip.example.com'),
        'Deletes zip_site domain along with storage/domains/<host>/site.zip and public cache'
    );
}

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
