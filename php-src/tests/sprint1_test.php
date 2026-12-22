<?php
declare(strict_types=1);

/**
 * Sprint 1 CLI Verification Suite — PapiHost PHP Cache Subsystem
 *
 * Usage:
 *   php php-src/tests/sprint1_test.php
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit("CLI only.\n");
}

require_once dirname(__DIR__) . '/bootstrap.php';

use PapiHost\Cache\CacheConfig;
use PapiHost\Cache\CacheException;
use PapiHost\Cache\CacheNotFoundException;
use PapiHost\Cache\CacheSecurityException;
use PapiHost\Cache\DomainRegistry;
use PapiHost\Cache\SafePath;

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
 * @param class-string<\Throwable> $expectedClass
 * @param callable(): void $fn
 */
function assertThrows(string $expectedClass, callable $fn, string $label = ''): void
{
    try {
        $fn();
    } catch (\Throwable $e) {
        if ($e instanceof $expectedClass) {
            return;
        }
        throw new \RuntimeException(
            sprintf(
                'Expected %s (%s), got %s: %s',
                $expectedClass,
                $label,
                get_class($e),
                $e->getMessage()
            )
        );
    }

    throw new \RuntimeException(sprintf('Expected %s to be thrown (%s), but nothing was thrown.', $expectedClass, $label));
}

/**
 * Recursively removes a temporary test directory.
 */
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

// ---------------------------------------------------------------------------
// 1. Exception Hierarchy
// ---------------------------------------------------------------------------
runTest('Exception hierarchy inherits from CacheException and RuntimeException', static function (): void {
    $sec = new CacheSecurityException('blocked');
    $nf = new CacheNotFoundException('missing');

    assertTrue($sec instanceof CacheException, 'CacheSecurityException must extend CacheException');
    assertTrue($sec instanceof \RuntimeException, 'CacheSecurityException must extend RuntimeException');
    assertTrue($nf instanceof CacheException, 'CacheNotFoundException must extend CacheException');
    assertTrue($nf instanceof \RuntimeException, 'CacheNotFoundException must extend RuntimeException');
});

// ---------------------------------------------------------------------------
// 2. CacheConfig Defaults, Overrides, Validation & Immutability
// ---------------------------------------------------------------------------
runTest('CacheConfig resolves IONOS-safe defaults from bootstrap constants', static function (): void {
    $cfg = new CacheConfig([]);

    assertSame(true, $cfg->enabled);
    assertSame(PAPIHOST_STORAGE_DIR . DIRECTORY_SEPARATOR . 'cache', $cfg->storageDir);
    assertSame(
        PAPIHOST_PUBLIC_DIR . DIRECTORY_SEPARATOR . 'cache' . DIRECTORY_SEPARATOR . 'public',
        $cfg->publicCacheDir
    );
    assertSame(PAPIHOST_CONFIG_DIR . DIRECTORY_SEPARATOR . 'domains.cache.php', $cfg->domainsCacheFile);
    assertSame(PAPIHOST_STORAGE_DIR . DIRECTORY_SEPARATOR . 'workspaces', $cfg->workspacesDir);
    assertSame('DELETE', $cfg->sqliteJournalMode);
    assertSame(65536, $cfg->blobThresholdBytes);
    assertSame(524288000, $cfg->maxDiskBytes);
    assertSame(10000, $cfg->maxDiskFiles);
    assertSame(157286400, $cfg->maxSingleEntryBytes);
    assertSame(300, $cfg->touchThrottleSec);
    assertSame(1, $cfg->probabilisticGcPercent);
    assertSame(3600, $cfg->publicDefaultTtlSec);
    assertSame('private, no-cache, must-revalidate', $cfg->privateCacheControl);

    assertSame($cfg->storageDir . DIRECTORY_SEPARATOR . 'index.sqlite', $cfg->sqlitePath());
    assertSame($cfg->storageDir . DIRECTORY_SEPARATOR . 'locks', $cfg->locksDir());
    assertSame($cfg->storageDir . DIRECTORY_SEPARATOR . 'private', $cfg->privateDir());
    assertSame($cfg->domainsCacheFile, $cfg->domainsCachePath());
});

runTest('CacheConfig applies custom overrides and enforces validation + immutability', static function (): void {
    $cfg = CacheConfig::fromArray([
        'workspaces_dir' => '/tmp/custom-ws/',
        'cache' => [
            'enabled' => false,
            'storage_dir' => '/tmp/custom-cache/',
            'public_cache_dir' => '/tmp/custom-pub/',
            'domains_cache_file' => '/tmp/domains.cache.php',
            'sqlite_journal_mode' => 'wal',
            'blob_threshold_bytes' => 32768,
            'max_disk_bytes' => 10485760,
            'max_disk_files' => 500,
            'max_single_entry_bytes' => 2097152,
            'touch_throttle_sec' => 60,
            'probabilistic_gc_percent' => 5,
            'public_default_ttl_sec' => 120,
        ],
        'domains' => [
            'example.com' => ['app' => 'landing'],
        ],
    ]);

    assertSame(false, $cfg->enabled);
    assertSame('/tmp/custom-cache', $cfg->storageDir);
    assertSame('/tmp/custom-pub', $cfg->publicCacheDir);
    assertSame('/tmp/custom-ws', $cfg->workspacesDir);
    assertSame('WAL', $cfg->sqliteJournalMode);
    assertSame(32768, $cfg->blobThresholdBytes);
    assertSame(10485760, $cfg->maxDiskBytes);
    assertSame(500, $cfg->maxDiskFiles);
    assertSame(2097152, $cfg->maxSingleEntryBytes);
    assertSame(60, $cfg->touchThrottleSec);
    assertSame(5, $cfg->probabilisticGcPercent);
    assertSame(120, $cfg->publicDefaultTtlSec);

    // Invalid journal mode
    assertThrows(CacheException::class, static function (): void {
        new CacheConfig(['cache' => ['sqlite_journal_mode' => 'MEMORY']]);
    }, 'invalid sqlite_journal_mode');

    // Out-of-range probabilistic_gc_percent
    assertThrows(CacheException::class, static function (): void {
        new CacheConfig(['cache' => ['probabilistic_gc_percent' => 101]]);
    }, 'probabilistic_gc_percent > 100');

    // Immutability of readonly property
    assertThrows(\Error::class, static function () use ($cfg): void {
        /** @phpstan-ignore-next-line */
        $cfg->blobThresholdBytes = 123;
    }, 'readonly property mutation');
});

// ---------------------------------------------------------------------------
// 3. SafePath::sanitizeHost()
// ---------------------------------------------------------------------------
runTest('SafePath::sanitizeHost accepts valid hosts and strips valid ports', static function (): void {
    assertSame('example.com', SafePath::sanitizeHost('example.com'));
    assertSame('example.com', SafePath::sanitizeHost('EXAMPLE.COM'));
    assertSame('sub-1.example.com', SafePath::sanitizeHost('Sub-1.Example.COM:443'));
    assertSame('localhost', SafePath::sanitizeHost('localhost:8080'));
    assertSame('a', SafePath::sanitizeHost('A'));
    assertSame('127.0.0.1', SafePath::sanitizeHost('127.0.0.1:80'));

    // Exact 253-character valid FQDN (4 labels of 62 + 3 dots = 251? Use 63+1+63+1+63+1+61 = 253)
    $maxHost = str_repeat('a', 63) . '.' . str_repeat('b', 63) . '.' . str_repeat('c', 63) . '.' . str_repeat('d', 61);
    assertSame(253, strlen($maxHost));
    assertSame($maxHost, SafePath::sanitizeHost($maxHost));
});

runTest('SafePath::sanitizeHost rejects traversal, spoofing, control chars, and invalid ports', static function (): void {
    $tooLong = str_repeat('a', 63) . '.' . str_repeat('b', 63) . '.' . str_repeat('c', 63) . '.' . str_repeat('d', 62); // 254 chars
    $labelTooLong = str_repeat('a', 64) . '.com';

    $malicious = [
        '',
        '   ',
        'example..com',
        '../etc',
        '.example.com',
        'example.com.',
        '-example.com',
        'example.com-',
        'foo.-bar.com',
        'foo.bar-.com',
        'example.com:0',
        'example.com:65536',
        'example.com:abc',
        'example.com:',
        'example.com:80:443',
        '[::1]:80',
        "example.com\0.evil.com",
        "example.com\r\nX-Injected: 1",
        'evil.com/path',
        'evil.com\\path',
        'user@example.com',
        'exa mple.com',
        $tooLong,
        $labelTooLong,
    ];

    foreach ($malicious as $badHost) {
        assertThrows(CacheSecurityException::class, static function () use ($badHost): void {
            SafePath::sanitizeHost($badHost);
        }, 'bad host: ' . json_encode($badHost));
    }
});

// ---------------------------------------------------------------------------
// 4. SafePath::normalizeZipEntry()
// ---------------------------------------------------------------------------
runTest('SafePath::normalizeZipEntry normalizes safe relative archive entries', static function (): void {
    assertSame('index.html', SafePath::normalizeZipEntry('index.html'));
    assertSame('assets/css/app.min.css', SafePath::normalizeZipEntry('assets/css/app.min.css'));
    assertSame('docs/readme.md', SafePath::normalizeZipEntry('./docs/readme.md'));
    assertSame('a/b/c.txt', SafePath::normalizeZipEntry('a/./b/./c.txt'));
    assertSame('my folder/report 2026.pdf', SafePath::normalizeZipEntry('my folder/report 2026.pdf'));
});

runTest('SafePath::normalizeZipEntry blocks Zip Slip, null bytes, control chars, drive letters, and slashes', static function (): void {
    $malicious = [
        '',
        '.',
        './.',
        '..',
        '../secret.txt',
        'assets/../../etc/passwd',
        '/etc/passwd',
        'dir/',
        'a//b.txt',
        'assets\\app.js',
        '..\\secret.txt',
        'C:secret.txt',
        'C:/Windows/win.ini',
        'd:foo/bar.txt',
        "file\0.txt",
        "line\nbreak.txt",
        "tab\tchar.txt",
        "del\x7Fchar.txt",
    ];

    foreach ($malicious as $badEntry) {
        assertThrows(CacheSecurityException::class, static function () use ($badEntry): void {
            SafePath::normalizeZipEntry($badEntry);
        }, 'bad zip entry: ' . json_encode($badEntry));
    }
});

// ---------------------------------------------------------------------------
// 5. SafePath::normalizePublicUri()
// ---------------------------------------------------------------------------
runTest('SafePath::normalizePublicUri maps trailing slashes to index.html and permits safe static URIs', static function (): void {
    assertSame('/index.html', SafePath::normalizePublicUri('/'));
    assertSame('/blog/index.html', SafePath::normalizePublicUri('/blog/'));
    assertSame('/assets/app.min.js', SafePath::normalizePublicUri('/assets/app.min.js'));
    assertSame('/styles/main.v2.css', SafePath::normalizePublicUri('/styles/main.v2.css'));
    assertSame('/about', SafePath::normalizePublicUri('/about'));
    assertSame('/images/hero banner.webp', SafePath::normalizePublicUri('/images/hero%20banner.webp'));
});

runTest('SafePath::normalizePublicUri rejects traversal, dotfiles, scripts, queries, and encodings', static function (): void {
    $malicious = [
        '',
        'index.html',
        '//evil.com/index.html',
        '/a//b.html',
        '/../secret.html',
        '/a/../b.html',
        '/./index.html',
        '/%2e%2e/secret.html',
        '/%252e%252e/secret.html',
        '/foo%2fbar.html',
        '/foo%5cbar.html',
        '/foo%00.html',
        '/.env',
        '/.htaccess',
        '/sub/.htaccess',
        '/.htpasswd',
        '/.git/config',
        '/dir/.hidden.html',
        '/index.php',
        '/INDEX.PHP',
        '/shell.phtml',
        '/archive.phar',
        '/script.php8',
        '/shell.php.jpg',
        '/shell.phtml.txt',
        '/shell.php.',
        '/shell.php ',
        '/php.ini',
        '/page?foo=bar',
        '/page#section',
        '/dir\\file.html',
        "/null\0byte.html",
        "/ctrl\nchar.html",
        '/C:/boot.ini',
    ];

    foreach ($malicious as $badUri) {
        assertThrows(CacheSecurityException::class, static function () use ($badUri): void {
            SafePath::normalizePublicUri($badUri);
        }, 'bad public URI: ' . json_encode($badUri));
    }
});

// ---------------------------------------------------------------------------
// 6. SafePath::shardedRelativePath()
// ---------------------------------------------------------------------------
runTest('SafePath::shardedRelativePath builds {ab}/{cacheKey}.bin and rejects invalid keys', static function (): void {
    $hash = hash('sha256', 'private_zip|ada-dev|v1|docs/spec.pdf');
    $expected = substr($hash, 0, 2) . '/' . $hash . '.bin';
    assertSame($expected, SafePath::shardedRelativePath($hash));

    foreach (['', 'a', '../evil', 'AB123456', 'ab/cd1234', 'not-hex!!', str_repeat('a', 129)] as $badKey) {
        assertThrows(CacheSecurityException::class, static function () use ($badKey): void {
            SafePath::shardedRelativePath($badKey);
        }, 'bad cache key: ' . json_encode($badKey));
    }
});

// ---------------------------------------------------------------------------
// 7. DomainRegistry Atomic Compile, OPcache Invalidate, Reload & Validation
// ---------------------------------------------------------------------------
runTest('DomainRegistry compiles atomically, resolves hosts + aliases, reloads cleanly, and blocks bad inputs', static function (): void {
    $tmpDir = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'papihost_sprint1_' . bin2hex(random_bytes(6));
    $cacheFile = $tmpDir . DIRECTORY_SEPARATOR . 'domains.cache.php';

    try {
        $config = new CacheConfig([
            'cache' => [
                'domains_cache_file' => $cacheFile,
            ],
        ]);
        $registry = new DomainRegistry($config);

        // Before rebuild: resolves null
        assertSame(null, $registry->resolveHost('example.com'));

        // Rebuild atomically with primary host + alias
        $registry->rebuild([
            'Example.COM' => [
                'app' => 'landing',
                'public_root' => '/var/www/example/',
                'cache_public' => true,
                'aliases' => ['WWW.Example.COM'],
            ],
            'tenant.applh.com' => [
                'app' => 'workspace',
                'workspace_member_id' => 'ada-dev',
                'cache_public' => false,
            ],
        ]);

        assertTrue(is_file($cacheFile), 'Compiled domains.cache.php must exist');

        // Verify zero leftover .tmp files
        $dirFiles = scandir($tmpDir);
        assertTrue(is_array($dirFiles), 'Temp directory must be readable');
        foreach ($dirFiles as $f) {
            assertTrue(!str_ends_with($f, '.tmp'), 'No leftover temp files allowed: ' . $f);
        }

        // Resolve canonical host (case-insensitive + port stripped)
        $resolved = $registry->resolveHost('EXAMPLE.COM:443');
        assertTrue(is_array($resolved), 'Canonical host must resolve');
        assertSame('example.com', $resolved['host']);
        assertSame('landing', $resolved['app']);
        assertSame('/var/www/example', $resolved['public_root']);
        assertSame(true, $resolved['cache_public']);

        // Resolve alias
        $aliasResolved = $registry->resolveHost('www.example.com:80');
        assertTrue(is_array($aliasResolved), 'Alias host must resolve');
        assertSame('example.com', $aliasResolved['host']);

        // Unknown & malicious hosts resolve safely to null
        assertSame(null, $registry->resolveHost('unknown.example.org'));
        assertSame(null, $registry->resolveHost('../etc/passwd'));
        assertSame(null, $registry->resolveHost('example.com:99999'));

        // Fresh registry instance reloads directly from compiled file on disk
        $reloaded = new DomainRegistry($config);
        $reloadedTenant = $reloaded->resolveHost('TENANT.APPLH.COM');
        assertTrue(is_array($reloadedTenant), 'Reloaded registry must read compiled file');
        assertSame('ada-dev', $reloadedTenant['workspace_member_id']);
        assertSame(false, $reloadedTenant['cache_public']);

        // Atomic replacement on second rebuild
        $registry->rebuild([
            'newsite.example.org' => [
                'app' => 'static',
                'public_root' => '/var/www/newsite',
                'cache_public' => true,
            ],
        ]);
        $reloaded->clearMemoryCache();
        assertSame(null, $reloaded->resolveHost('example.com'));
        $newSite = $reloaded->resolveHost('newsite.example.org');
        assertTrue(is_array($newSite) && $newSite['app'] === 'static', 'Updated compiled registry must be visible after rebuild');

        // Reject invalid host key in rebuild()
        assertThrows(CacheSecurityException::class, static function () use ($registry): void {
            $registry->rebuild(['../evil.com' => ['app' => 'landing']]);
        }, 'malicious host key in rebuild');

        // Reject non-exportable object value in rebuild()
        assertThrows(CacheSecurityException::class, static function () use ($registry): void {
            $registry->rebuild(['safe.example.com' => ['bad' => new \stdClass()]]);
        }, 'non-exportable object in rebuild');
    } finally {
        removeTempDir($tmpDir);
    }
});

// ---------------------------------------------------------------------------
// 8. Public Cache .htaccess Hardening Verification
// ---------------------------------------------------------------------------
runTest('public/cache/public/.htaccess enforces IONOS-safe no-exec and nosniff rules', static function (): void {
    $htaccessPath = PAPIHOST_PUBLIC_DIR
        . DIRECTORY_SEPARATOR . 'cache'
        . DIRECTORY_SEPARATOR . 'public'
        . DIRECTORY_SEPARATOR . '.htaccess';

    assertTrue(is_file($htaccessPath), 'public/cache/public/.htaccess must exist');
    $content = (string) file_get_contents($htaccessPath);

    assertTrue(str_contains($content, 'Options -ExecCGI'), 'Must disable ExecCGI');
    assertTrue(str_contains($content, 'RemoveHandler .php'), 'Must remove PHP handlers');
    assertTrue(str_contains($content, 'X-Content-Type-Options "nosniff"'), 'Must set X-Content-Type-Options: nosniff');
    assertTrue(str_contains($content, 'Require all denied'), 'Must deny forbidden files under Apache 2.4');
    assertTrue(!str_contains($content, 'php_flag'), 'Must not use bare php_flag (causes 500 on IONOS CGI/FPM)');
});

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
fwrite(STDOUT, sprintf("\nSprint 1 Verification Complete: %d passed, %d failed.\n", $passed, $failed));
exit($failed === 0 ? 0 : 1);
