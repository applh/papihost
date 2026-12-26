<?php
declare(strict_types=1);

/**
 * Self-contained PHP 8.1+ verification script for PapiHost\MariaDbManager
 * and PluginContext::getMariaDbGrant() capability/grant isolation.
 *
 * Run on any PHP 8.1+ machine with pdo_sqlite + openssl:
 *   php php-src/tests/mariadb_test.php
 */

require_once dirname(__DIR__) . '/bootstrap.php';

use PapiHost\MariaDbManager;
use PapiHost\Security;

$tmpDir = sys_get_temp_dir() . '/papihost_mariadb_test_' . bin2hex(random_bytes(4));
mkdir($tmpDir, 0750, true);

$config = [
    'api_key' => 'pk_test_1234567890',
    'hmac_secret' => str_repeat('a1b2', 16),
    'site_root' => $tmpDir,
    'data_dir' => $tmpDir,
    'backup_dir' => $tmpDir . '/backups',
    'read_only' => false,
    'mariadb' => [
        'enabled' => true,
        'sqlite_path' => $tmpDir . '/mariadb.sqlite',
    ],
];

$security = new Security($config);
$manager = new MariaDbManager($security, $config);

$secretPass = 'SharedHostMariaPass#2026';
$upsert = $manager->upsertDatabase([
    'alias' => 'shop_prod',
    'label' => 'Shop Production',
    'provider' => 'IONOS Shared Hosting',
    'host' => 'db50123456.hosting-data.io',
    'port' => 3306,
    'database' => 'dbs_shop',
    'username' => 'dbu_shop',
    'password' => $secretPass,
    'charset' => 'utf8mb4',
    'tls_mode' => 'preferred',
    'allow_writes' => true,
]);

if (empty($upsert['created']) || ($upsert['database']['alias'] ?? '') !== 'shop_prod') {
    fwrite(STDERR, "FAIL: expected shop_prod to be created\n");
    exit(1);
}

$rawDb = (string) file_get_contents($tmpDir . '/mariadb.sqlite');
if (str_contains($rawDb, $secretPass)) {
    fwrite(STDERR, "FAIL: plaintext MariaDB password leaked into sqlite file\n");
    exit(1);
}

$grantSite = $manager->setGrant([
    'database_alias' => 'shop_prod',
    'target_type' => 'site',
    'target_id' => 'shop.applh.com',
    'permission' => 'read_write',
    'allow_ddl' => false,
    'table_prefix' => 'shop_',
    'max_rows' => 200,
    'enabled' => true,
]);
if (empty($grantSite['created'])) {
    fwrite(STDERR, "FAIL: site grant was not created\n");
    exit(1);
}

$resolvedSite = $manager->resolveActiveGrant('site', 'shop.applh.com', 'shop_prod');
if ($resolvedSite === null || $resolvedSite['table_prefix'] !== 'shop_') {
    fwrite(STDERR, "FAIL: active site grant not resolved\n");
    exit(1);
}

$deniedSite = $manager->resolveActiveGrant('site', 'other.applh.com', 'shop_prod');
if ($deniedSite !== null) {
    fwrite(STDERR, "FAIL: unauthorized site unexpectedly resolved grant\n");
    exit(1);
}

$manager->setGrant([
    'database_alias' => 'shop_prod',
    'target_type' => 'workspace',
    'target_id' => 'ada-dev',
    'permission' => 'read_only',
    'enabled' => true,
]);
$wsList = $manager->listWorkspaceDatabases('ada-dev');
if (($wsList['count'] ?? 0) !== 1) {
    fwrite(STDERR, "FAIL: workspace MariaDB list mismatch\n");
    exit(1);
}

echo "OK: MariaDbManager encryption & site/workspace grant isolation tests passed.\n";
