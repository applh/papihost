<?php
declare(strict_types=1);

/**
 * Sprint 5 CLI Verification Suite — PapiHost PHP Cache Subsystem
 *
 * Tests:
 * 1. PublicPageCache multi-domain isolation, URI normalization, atomic writes, and 0755 subdirs.
 * 2. PublicPageCache forbidden extension (.php/.phtml/.phar), dotfile, query string, traversal,
 *    and symlink rejection (fail-closed CacheSecurityException, 0 files created).
 * 3. PublicPageCache purgePath() (with empty subdir pruning) and purgeDomain() isolation
 *    (preserving sibling domains and public/cache/public/.htaccess).
 * 4. FrontController prioritized route matching (/mcp, /api, /api/<action>, /robots.txt,
 *    /sitemap.xml, /workspace/{member_id}/files/{entry_path}, front_site, script subdir offsets).
 * 5. FrontController Stage-1 multi-domain front-site delivery via DomainRegistry:
 *    static file resolution, ETag/304 Not Modified, HEAD, PublicPageCache population on miss,
 *    alias host caching, query-string bypass guard, and .php/dotfile/symlink rejection.
 * 6. FrontController Stage-1 workspace file delivery:
 *    403 no-store on unauthorized, 200 private CacheEntry on authorized (never touching public cache),
 *    404 on missing entry, 400 on CacheSecurityException (symlink / Zip Bomb), 405 on POST.
 * 7. IONOS Apache 2.4 public/.htaccess and config/config.example.php structural verification.
 *
 * Usage:
 *   php php-src/tests/sprint5_test.php
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit("CLI only.\n");
}

require_once dirname(__DIR__) . '/bootstrap.php';

use PapiHost\Cache\CacheConfig;
use PapiHost\Cache\CacheSecurityException;
use PapiHost\Cache\DomainRegistry;
use PapiHost\Cache\HttpFileResponder;
use PapiHost\Cache\PublicPageCache;
use PapiHost\FrontController;

$passed = 0;
$failed = 0;

/**
 * @param callable(): void $fn
 */
function runTest(string $name, callable $fn): void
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

function assertSame(mixed $expected, mixed $actual, string $message = ''): void
{
    if ($expected !== $actual) {
        $prefix = $message !== '' ? ($message . ' — ') : '';
        throw new \RuntimeException(
            sprintf(
                '%sExpected %s, got %s.',
                $prefix,
                var_export($expected, true),
                var_export($actual, true)
            )
        );
    }
}

function assertTrue(bool $condition, string $message): void
{
    if (!$condition) {
        throw new \RuntimeException($message);
    }
}

/**
 * @param callable(): void $fn
 */
function assertThrows(string $expectedClass, callable $fn, string $message): void
{
    try {
        $fn();
    } catch (\Throwable $e) {
        if ($e instanceof $expectedClass) {
            return;
        }
        throw new \RuntimeException(
            sprintf(
                '%s — Expected exception %s, got %s: %s',
                $message,
                $expectedClass,
                get_class($e),
                $e->getMessage()
            )
        );
    }

    throw new \RuntimeException(sprintf('%s — Expected exception %s was not thrown.', $message, $expectedClass));
}

function makeTempDir(string $prefix): string
{
    $dir = sys_get_temp_dir() . DIRECTORY_SEPARATOR . $prefix . '_' . bin2hex(random_bytes(6));
    if (!mkdir($dir, 0750, true) && !is_dir($dir)) {
        throw new \RuntimeException("Unable to create temp test directory: {$dir}");
    }
    return $dir;
}

function removeTempDir(string $dir): void
{
    if (!is_dir($dir)) {
        return;
    }
    $items = scandir($dir);
    if ($items === false) {
        return;
    }
    foreach ($items as $item) {
        if ($item === '.' || $item === '..') {
            continue;
        }
        $path = $dir . DIRECTORY_SEPARATOR . $item;
        if (is_dir($path) && !is_link($path)) {
            removeTempDir($path);
        } else {
            @unlink($path);
        }
    }
    @rmdir($dir);
}

/**
 * Counts all files (excluding directories) recursively under $dir.
 */
function countFilesRecursive(string $dir): int
{
    if (!is_dir($dir)) {
        return 0;
    }
    $count = 0;
    $items = scandir($dir);
    if ($items === false) {
        return 0;
    }
    foreach ($items as $item) {
        if ($item === '.' || $item === '..') {
            continue;
        }
        $path = $dir . DIRECTORY_SEPARATOR . $item;
        if (is_dir($path) && !is_link($path)) {
            $count += countFilesRecursive($path);
        } else {
            $count++;
        }
    }
    return $count;
}

// ---------------------------------------------------------------------------
// 1. PublicPageCache: Multi-Domain Isolation, Atomic Write & Auto-Created Subdirs
// ---------------------------------------------------------------------------
runTest('PublicPageCache isolates domains, maps / to index.html, creates 0755 subdirs, and writes atomically', static function (): void {
    $tmpDir = makeTempDir('papihost_s5_pubcache');

    try {
        $publicDir = $tmpDir . DIRECTORY_SEPARATOR . 'public' . DIRECTORY_SEPARATOR . 'cache' . DIRECTORY_SEPARATOR . 'public';
        $config = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'storage' . DIRECTORY_SEPARATOR . 'cache',
                'public_cache_dir' => $publicDir,
            ],
        ]);
        $cache = new PublicPageCache($config);

        // Cache miss returns null
        assertSame(null, $cache->getFilePath('alpha.example.com', '/'), 'Cold root path returns null');
        assertSame(null, $cache->getFilePath('alpha.example.com', '/assets/app.css'), 'Cold asset returns null');

        // Put root '/', trailing-slash '/blog/', and nested asset '/assets/v1/app.css'
        $alphaHome = $cache->put('Alpha.Example.COM:443', '/', '<h1>Alpha Home</h1>');
        $alphaBlog = $cache->put('alpha.example.com', '/blog/', '<h1>Alpha Blog</h1>');
        $alphaCss = $cache->put('alpha.example.com', '/assets/v1/app.css', 'body{color:#111}');
        $betaHome = $cache->put('beta.example.com', '/', '<h1>Beta Home</h1>');

        assertTrue(str_ends_with(str_replace('\\', '/', $alphaHome), '/alpha.example.com/index.html'), 'Root maps to {host}/index.html');
        assertTrue(str_ends_with(str_replace('\\', '/', $alphaBlog), '/alpha.example.com/blog/index.html'), 'Trailing slash maps to blog/index.html');
        assertTrue(str_ends_with(str_replace('\\', '/', $alphaCss), '/alpha.example.com/assets/v1/app.css'), 'Nested asset path preserved');
        assertTrue(str_ends_with(str_replace('\\', '/', $betaHome), '/beta.example.com/index.html'), 'Beta domain isolated');

        // Verify content & multi-domain isolation
        assertSame('<h1>Alpha Home</h1>', file_get_contents((string) $cache->getFilePath('alpha.example.com', '/')), 'Alpha home content');
        assertSame('<h1>Beta Home</h1>', file_get_contents((string) $cache->getFilePath('beta.example.com', '/')), 'Beta home content');
        assertSame('<h1>Alpha Blog</h1>', file_get_contents((string) $cache->getFilePath('alpha.example.com', '/blog/')), 'Alpha blog content');
        assertSame('body{color:#111}', file_get_contents((string) $cache->getFilePath('alpha.example.com', '/assets/v1/app.css')), 'Alpha CSS content');
        assertSame(null, $cache->getFilePath('beta.example.com', '/assets/v1/app.css'), 'Alpha asset must not bleed into Beta');

        // Verify overwrite replaces atomically and leaves no leftover .tmp.* files
        $cache->put('alpha.example.com', '/', '<h1>Alpha Home v2</h1>');
        assertSame('<h1>Alpha Home v2</h1>', file_get_contents((string) $cache->getFilePath('alpha.example.com', '/')), 'Atomic overwrite updated content');

        $alphaFiles = scandir(dirname($alphaHome)) ?: [];
        foreach ($alphaFiles as $f) {
            assertTrue(!str_starts_with($f, '.tmp.'), "No leftover temp file found: {$f}");
        }

        // Verify subdirectory permissions (0755 on POSIX)
        if (PHP_OS_FAMILY !== 'Windows') {
            $perms = fileperms(dirname($alphaCss)) & 0777;
            assertSame(0755, $perms, 'Auto-created subdirectories use mode 0755');
        }

        // Verify putFromFile() streaming mirror
        $srcFile = $tmpDir . DIRECTORY_SEPARATOR . 'banner.svg';
        file_put_contents($srcFile, '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
        $mirrored = $cache->putFromFile('beta.example.com', '/img/banner.svg', $srcFile);
        assertSame('<svg xmlns="http://www.w3.org/2000/svg"></svg>', file_get_contents($mirrored), 'putFromFile() mirrored content accurately');
    } finally {
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 2. PublicPageCache: Forbidden Extensions, Traversal, Query Strings & Dotfiles
// ---------------------------------------------------------------------------
runTest('PublicPageCache rejects .php/.phtml/.phar, dotfiles, query strings, traversal, and bad hosts', static function (): void {
    $tmpDir = makeTempDir('papihost_s5_forbidden');

    try {
        $publicDir = $tmpDir . DIRECTORY_SEPARATOR . 'cache_public';
        $config = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
                'public_cache_dir' => $publicDir,
            ],
        ]);
        $cache = new PublicPageCache($config);

        $badUris = [
            '/index.php',
            '/shell.phtml',
            '/payload.phar',
            '/legacy.php8',
            '/nested/evil.PHP',
            '/uploads/avatar.php.jpg',
            '/.htaccess',
            '/.env',
            '/sub/.secret.html',
            '/../escape.html',
            '/a/../../escape.html',
            '/%2e%2e/escape.html',
            '/page.html?foo=bar',
            '/page.html#frag',
            '/back\\slash.html',
            "/null\0byte.html",
            'relative/no-leading-slash.html',
        ];

        foreach ($badUris as $badUri) {
            assertThrows(
                CacheSecurityException::class,
                static function () use ($cache, $badUri): void {
                    $cache->put('example.com', $badUri, 'blocked');
                },
                "put() must reject unsafe URI '{$badUri}'"
            );
            assertThrows(
                CacheSecurityException::class,
                static function () use ($cache, $badUri): void {
                    $cache->getFilePath('example.com', $badUri);
                },
                "getFilePath() must reject unsafe URI '{$badUri}'"
            );
        }

        $badHosts = [
            '',
            '../evil',
            'a..b.com',
            '-bad.com',
            'bad-.com',
            'host/with/slash',
            'host:99999',
            "evil.com\r\nX-Inject: 1",
        ];

        foreach ($badHosts as $badHost) {
            assertThrows(
                CacheSecurityException::class,
                static function () use ($cache, $badHost): void {
                    $cache->put($badHost, '/index.html', 'blocked');
                },
                "put() must reject unsafe host '{$badHost}'"
            );
            assertThrows(
                CacheSecurityException::class,
                static function () use ($cache, $badHost): void {
                    $cache->purgeDomain($badHost);
                },
                "purgeDomain() must reject unsafe host '{$badHost}'"
            );
        }

        assertSame(0, countFilesRecursive($publicDir), 'No files may be created after rejected writes');
    } finally {
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 3. PublicPageCache: purgePath() and purgeDomain() Isolation
// ---------------------------------------------------------------------------
runTest('PublicPageCache purgePath() and purgeDomain() clean targets accurately without touching siblings or .htaccess', static function (): void {
    $tmpDir = makeTempDir('papihost_s5_purge');

    try {
        $publicDir = $tmpDir . DIRECTORY_SEPARATOR . 'public_cache';
        mkdir($publicDir, 0755, true);
        $htaccessPath = $publicDir . DIRECTORY_SEPARATOR . '.htaccess';
        file_put_contents($htaccessPath, "Options -ExecCGI\n");

        $config = new CacheConfig([
            'cache' => [
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'cache',
                'public_cache_dir' => $publicDir,
            ],
        ]);
        $cache = new PublicPageCache($config);

        $cache->put('alpha.example.com', '/', 'alpha-home');
        $cache->put('alpha.example.com', '/docs/guide/intro.html', 'alpha-intro');
        $cache->put('alpha.example.com', '/assets/app.css', 'alpha-css');
        $cache->put('beta.example.com', '/', 'beta-home');
        $cache->put('beta.example.com', '/assets/main.js', 'beta-js');

        // purgePath removes single file and prunes empty nested dirs
        assertSame(true, $cache->purgePath('alpha.example.com', '/docs/guide/intro.html'), 'First purgePath returns true');
        assertSame(false, $cache->purgePath('alpha.example.com', '/docs/guide/intro.html'), 'Second purgePath returns false');
        assertSame(null, $cache->getFilePath('alpha.example.com', '/docs/guide/intro.html'), 'Purged file is absent');
        assertSame(false, is_dir($publicDir . '/alpha.example.com/docs'), 'Empty nested docs/ directory pruned');
        assertTrue($cache->getFilePath('alpha.example.com', '/assets/app.css') !== null, 'Sibling file in alpha preserved');

        // purgeDomain deletes remaining 2 files in alpha.example.com and leaves beta.example.com + .htaccess intact
        $deletedAlpha = $cache->purgeDomain('alpha.example.com');
        assertSame(2, $deletedAlpha, 'purgeDomain(alpha) returns exact count of remaining deleted files');
        assertSame(false, is_dir($publicDir . '/alpha.example.com'), 'Purged alpha domain directory removed');
        assertSame(0, $cache->purgeDomain('alpha.example.com'), 'Repeat purgeDomain returns 0');

        assertTrue(is_file($htaccessPath), 'public/cache/public/.htaccess MUST remain intact after domain purge');
        assertSame('beta-home', file_get_contents((string) $cache->getFilePath('beta.example.com', '/')), 'Beta home untouched');
        assertSame('beta-js', file_get_contents((string) $cache->getFilePath('beta.example.com', '/assets/main.js')), 'Beta JS untouched');

        $deletedBeta = $cache->purgeDomain('beta.example.com');
        assertSame(2, $deletedBeta, 'purgeDomain(beta) returns 2');
        assertTrue(is_file($htaccessPath), 'public/cache/public/.htaccess still intact after all domains purged');
    } finally {
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 4. FrontController: Route Matching & Priority Verification
// ---------------------------------------------------------------------------
runTest('FrontController preserves prioritized system routes and matches /workspace/{member_id}/files/{entry_path}', static function (): void {
    // Prioritized system routes
    assertSame(['type' => 'mcp'], FrontController::matchRoute('/mcp'), '/mcp route');
    assertSame(['type' => 'mcp'], FrontController::matchRoute('/anything', ['__route' => 'mcp']), '__route=mcp priority');
    assertSame(['type' => 'api', 'action' => null], FrontController::matchRoute('/api'), '/api route');
    assertSame(['type' => 'api', 'action' => null], FrontController::matchRoute('/anything', ['__route' => 'api']), '__route=api priority');
    assertSame(['type' => 'api', 'action' => 'health'], FrontController::matchRoute('/api/health'), '/api/health route');
    assertSame(['type' => 'api', 'action' => 'cron.run'], FrontController::matchRoute('/api/cron.run'), '/api/cron.run route');
    assertSame(['type' => 'robots'], FrontController::matchRoute('/robots.txt'), '/robots.txt route');
    assertSame(['type' => 'robots'], FrontController::matchRoute('/anything', ['__seo' => 'robots']), '__seo=robots priority');
    assertSame(['type' => 'sitemap'], FrontController::matchRoute('/sitemap.xml'), '/sitemap.xml route');
    assertSame(['type' => 'sitemap'], FrontController::matchRoute('/anything', ['__seo' => 'sitemap']), '__seo=sitemap priority');

    // Stage-1 private workspace delivery route
    assertSame(
        ['type' => 'workspace_file', 'member_id' => 'ada-dev', 'entry_path' => 'assets/app.css'],
        FrontController::matchRoute('/workspace/ada-dev/files/assets/app.css'),
        'Workspace file route matched'
    );
    assertSame(
        ['type' => 'workspace_file', 'member_id' => 'ada-dev', 'entry_path' => 'docs/my report.pdf'],
        FrontController::matchRoute('/workspace/ada-dev/files/docs/my%20report.pdf'),
        'URL-encoded workspace entry decoded'
    );

    // Front-site / landing fallback routes
    assertSame(['type' => 'front_site', 'path' => '/'], FrontController::matchRoute('/'), 'Root falls into front_site');
    assertSame(['type' => 'front_site', 'path' => '/index.php'], FrontController::matchRoute('/index.php'), '/index.php falls into front_site');
    assertSame(['type' => 'front_site', 'path' => '/assets/app.css'], FrontController::matchRoute('/assets/app.css'), 'Static asset falls into front_site');

    // Request path resolution with subdirectory SCRIPT_NAME and trailing slash preservation
    assertSame(
        '/api/health',
        FrontController::resolveRequestPath(['REQUEST_URI' => '/sub/api/health?x=1', 'SCRIPT_NAME' => '/sub/index.php']),
        'Subdirectory SCRIPT_NAME stripped in resolveRequestPath()'
    );
    assertSame(
        '/about/',
        FrontController::resolveRawUriPath(['REQUEST_URI' => '/about/?ref=nav', 'SCRIPT_NAME' => '/index.php']),
        'Trailing slash preserved in resolveRawUriPath()'
    );
});

// ---------------------------------------------------------------------------
// 5. FrontController Stage-1 Multi-Domain Front-Site, ETag/304 & PublicPageCache
// ---------------------------------------------------------------------------
runTest('FrontController resolves configured domains via DomainRegistry, handles ETag/304, populates PublicPageCache, and blocks unsafe files', static function (): void {
    $tmpDir = makeTempDir('papihost_s5_frontsite');

    try {
        $siteAlpha = $tmpDir . DIRECTORY_SEPARATOR . 'site_alpha';
        mkdir($siteAlpha . DIRECTORY_SEPARATOR . 'assets', 0755, true);
        mkdir($siteAlpha . DIRECTORY_SEPARATOR . 'about', 0755, true);

        file_put_contents($siteAlpha . DIRECTORY_SEPARATOR . 'index.html', '<!doctype html><h1>Alpha Site</h1>');
        file_put_contents($siteAlpha . DIRECTORY_SEPARATOR . 'about' . DIRECTORY_SEPARATOR . 'index.html', '<h1>About Alpha</h1>');
        file_put_contents($siteAlpha . DIRECTORY_SEPARATOR . 'assets' . DIRECTORY_SEPARATOR . 'app.css', 'body { margin: 0; }');
        // Forbidden files placed inside public_root must NEVER be served or cached
        file_put_contents($siteAlpha . DIRECTORY_SEPARATOR . 'secret.php', '<?php echo "secret";');
        file_put_contents($siteAlpha . DIRECTORY_SEPARATOR . '.env', 'SECRET=1');

        // Outside file + symlink inside public_root must NEVER escape
        $outsideFile = $tmpDir . DIRECTORY_SEPARATOR . 'outside.txt';
        file_put_contents($outsideFile, 'outside-secret');
        if (function_exists('symlink')) {
            @symlink($outsideFile, $siteAlpha . DIRECTORY_SEPARATOR . 'leak.txt');
        }

        $publicCacheDir = $tmpDir . DIRECTORY_SEPARATOR . 'public' . DIRECTORY_SEPARATOR . 'cache' . DIRECTORY_SEPARATOR . 'public';
        $config = [
            'cache' => [
                'enabled' => true,
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'storage' . DIRECTORY_SEPARATOR . 'cache',
                'public_cache_dir' => $publicCacheDir,
                'domains_cache_file' => $tmpDir . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'domains.cache.php',
                'public_bypass_enabled' => true,
                'public_default_ttl_sec' => 1800,
            ],
            'domains' => [
                'alpha.example.com' => [
                    'app' => 'landing',
                    'public_root' => $siteAlpha,
                    'cache_public' => true,
                    'aliases' => ['www.alpha.example.com'],
                ],
            ],
        ];

        $controller = new FrontController($config);
        $publicCache = new PublicPageCache(CacheConfig::fromArray($config));

        // 5a. Registered domain '/' serves index.html (200) and populates PublicPageCache
        $homePlan = $controller->prepareFrontSiteResponse('/', [
            'REQUEST_METHOD' => 'GET',
            'HTTP_HOST' => 'alpha.example.com',
            'QUERY_STRING' => '',
        ]);
        assertTrue(is_array($homePlan), 'Registered domain "/" must resolve');
        assertSame(200, $homePlan['status']);
        assertSame(true, $homePlan['sendBody']);
        assertSame('text/html', $homePlan['headers']['Content-Type']);
        assertSame('public, max-age=1800', $homePlan['headers']['Cache-Control']);
        assertSame('nosniff', $homePlan['headers']['X-Content-Type-Options']);
        assertTrue(isset($homePlan['headers']['ETag']) && str_starts_with($homePlan['headers']['ETag'], '"'), 'Strong ETag emitted');
        assertTrue($homePlan['cached_path'] !== null && is_file($homePlan['cached_path']), 'PublicPageCache populated on miss');
        assertSame(
            '<!doctype html><h1>Alpha Site</h1>',
            file_get_contents((string) $publicCache->getFilePath('alpha.example.com', '/')),
            'Cached index.html matches source'
        );

        // 5b. Conditional 304 Not Modified via If-None-Match
        $etag304 = $controller->prepareFrontSiteResponse('/', [
            'REQUEST_METHOD' => 'GET',
            'HTTP_HOST' => 'alpha.example.com',
            'QUERY_STRING' => '',
            'HTTP_IF_NONE_MATCH' => $homePlan['headers']['ETag'],
        ]);
        assertTrue(is_array($etag304), '304 plan returned');
        assertSame(304, $etag304['status'], 'Matching If-None-Match returns 304');
        assertSame(false, $etag304['sendBody'], '304 omits body');

        // 5c. HEAD request returns 200 without body
        $headPlan = $controller->prepareFrontSiteResponse('/assets/app.css', [
            'REQUEST_METHOD' => 'HEAD',
            'HTTP_HOST' => 'www.alpha.example.com', // Alias host!
            'QUERY_STRING' => '',
        ]);
        assertTrue(is_array($headPlan), 'Alias host resolves static asset');
        assertSame(200, $headPlan['status']);
        assertSame(false, $headPlan['sendBody'], 'HEAD omits body');
        assertSame('text/css', $headPlan['headers']['Content-Type']);
        assertTrue(
            $publicCache->getFilePath('www.alpha.example.com', '/assets/app.css') !== null,
            'Alias host cached under its own HTTP_HOST directory for Apache bypass'
        );

        // 5d. Clean directory URL '/about' resolves '/about/index.html'
        $aboutPlan = $controller->prepareFrontSiteResponse('/about', [
            'REQUEST_METHOD' => 'GET',
            'HTTP_HOST' => 'alpha.example.com',
            'QUERY_STRING' => '',
        ]);
        assertTrue(is_array($aboutPlan), 'Clean directory URL /about resolves');
        assertSame('/about/index.html', $aboutPlan['cache_uri']);
        assertSame(200, $aboutPlan['status']);

        // 5e. Non-empty QUERY_STRING serves file but does NOT write to PublicPageCache
        $qsPlan = $controller->prepareFrontSiteResponse('/assets/app.css', [
            'REQUEST_METHOD' => 'GET',
            'HTTP_HOST' => 'alpha.example.com',
            'QUERY_STRING' => 'v=123',
        ]);
        assertTrue(is_array($qsPlan), 'Asset with query string still served');
        assertSame(null, $qsPlan['cached_path'], 'Non-empty query string skips PublicPageCache population');
        assertSame(null, $publicCache->getFilePath('alpha.example.com', '/assets/app.css'), 'No public cache entry created when query string present');

        // 5f. Unregistered host, POST method, .php, .env, traversal, and symlink escape all fall through (return null)
        assertSame(null, $controller->prepareFrontSiteResponse('/', ['REQUEST_METHOD' => 'GET', 'HTTP_HOST' => 'unknown.example.org']), 'Unregistered host returns null');
        assertSame(null, $controller->prepareFrontSiteResponse('/', ['REQUEST_METHOD' => 'POST', 'HTTP_HOST' => 'alpha.example.com']), 'POST falls through to LandingPage');
        assertSame(null, $controller->prepareFrontSiteResponse('/secret.php', ['REQUEST_METHOD' => 'GET', 'HTTP_HOST' => 'alpha.example.com']), '.php in public_root blocked');
        assertSame(null, $controller->prepareFrontSiteResponse('/.env', ['REQUEST_METHOD' => 'GET', 'HTTP_HOST' => 'alpha.example.com']), 'Dotfile in public_root blocked');
        assertSame(null, $controller->prepareFrontSiteResponse('/../outside.txt', ['REQUEST_METHOD' => 'GET', 'HTTP_HOST' => 'alpha.example.com']), 'Traversal blocked');
        if (is_link($siteAlpha . DIRECTORY_SEPARATOR . 'leak.txt')) {
            assertSame(null, $controller->prepareFrontSiteResponse('/leak.txt', ['REQUEST_METHOD' => 'GET', 'HTTP_HOST' => 'alpha.example.com']), 'Symlink escape blocked');
        }
    } finally {
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 6. FrontController Stage-1 Private Workspace Delivery (/workspace/{id}/files/{path})
// ---------------------------------------------------------------------------
runTest('FrontController enforces 403/404/400/405/200 on /workspace/{member_id}/files/{entry_path} without polluting public cache', static function (): void {
    if (!class_exists(\ZipArchive::class) || !extension_loaded('pdo_sqlite')) {
        return;
    }

    $tmpDir = makeTempDir('papihost_s5_workspace');

    try {
        $workspacesDir = $tmpDir . DIRECTORY_SEPARATOR . 'storage' . DIRECTORY_SEPARATOR . 'workspaces';
        $vfsDir = $workspacesDir . DIRECTORY_SEPARATOR . 'ada-dev' . DIRECTORY_SEPARATOR . 'vfs';
        mkdir($vfsDir, 0750, true);

        $zipPath = $vfsDir . DIRECTORY_SEPARATOR . 'workspace.zip';
        $zip = new \ZipArchive();
        assertTrue($zip->open($zipPath, \ZipArchive::CREATE | \ZipArchive::OVERWRITE) === true, 'Create temp workspace ZIP');
        $zip->addFromString('pages/report.html', '<h1>Private Report</h1>');
        // Add a POSIX symlink entry inside the ZIP to trigger CacheSecurityException -> 400
        $zip->addFromString('evil/link.txt', '/etc/passwd');
        $zip->setExternalAttributesName('evil/link.txt', \ZipArchive::OPSYS_UNIX, (0120777 << 16));
        $zip->close();

        $publicCacheDir = $tmpDir . DIRECTORY_SEPARATOR . 'public' . DIRECTORY_SEPARATOR . 'cache' . DIRECTORY_SEPARATOR . 'public';
        $adaToken = 'ph_mcp_ada_' . str_repeat('a', 24);
        $bobToken = 'ph_mcp_bob_' . str_repeat('b', 24);

        $config = [
            'workspaces_dir' => $workspacesDir,
            'mcp' => [
                'enabled' => true,
                'tokens' => [
                    ['label' => 'Ada', 'token' => $adaToken, 'scope' => 'member', 'member_id' => 'ada-dev'],
                    ['label' => 'Bob', 'token' => $bobToken, 'scope' => 'member', 'member_id' => 'bob-dev'],
                ],
            ],
            'cache' => [
                'enabled' => true,
                'storage_dir' => $tmpDir . DIRECTORY_SEPARATOR . 'storage' . DIRECTORY_SEPARATOR . 'cache',
                'public_cache_dir' => $publicCacheDir,
                'workspaces_dir' => $workspacesDir,
            ],
        ];

        $controller = new FrontController($config);

        // 6a. Unauthenticated -> 403 Forbidden with Cache-Control: no-store
        $unauth = $controller->prepareWorkspaceFileResponse('ada-dev', 'pages/report.html', [
            'REQUEST_METHOD' => 'GET',
        ]);
        assertSame(403, $unauth['status'], 'Unauthenticated workspace request returns 403');
        assertTrue(str_contains($unauth['headers']['Cache-Control'] ?? '', 'no-store'), '403 includes no-store');

        // 6b. Cross-member token (Bob requesting Ada) -> 403 Forbidden
        $crossMember = $controller->prepareWorkspaceFileResponse('ada-dev', 'pages/report.html', [
            'REQUEST_METHOD' => 'GET',
            'HTTP_AUTHORIZATION' => 'Bearer ' . $bobToken,
        ]);
        assertSame(403, $crossMember['status'], 'Cross-member token returns 403');

        // 6c. Authorized Ada requesting valid entry -> 200 + private CacheEntry + attachment header
        $ok = $controller->prepareWorkspaceFileResponse('ada-dev', 'pages/report.html', [
            'REQUEST_METHOD' => 'GET',
            'HTTP_HOST' => 'alpha.example.com',
            'HTTP_AUTHORIZATION' => 'Bearer ' . $adaToken,
        ]);
        assertSame(200, $ok['status'], 'Authorized member request returns 200');
        assertTrue($ok['entry'] !== null && $ok['store'] !== null && $ok['config'] !== null, 'CacheEntry returned');
        assertSame('<h1>Private Report</h1>', $ok['entry']->blobData, 'Extracted content matches ZIP');

        $responder = new HttpFileResponder($ok['store'], $ok['config']);
        $httpPlan = $responder->prepareResponse($ok['entry'], true, null, false, ['REQUEST_METHOD' => 'GET']);
        assertSame('private, no-cache, must-revalidate', $httpPlan['headers']['Cache-Control'], 'Workspace response is strictly private');
        assertSame('Cookie, Authorization', $httpPlan['headers']['Vary'], 'Workspace response sets Vary');
        assertTrue(str_starts_with($httpPlan['headers']['Content-Disposition'] ?? '', 'attachment;'), 'Private HTML forces attachment');

        // 6d. Authorized Ada requesting missing entry -> 404 Not Found (no-store)
        $missing = $controller->prepareWorkspaceFileResponse('ada-dev', 'pages/does-not-exist.txt', [
            'REQUEST_METHOD' => 'GET',
            'HTTP_AUTHORIZATION' => 'Bearer ' . $adaToken,
        ]);
        assertSame(404, $missing['status'], 'Missing ZIP entry returns 404');
        assertTrue(str_contains($missing['headers']['Cache-Control'] ?? '', 'no-store'), '404 includes no-store');

        // 6e. Authorized Ada requesting symlink entry -> 400 Bad Request (CacheSecurityException)
        $symlinkRes = $controller->prepareWorkspaceFileResponse('ada-dev', 'evil/link.txt', [
            'REQUEST_METHOD' => 'GET',
            'HTTP_AUTHORIZATION' => 'Bearer ' . $adaToken,
        ]);
        assertSame(400, $symlinkRes['status'], 'ZIP symlink security violation returns 400');
        assertTrue(str_contains($symlinkRes['headers']['Cache-Control'] ?? '', 'no-store'), '400 includes no-store');

        // 6f. Non-GET/HEAD method -> 405 Method Not Allowed
        $postRes = $controller->prepareWorkspaceFileResponse('ada-dev', 'pages/report.html', [
            'REQUEST_METHOD' => 'POST',
            'HTTP_AUTHORIZATION' => 'Bearer ' . $adaToken,
        ]);
        assertSame(405, $postRes['status'], 'POST to workspace file returns 405');
        assertSame('GET, HEAD', $postRes['headers']['Allow'] ?? null, '405 emits Allow: GET, HEAD');

        // 6g. Workspace delivery MUST NEVER write into public/cache/public/
        assertSame(0, countFilesRecursive($publicCacheDir), 'Private workspace delivery must never write into public/cache/public/');
    } finally {
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 7. IONOS public/.htaccess & config/config.example.php Verification
// ---------------------------------------------------------------------------
runTest('php-src/public/.htaccess and php-src/config/config.example.php contain required IONOS rules and config blocks', static function (): void {
    $htaccessPath = dirname(__DIR__) . '/public/.htaccess';
    $htaccess = file_get_contents($htaccessPath);
    assertTrue(is_string($htaccess) && $htaccess !== '', 'Read php-src/public/.htaccess');

    assertTrue(str_contains($htaccess, '<FilesMatch "^\.">'), '.htaccess preserves dotfile deny');
    assertTrue(str_contains($htaccess, 'E=HTTP_AUTHORIZATION:%{HTTP:Authorization}'), '.htaccess preserves Authorization forwarding');
    assertTrue(str_contains($htaccess, 'RewriteCond %{REQUEST_METHOD} ^(GET|HEAD)$'), '.htaccess restricts bypass to GET/HEAD');
    assertTrue(str_contains($htaccess, 'RewriteCond %{QUERY_STRING} ^$'), '.htaccess requires empty QUERY_STRING');
    assertTrue(str_contains($htaccess, 'RewriteCond %{HTTP_HOST} ^[a-z0-9.-]+$'), '.htaccess enforces strict HTTP_HOST regex');
    assertTrue(str_contains($htaccess, 'RewriteCond %{HTTP_HOST} !\.\.'), '.htaccess blocks consecutive dots in HTTP_HOST');
    assertTrue(str_contains($htaccess, 'cache/public/%{HTTP_HOST}/index.html'), '.htaccess maps root / to index.html');
    assertTrue(str_contains($htaccess, 'RewriteCond %{HTTP_COOKIE}'), '.htaccess checks auth cookies before HTML bypass');
    assertTrue(str_contains($htaccess, '<IfModule mod_deflate.c>'), '.htaccess wraps mod_deflate in IfModule');
    assertTrue(str_contains($htaccess, '<IfModule mod_expires.c>'), '.htaccess wraps mod_expires in IfModule');
    assertTrue(str_contains($htaccess, 'RewriteRule ^ index.php [QSA,L]'), '.htaccess routes misses to index.php');

    $exampleConfigPath = dirname(__DIR__) . '/config/config.example.php';
    /** @var mixed $exampleConfig */
    $exampleConfig = require $exampleConfigPath;
    assertTrue(is_array($exampleConfig), 'config.example.php returns an array');
    assertTrue(isset($exampleConfig['cache']) && is_array($exampleConfig['cache']), 'config.example.php defines cache block');
    assertTrue(isset($exampleConfig['domains']) && is_array($exampleConfig['domains']), 'config.example.php defines domains block');
    assertTrue(
        isset($exampleConfig['cron_jobs']['cache_gc'])
        && is_string($exampleConfig['cron_jobs']['cache_gc'])
        && str_ends_with(str_replace('\\', '/', $exampleConfig['cron_jobs']['cache_gc']), '/bin/jobs/cache_gc.php'),
        'config.example.php defines cron_jobs.cache_gc'
    );

    $parsedCacheConfig = CacheConfig::fromArray($exampleConfig);
    assertSame('DELETE', $parsedCacheConfig->sqliteJournalMode, 'config.example.php defaults to IONOS-safe DELETE journal mode');
    assertSame(65536, $parsedCacheConfig->blobThresholdBytes, 'config.example.php defaults to 64 KB BLOB threshold');
    assertSame(10000, $parsedCacheConfig->maxDiskFiles, 'config.example.php defaults to 10,000 disk inode cap');
});

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
fwrite(STDOUT, sprintf("\nSprint 5 Verification Complete: %d passed, %d failed.\n", $passed, $failed));
exit($failed === 0 ? 0 : 1);
