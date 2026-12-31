<?php
declare(strict_types=1);

/**
 * Self-contained PHP 8.1+ CLI test suite for the PapiHost ZIP Plugin System.
 *
 * Run on any server or CI container with PHP 8.1+ (pdo_sqlite, zip, json):
 *   php php-src/tests/plugins_test.php
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit('CLI only.');
}

require_once dirname(__DIR__) . '/bootstrap.php';

use PapiHost\Domains\ProxySecurityGuard;
use PapiHost\Plugins\PluginArchiveService;
use PapiHost\Plugins\PluginAutoloader;
use PapiHost\Plugins\PluginManifestValidator;
use PapiHost\Plugins\PluginManager;
use PapiHost\Plugins\PluginRegistryService;
use PapiHost\Plugins\PluginSecurityScanner;
use PapiHost\Plugins\PluginSignatureVerifier;

$passed = 0;
$failed = 0;

function assertTrue(bool $cond, string $label): void
{
    global $passed, $failed;
    if ($cond) {
        $passed++;
        echo "[PASS] {$label}\n";
    } else {
        $failed++;
        echo "[FAIL] {$label}\n";
    }
}

function makeTempZip(array $files): string
{
    $tmp = tempnam(sys_get_temp_dir(), 'ph_plug_test_') . '.zip';
    $zip = new ZipArchive();
    if ($zip->open($tmp, ZipArchive::CREATE | ZipArchive::OVERWRITE) !== true) {
        throw new RuntimeException('Cannot create temp ZIP');
    }
    foreach ($files as $path => $content) {
        $zip->addFromString($path, $content);
    }
    $zip->close();
    return $tmp;
}

$tmpRoot = sys_get_temp_dir() . '/papihost_plugin_test_' . bin2hex(random_bytes(4));
mkdir($tmpRoot, 0750, true);

$config = [
    'storage' => ['data_dir' => $tmpRoot . '/data'],
    'plugins' => [
        'enabled' => true,
        'safe_mode' => false,
        'storage_dir' => $tmpRoot . '/plugins',
        'sqlite_path' => $tmpRoot . '/data/plugins.sqlite',
        'max_zip_mb' => 15,
        'max_uncompressed_mb' => 50,
        'max_files' => 500,
        'allow_url_install' => true,
        'block_high_risk_php' => true,
        'max_runtime_errors' => 2,
    ],
];

// 1. Manifest Validation
$starter = PluginManifestValidator::getSchemaMetadata()['starter_manifest'];
$vOk = PluginManifestValidator::validate($starter);
assertTrue($vOk['ok'] === true, 'Starter manifest validates cleanly');

$vBad = PluginManifestValidator::validate(['schema_version' => '1.0', 'slug' => 'admin', 'name' => 'Bad', 'version' => 'nope']);
assertTrue($vBad['ok'] === false, 'Reserved slug and bad semver rejected');

// 2. Static PHP Security Scanner
$safeScan = PluginSecurityScanner::scanFiles(['plugin.php' => "<?php\n// eval() in comment is ignored\nreturn static fn(\$c) => null;"]);
assertTrue($safeScan['risk_level'] === 'safe' && !$safeScan['blocked'], 'Clean PHP with eval in comment scans safe');

$badScan = PluginSecurityScanner::scanFiles(['plugin.php' => "<?php\n\$x = shell_exec('id');\neval(\$x);"]);
assertTrue($badScan['risk_level'] === 'blocked' && $badScan['blocked'] && $badScan['summary']['critical'] >= 2, 'Critical PHP primitives blocked');

// 3. Git & HTTPS URL resolution + SSRF guard
$gh = PluginArchiveService::resolveRemotePluginUrl('https://github.com/acme/repo/tree/v1.0.0/plugins/demo');
assertTrue($gh['provider'] === 'github' && $gh['branch'] === 'v1.0.0' && $gh['subpath'] === 'plugins/demo', 'GitHub repo/tag/subpath resolved');

$ssrfThrown = false;
try {
    PluginArchiveService::resolveRemotePluginUrl('https://127.0.0.1/evil.zip');
} catch (InvalidArgumentException) {
    $ssrfThrown = true;
}
assertTrue($ssrfThrown, 'Loopback SSRF URL rejected');

// 4. Full Install -> Enable -> Hooks -> Route -> KV -> MCP Tool -> Upgrade -> Rollback -> Circuit Breaker -> Uninstall
$manager = new PluginManager($config);

$manifestV1 = [
    'schema_version' => '1.0',
    'slug' => 'demo-tester',
    'name' => 'Demo Tester',
    'version' => '1.0.0',
    'description' => 'Exercises hooks, routes, KV storage, and MCP tools.',
    'author' => 'CLI Test',
    'entry' => 'plugin.php',
    'capabilities' => ['http_headers', 'http_routes', 'hooks', 'storage', 'mcp_tools'],
    'hooks' => ['http.response_headers'],
    'routes' => [['method' => 'GET', 'path' => '/ping', 'public' => true]],
    'mcp_tools' => [['name' => 'plugin_demo_tester_echo', 'description' => 'Echoes message and KV count', 'read_only' => false]],
    'settings_schema' => [['key' => 'badge', 'label' => 'Badge', 'type' => 'string', 'default' => 'v1-badge']],
    'default_settings' => ['badge' => 'v1-badge'],
];

$phpV1 = <<<'PHP'
<?php
declare(strict_types=1);
use PapiHost\Plugins\PluginContext;
return static function (PluginContext $ctx): void {
    $ctx->on('http.response_headers', static function (array $headers, array $req, PluginContext $c): array {
        $headers['X-Demo-Tester'] = (string) $c->getSetting('badge', 'v1-badge');
        return $headers;
    });
    $ctx->route('GET', '/ping', static fn(array $req, PluginContext $c): array => [
        'ok' => true,
        'version' => $c->version(),
    ], true);
    $ctx->registerMcpTool('plugin_demo_tester_echo', 'Echo test', ['type' => 'object'], static function (array $args, PluginContext $c): array {
        $count = ((int) $c->kvGet('calls', 0)) + 1;
        $c->kvSet('calls', $count);
        return ['echo' => (string) ($args['msg'] ?? ''), 'calls' => $count, 'version' => $c->version()];
    }, false);
};
PHP;

$zipV1 = makeTempZip([
    'demo-tester-1.0.0/plugin.json' => json_encode($manifestV1, JSON_PRETTY_PRINT),
    'demo-tester-1.0.0/plugin.php' => $phpV1,
]);

$installed = $manager->installPlugin([
    'zip_base64' => base64_encode((string) file_get_contents($zipV1)),
    'activate' => false,
]);
@unlink($zipV1);
assertTrue($installed['ok'] === true && $installed['enabled'] === false, 'Plugin v1.0.0 installed disabled by default');

$diag = $manager->testPlugin('demo-tester');
assertTrue($diag['ok'] === true && count($diag['mcp_tools']) === 1, 'Diagnostic load test discovered hooks, route, and MCP tool');

$manager->enablePlugin('demo-tester');
$headers = $manager->runtime()->filterResponseHeaders([], ['path' => '/']);
assertTrue(($headers['X-Demo-Tester'] ?? '') === 'v1-badge', 'http.response_headers hook executed');

$routeRes = $manager->runtime()->dispatchRoute('demo-tester', 'GET', '/ping', ['is_admin' => false]);
assertTrue($routeRes !== null && $routeRes['status'] === 200 && str_contains($routeRes['body'], '1.0.0'), '/_plugins/demo-tester/ping dispatched');

$mcpRes = $manager->runtime()->callMcpTool('plugin_demo_tester_echo', ['msg' => 'hello']);
assertTrue($mcpRes['echo'] === 'hello' && $mcpRes['calls'] === 1, 'Custom plugin MCP tool executed and persisted KV');

// Upgrade to v2.0.0 and rollback to v1.0.0
$manifestV2 = $manifestV1;
$manifestV2['version'] = '2.0.0';
$zipV2 = makeTempZip([
    'demo-tester-2.0.0/plugin.json' => json_encode($manifestV2, JSON_PRETTY_PRINT),
    'demo-tester-2.0.0/plugin.php' => $phpV1,
]);
$manager->installPlugin(['zip_base64' => base64_encode((string) file_get_contents($zipV2)), 'activate' => true]);
@unlink($zipV2);
$rolled = $manager->rollbackPlugin('demo-tester');
assertTrue($rolled['active_version'] === '1.0.0', 'Rolled back cleanly from 2.0.0 to 1.0.0');

// 5. Per-Domain Scoping & Settings Overrides
$scopedScope = $manager->setDomainScope([
    'slug' => 'demo-tester',
    'domain_scope_mode' => 'allowlist',
    'scoped_domains' => ['alpha.example.com'],
    'domain_override' => [
        'domain' => 'alpha.example.com',
        'enabled' => true,
        'settings' => ['badge' => 'alpha-only-badge'],
    ],
]);
assertTrue($scopedScope['domain_scope_mode'] === 'allowlist', 'Domain allowlist mode saved');
$headersAlpha = $manager->runtime()->filterResponseHeaders([], ['path' => '/', 'host' => 'alpha.example.com']);
$headersBeta = $manager->runtime()->filterResponseHeaders([], ['path' => '/', 'host' => 'beta.example.com']);
assertTrue(($headersAlpha['X-Demo-Tester'] ?? '') === 'alpha-only-badge', 'Allowed domain receives merged per-domain settings override');
assertTrue(!isset($headersBeta['X-Demo-Tester']), 'Non-allowlisted domain skipped cleanly');

// 6. Named Server-Side Git Credential Profiles (metadata never exposes tokens)
$archiveWithCreds = new PluginArchiveService([
    'plugins' => [
        'storage_dir' => $tmpRoot . '/plugins',
        'git_credentials' => [
            'org-gh' => [
                'type' => 'bearer',
                'token' => 'ghp_super_secret_never_exposed',
                'allowed_hosts' => ['github.com', 'api.github.com'],
            ],
        ],
    ],
]);
$profiles = $archiveWithCreds->listCredentialProfiles();
assertTrue(count($profiles) === 1 && $profiles[0]['id'] === 'org-gh' && !isset($profiles[0]['token']), 'Credential profiles expose safe metadata without token leakage');

// 7. Ed25519 Dual-Mode Archive Signing Verifier
$sampleBytes = 'sample-zip-payload-bytes';
$unsignedOpt = new PluginSignatureVerifier(['require_signature' => false, 'trusted_public_keys' => []]);
$optRes = $unsignedOpt->verifyBytes($sampleBytes, null, null);
assertTrue($optRes['ok'] === true && $optRes['status'] === 'unsigned', 'Dual-mode verifier permits unsigned archive when require_signature=false');

$unsignedStrict = new PluginSignatureVerifier(['require_signature' => true, 'trusted_public_keys' => []]);
$strictRes = $unsignedStrict->verifyBytes($sampleBytes, null, null);
assertTrue($strictRes['ok'] === false && $strictRes['status'] === 'missing_required', 'Strict verifier blocks unsigned archive when require_signature=true');

if (function_exists('sodium_crypto_sign_keypair')) {
    $kp = sodium_crypto_sign_keypair();
    $pub = sodium_crypto_sign_publickey($kp);
    $sec = sodium_crypto_sign_secretkey($kp);
    $sig = sodium_crypto_sign_detached($sampleBytes, $sec);
    $strictSigned = new PluginSignatureVerifier([
        'require_signature' => true,
        'trusted_public_keys' => ['test-key-1' => base64_encode($pub)],
    ]);
    $goodSig = $strictSigned->verifyBytes($sampleBytes, base64_encode($sig), 'test-key-1');
    $badSig = $strictSigned->verifyBytes($sampleBytes . 'tampered', base64_encode($sig), 'test-key-1');
    assertTrue($goodSig['ok'] === true && $goodSig['status'] === 'verified', 'Valid Ed25519 detached signature verified via ext-sodium');
    assertTrue($badSig['ok'] === false && $badSig['status'] === 'invalid', 'Tampered archive rejected by Ed25519 signature check');
}

// 8. Static JSON Registry Validation
$regCheck = PluginRegistryService::validateRegistryPayload([
    'schema' => 'papihost.plugin_registry/v1',
    'name' => 'Unit Test Registry',
    'plugins' => [
        [
            'slug' => 'demo-tester',
            'name' => 'Demo Tester',
            'version' => '2.1.0',
            'download_url' => 'https://github.com/acme/demo-tester/archive/refs/tags/v2.1.0.zip',
            'sha256' => str_repeat('a', 64),
        ],
    ],
]);
assertTrue($regCheck['ok'] === true && count($regCheck['plugins']) === 1, 'Valid papihost.plugin_registry/v1 payload accepted');

// 9. Managed PSR-4 PluginAutoloader & Schema 1.2 Manifest Validation
$expectedNs = PluginAutoloader::expectedNamespacePrefix('catalog-app');
assertTrue($expectedNs === 'PapiHostPlugin\\CatalogApp\\', 'PluginAutoloader derives canonical PascalCase namespace prefix');
assertTrue(PluginAutoloader::isValidNamespacePrefixForSlug('catalog-app', 'PapiHostPlugin\\CatalogApp\\V2\\'), 'Versioned sub-namespace accepted for pinned Site Apps');
assertTrue(!PluginAutoloader::isValidNamespacePrefixForSlug('catalog-app', 'PapiHostPlugin\\OtherPlugin\\'), 'Cross-plugin namespace prefix rejected');

$psr4ManifestCheck = PluginManifestValidator::validate([
    'schema_version' => '1.2',
    'slug' => 'psr-four-demo',
    'name' => 'PSR-4 Demo',
    'version' => '1.0.0',
    'entry' => 'plugin.php',
    'capabilities' => ['hooks'],
    'hooks' => ['front_site.after_render'],
    'autoload' => [
        'psr-4' => [
            'PapiHostPlugin\\PsrFourDemo\\' => 'src/',
        ],
    ],
]);
assertTrue($psr4ManifestCheck['ok'] === true && isset($psr4ManifestCheck['normalized']['autoload']['psr-4']['PapiHostPlugin\\PsrFourDemo\\']), 'Schema 1.2 autoload.psr-4 manifest validated');

$psr4Dir = $tmpRoot . '/psr4_plugin';
mkdir($psr4Dir . '/src', 0750, true);
file_put_contents($psr4Dir . '/src/Greeter.php', "<?php\ndeclare(strict_types=1);\nnamespace PapiHostPlugin\\PsrFourDemo;\nfinal class Greeter { public static function hello(): string { return 'hi-psr4'; } }\n");
$autoloader = new PluginAutoloader();
$autoloader->registerPlugin('psr-four-demo', '1.0.0', $psr4Dir, ['PapiHostPlugin\\PsrFourDemo\\' => 'src/']);
assertTrue(class_exists('PapiHostPlugin\\PsrFourDemo\\Greeter') && \PapiHostPlugin\PsrFourDemo\Greeter::hello() === 'hi-psr4', 'Managed PluginAutoloader resolves plugin PSR-4 class cleanly');
$autoloader->reset();
assertTrue($autoloader->getRegisteredPrefixes() === [], 'PluginAutoloader::reset() clears all registered prefixes');

// 10. Hardened PluginSecurityScanner (Reflection, dynamic variable call, internal core access)
$hardenedScan = PluginSecurityScanner::scanFiles([
    'plugin.php' => "<?php\n\$f = 'system'; \$f('id');\n\$r = new ReflectionFunction('exec');\n\$s = new \\PapiHost\\Security([]);\n",
]);
$hardenedSymbols = array_column($hardenedScan['findings'], 'symbol');
assertTrue(in_array('dynamic_variable_call', $hardenedSymbols, true), 'Scanner flags tainted dynamic variable call');
assertTrue(in_array('reflection_api', $hardenedSymbols, true), 'Scanner flags ReflectionFunction bypass');
assertTrue(in_array('internal_core_access', $hardenedSymbols, true), 'Scanner flags direct PapiHost core access');

// 11. ProxySecurityGuard::resolveAndValidatePublicIps()
$publicIps = ProxySecurityGuard::resolveAndValidatePublicIps('example.com', static fn(string $h): array => ['93.184.216.34']);
assertTrue($publicIps === ['93.184.216.34'], 'ProxySecurityGuard::resolveAndValidatePublicIps returns validated public IPv4');

// Uninstall
$uninstalled = $manager->uninstallPlugin('demo-tester', true);
assertTrue($uninstalled['uninstalled'] === true, 'Plugin uninstalled and KV purged');

echo "\nSummary: {$passed} passed, {$failed} failed.\n";
exit($failed === 0 ? 0 : 1);
