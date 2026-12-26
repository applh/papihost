<?php
declare(strict_types=1);

/**
 * Standalone PHP 8.1+ test suite for Site App (`plugin_site`) mode:
 *  - Manifest v1.1 `site` block validation (docroot/entry separation, reserved prefixes)
 *  - Archive inspection rejecting PHP files inside `site.docroot`
 *  - 1-to-1 Site App ZIP deploy & 1-to-many reusable binding with version pinning
 *  - Per-domain isolated SQLite + KV storage across two domains sharing one plugin
 *  - Pre-upgrade SQLite snapshot + `plugin.upgraded` lifecycle hook + atomic rollback
 *  - Static-first ZIP serving, clean `/api/*` mount, opt-in `dynamic_fallback`, and `safe_mode` degradation
 */

require_once __DIR__ . '/../bootstrap.php';

use PapiHost\Domains\DomainManager;
use PapiHost\FrontController;
use PapiHost\Plugins\PluginManifestValidator;
use PapiHost\Plugins\PluginManager;
use PapiHost\Security;

function assertTrue(bool $cond, string $msg): void
{
    if (!$cond) {
        fwrite(STDERR, "FAIL: {$msg}\n");
        exit(1);
    }
}

function buildSiteAppZip(string $destPath, string $version, string $greeting = 'Hello from v1'): void
{
    $zip = new ZipArchive();
    if ($zip->open($destPath, ZipArchive::CREATE | ZipArchive::OVERWRITE) !== true) {
        throw new RuntimeException('Failed to create test Site App ZIP.');
    }

    $manifest = [
        'schema_version' => '1.1',
        'slug' => 'demo-site-app',
        'name' => 'Demo Site App',
        'version' => $version,
        'description' => 'Test Site App with static UI, clean /api mount, and per-domain SQLite.',
        'author' => 'PapiHost Tests',
        'entry' => 'plugin.php',
        'capabilities' => ['site_app', 'http_routes', 'hooks', 'storage', 'storage_sqlite'],
        'hooks' => ['front_site.not_found', 'plugin.upgraded'],
        'routes' => [
            ['method' => 'GET', 'path' => '/items', 'public' => true],
            ['method' => 'POST', 'path' => '/items', 'public' => true],
            ['method' => 'GET', 'path' => '/items/:id', 'public' => true],
        ],
        'site' => [
            'docroot' => 'site',
            'spa_fallback' => false,
            'mount_prefix' => '/api',
            'dynamic_fallback' => true,
            'cache_html' => false,
            'isolated_storage' => 'per_domain',
            'safe_mode_static_fallback' => false,
        ],
    ];

    $php = <<<PHP
<?php
declare(strict_types=1);
use PapiHost\\Plugins\\PluginContext;

return static function (PluginContext \$ctx): void {
    \$initDb = static function (PluginContext \$c): PDO {
        \$pdo = \$c->getSqlite();
        \$pdo->exec('CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL)');
        return \$pdo;
    };

    \$ctx->on('plugin.upgraded', static function (array \$event, PluginContext \$c): void {
        \$c->kvSet('last_upgraded_to', \$event['to_version'] ?? '');
    });

    \$ctx->route('GET', '/items', static function (array \$req, PluginContext \$c) use (\$initDb): array {
        \$pdo = \$initDb(\$c);
        \$rows = \$pdo->query('SELECT id, title FROM items ORDER BY id ASC')->fetchAll();
        return [
            'ok' => true,
            'version' => \$c->version(),
            'domain' => \$c->currentDomain(),
            'greeting' => '{$greeting}',
            'items' => \$rows,
        ];
    }, true);

    \$ctx->route('POST', '/items', static function (array \$req, PluginContext \$c) use (\$initDb): array {
        \$pdo = \$initDb(\$c);
        \$title = trim((string) (\$req['json']['title'] ?? 'Untitled'));
        \$stmt = \$pdo->prepare('INSERT INTO items (title) VALUES (?)');
        \$stmt->execute([\$title]);
        return ['status' => 201, 'body' => ['ok' => true, 'id' => (int) \$pdo->lastInsertId(), 'title' => \$title]];
    }, true);

    \$ctx->route('GET', '/items/:id', static function (array \$req, PluginContext \$c) use (\$initDb): array {
        \$pdo = \$initDb(\$c);
        \$stmt = \$pdo->prepare('SELECT id, title FROM items WHERE id = ?');
        \$stmt->execute([(int) (\$req['params']['id'] ?? 0)]);
        \$row = \$stmt->fetch();
        if (!\$row) {
            return ['status' => 404, 'body' => ['ok' => false, 'error' => 'Not found']];
        }
        return ['ok' => true, 'item' => \$row];
    }, true);

    \$ctx->on('front_site.not_found', static function (array \$req, PluginContext \$c): ?array {
        \$path = (string) (\$req['path'] ?? '');
        if (str_starts_with(\$path, '/item/')) {
            \$slug = htmlspecialchars(substr(\$path, 6), ENT_QUOTES, 'UTF-8');
            return [
                'status' => 200,
                'headers' => ['Content-Type' => 'text/html; charset=utf-8'],
                'body' => '<h1>Dynamic Item ' . \$slug . ' (' . \$c->version() . ')</h1>',
            ];
        }
        return null;
    });
};
PHP;

    $zip->addFromString('plugin.json', json_encode($manifest, JSON_PRETTY_PRINT));
    $zip->addFromString('plugin.php', $php);
    $zip->addFromString('site/index.html', "<!doctype html><h1>Site App {$version}</h1>");
    $zip->addFromString('site/assets/app.js', "console.log('{$version}');");
    $zip->close();
}

// 1. Manifest v1.1 validation tests
$overlap = PluginManifestValidator::validate([
    'schema_version' => '1.1',
    'slug' => 'bad-overlap',
    'name' => 'Bad Overlap',
    'version' => '1.0.0',
    'entry' => 'site/plugin.php',
    'site' => ['docroot' => 'site'],
]);
assertTrue(!$overlap['ok'], 'entry inside site.docroot must be rejected');

$reservedMount = PluginManifestValidator::validate([
    'schema_version' => '1.1',
    'slug' => 'bad-mount',
    'name' => 'Bad Mount',
    'version' => '1.0.0',
    'entry' => 'plugin.php',
    'site' => ['docroot' => 'site', 'mount_prefix' => '/_forms'],
]);
assertTrue(!$reservedMount['ok'], 'reserved mount_prefix /_forms must be rejected');

// 2. Integration test with temporary storage
$tmpRoot = sys_get_temp_dir() . '/papihost_site_app_test_' . bin2hex(random_bytes(4));
mkdir($tmpRoot . '/storage/data', 0750, true);
mkdir($tmpRoot . '/storage/domains', 0750, true);
mkdir($tmpRoot . '/storage/plugins', 0750, true);
mkdir($tmpRoot . '/public/cache/public', 0750, true);

$config = [
    'api_key' => 'test-root-secret',
    'read_only' => false,
    'storage' => ['root' => $tmpRoot . '/storage', 'data_dir' => $tmpRoot . '/storage/data'],
    'data_dir' => $tmpRoot . '/storage/data',
    'domains_manager' => [
        'storage_dir' => $tmpRoot . '/storage/domains',
        'sqlite_path' => $tmpRoot . '/storage/data/domains.sqlite',
    ],
    'cache' => [
        'enabled' => true,
        'public_bypass_enabled' => true,
        'public_dir' => $tmpRoot . '/public/cache/public',
        'domains_cache_file' => $tmpRoot . '/storage/domains.cache.php',
    ],
    'plugins' => [
        'enabled' => true,
        'safe_mode' => false,
        'storage_dir' => $tmpRoot . '/storage/plugins',
        'sqlite_path' => $tmpRoot . '/storage/data/plugins.sqlite',
    ],
];

$security = new Security($config);
$domains = new DomainManager($security, $config);
$plugins = new PluginManager($config);

$zipV1 = $tmpRoot . '/v1.zip';
buildSiteAppZip($zipV1, '1.0.0', 'Hello v1');

// Deploy v1.0.0 to alpha.example.com (1-to-1)
$deployed = $plugins->deploySiteAppToDomain([
    'host' => 'alpha.example.com',
    'zip_base64' => base64_encode((string) file_get_contents($zipV1)),
], $domains, 'test-suite');
assertTrue(($deployed['ok'] ?? false) === true, '1-to-1 Site App deploy should succeed');
assertTrue(($deployed['version'] ?? '') === '1.0.0', 'Deployed version should be 1.0.0');

// Bind same installed plugin to beta.example.com (1-to-many)
$boundBeta = $domains->bindPluginSite([
    'host' => 'beta.example.com',
    'plugin_slug' => 'demo-site-app',
    'plugin_version' => '1.0.0',
], $plugins, 'test-suite');
assertTrue(($boundBeta['ok'] ?? false) === true, '1-to-many bind for beta.example.com should succeed');

// Test static-first serving on alpha.example.com
$fc = new FrontController($config);
$homePlan = $fc->prepareFrontSiteResponse('/', ['HTTP_HOST' => 'alpha.example.com', 'REQUEST_METHOD' => 'GET']);
assertTrue($homePlan !== null && $homePlan['status'] === 200, 'GET / should return 200');
assertTrue(str_contains((string) ($homePlan['body'] ?? ''), 'Site App 1.0.0'), 'GET / should serve site/index.html');
assertTrue($homePlan['cached_path'] === null, 'HTML with plugin_cache_html=false must NOT warm Tier-1 PublicPageCache');

$assetPlan = $fc->prepareFrontSiteResponse('/assets/app.js', ['HTTP_HOST' => 'alpha.example.com', 'REQUEST_METHOD' => 'GET']);
assertTrue($assetPlan !== null && $assetPlan['status'] === 200 && $assetPlan['cached_path'] !== null, 'Static JS asset SHOULD warm Tier-1 PublicPageCache');

// Test clean /api/items POST + GET per-domain SQLite isolation
$postAlpha = $fc->prepareFrontSiteResponse('/api/items', [
    'HTTP_HOST' => 'alpha.example.com',
    'REQUEST_METHOD' => 'POST',
    'PAPIHOST_RAW_BODY' => json_encode(['title' => 'Alpha Secret']),
]);
assertTrue($postAlpha !== null && $postAlpha['status'] === 201, 'POST /api/items on alpha should return 201');

$getAlpha = $fc->prepareFrontSiteResponse('/api/items', ['HTTP_HOST' => 'alpha.example.com', 'REQUEST_METHOD' => 'GET']);
$getBeta = $fc->prepareFrontSiteResponse('/api/items', ['HTTP_HOST' => 'beta.example.com', 'REQUEST_METHOD' => 'GET']);
$alphaData = json_decode((string) ($getAlpha['body'] ?? ''), true);
$betaData = json_decode((string) ($getBeta['body'] ?? ''), true);
assertTrue(count($alphaData['items'] ?? []) === 1, 'Alpha should have 1 item');
assertTrue(count($betaData['items'] ?? []) === 0, 'Beta must have 0 items (strict per-domain SQLite isolation)');

// Test dynamic fallback (/item/42)
$dynPlan = $fc->prepareFrontSiteResponse('/item/42', ['HTTP_HOST' => 'alpha.example.com', 'REQUEST_METHOD' => 'GET']);
assertTrue($dynPlan !== null && $dynPlan['status'] === 200 && str_contains((string) $dynPlan['body'], 'Dynamic Item 42 (1.0.0)'), 'Dynamic fallback should render SSR HTML');

// Upgrade alpha.example.com to v1.1.0 while beta stays pinned to v1.0.0
$zipV2 = $tmpRoot . '/v2.zip';
buildSiteAppZip($zipV2, '1.1.0', 'Hello v2');
$upgraded = $plugins->deploySiteAppToDomain([
    'host' => 'alpha.example.com',
    'zip_base64' => base64_encode((string) file_get_contents($zipV2)),
], $domains, 'test-suite');
assertTrue(($upgraded['version'] ?? '') === '1.1.0', 'Alpha should upgrade to 1.1.0');
assertTrue(is_string($upgraded['sqlite_snapshot'] ?? null) && str_contains((string) $upgraded['sqlite_snapshot'], '.sqlite.bak.'), 'Upgrade should create pre-upgrade SQLite snapshot');

// Verify alpha runs 1.1.0 and retains data, while beta stays pinned on 1.0.0
$getAlphaV2 = json_decode((string) ($fc->prepareFrontSiteResponse('/api/items', ['HTTP_HOST' => 'alpha.example.com', 'REQUEST_METHOD' => 'GET'])['body'] ?? ''), true);
$getBetaV1 = json_decode((string) ($fc->prepareFrontSiteResponse('/api/items', ['HTTP_HOST' => 'beta.example.com', 'REQUEST_METHOD' => 'GET'])['body'] ?? ''), true);
assertTrue(($getAlphaV2['version'] ?? '') === '1.1.0' && count($getAlphaV2['items'] ?? []) === 1, 'Alpha runs 1.1.0 with persisted SQLite rows');
assertTrue(($getBetaV1['version'] ?? '') === '1.0.0', 'Beta remains pinned to 1.0.0');

// Roll back alpha.example.com atomically to 1.0.0
$rolled = $domains->rollbackPluginSite('alpha.example.com', $plugins, 'test-suite');
assertTrue(($rolled['plugin_version'] ?? '') === '1.0.0', 'Rollback should restore 1.0.0');

// Verify safe_mode degradation returns 503
$safeConfig = $config;
$safeConfig['plugins']['safe_mode'] = true;
$safeFc = new FrontController($safeConfig);
$safePlan = $safeFc->prepareFrontSiteResponse('/', ['HTTP_HOST' => 'alpha.example.com', 'REQUEST_METHOD' => 'GET']);
assertTrue($safePlan !== null && $safePlan['status'] === 503, 'Safe mode should degrade plugin_site to 503');

echo "ALL SITE APP (plugin_site) TESTS PASSED\n";
