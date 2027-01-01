import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMariaDbDsnPreview,
  checkGrantSqlAccess,
  classifySqlStatement,
  diagnoseSqlConnectionError,
  evaluateMariaDbSecurityPosture,
  generateMariaDbConfigPhpSnippet,
  MARIADB_BEST_PRACTICES,
  MARIADB_USE_CASE_PROJECTS,
  mergeAccessDatabases,
  mergeMariaDbAccessGrants,
  mergeSqlExplorerTargets,
  normalizeMariaDbAlias,
  parseMariaDbCredentialsSnippet,
  validateMariaDbGrantInput,
  validateMariaDbProfileInput,
} from './mariadbCatalog';

test('validateMariaDbProfileInput accepts valid IONOS MariaDB credentials', () => {
  const res = validateMariaDbProfileInput(
    {
      alias: 'shop_prod',
      label: 'Production Shop DB',
      provider: 'IONOS Shared Hosting',
      host: 'db50192837.hosting-data.io',
      port: 3306,
      database: 'dbs12345678',
      username: 'dbu1234567',
      password: 'StrongPassword!2026',
      charset: 'utf8mb4',
      tlsMode: 'preferred',
      allowWrites: true,
      maxConnections: 25,
    },
    { requirePassword: true }
  );

  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.value.alias, 'shop_prod');
    assert.equal(res.value.port, 3306);
    assert.equal(res.value.charset, 'utf8mb4');
  }
});

test('validateMariaDbProfileInput rejects invalid alias, missing password, and invalid port', () => {
  const res = validateMariaDbProfileInput(
    {
      alias: 'Bad Alias!',
      label: 'x',
      host: 'localhost',
      port: 99999,
      database: 'drop table;',
      username: '',
      password: '',
    },
    { requirePassword: true }
  );

  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.ok(res.errors.length >= 4);
  }
});

test('validateMariaDbGrantInput validates site hostnames and workspace member IDs', () => {
  const siteGrant = validateMariaDbGrantInput({
    databaseId: 'mdb_123',
    targetType: 'site',
    targetId: 'https://Shop.Applh.com/checkout',
    permission: 'read_write',
    allowDdl: false,
    tablePrefix: 'shop_',
    maxRows: 150,
    enabled: true,
  });
  assert.equal(siteGrant.ok, true);
  if (siteGrant.ok) {
    assert.equal(siteGrant.value.targetId, 'shop.applh.com');
  }

  const badSite = validateMariaDbGrantInput({
    databaseId: 'mdb_123',
    targetType: 'site',
    targetId: 'not_a_domain',
    permission: 'read_only',
  });
  assert.equal(badSite.ok, false);

  const readOnlyForcesNoDdl = validateMariaDbGrantInput({
    databaseId: 'mdb_123',
    targetType: 'workspace',
    targetId: 'ada-dev',
    permission: 'read_only',
    allowDdl: true,
  });
  assert.equal(readOnlyForcesNoDdl.ok, true);
  if (readOnlyForcesNoDdl.ok) {
    assert.equal(readOnlyForcesNoDdl.value.allowDdl, false);
    assert.equal(readOnlyForcesNoDdl.value.maxRows, 1000);
  }

  const highRowCap = validateMariaDbGrantInput({
    databaseId: 'mdb_123',
    targetType: 'workspace',
    targetId: 'analytics-bot',
    permission: 'read_only',
    maxRows: 25000,
  });
  assert.equal(highRowCap.ok, true);
  if (highRowCap.ok) {
    assert.equal(highRowCap.value.maxRows, 25000);
  }

  const tooManyRows = validateMariaDbGrantInput({
    databaseId: 'mdb_123',
    targetType: 'workspace',
    targetId: 'analytics-bot',
    permission: 'read_only',
    maxRows: 50001,
  });
  assert.equal(tooManyRows.ok, false);
});

test('buildMariaDbDsnPreview handles host/port and Unix socket cleanly without password', () => {
  const tcpDsn = buildMariaDbDsnPreview({
    host: 'db123.hosting-data.io',
    port: 3306,
    database: 'dbs_app',
    charset: 'utf8mb4',
  });
  assert.equal(tcpDsn, 'mysql:host=db123.hosting-data.io;port=3306;dbname=dbs_app;charset=utf8mb4');

  const sockDsn = buildMariaDbDsnPreview({
    host: 'localhost',
    port: 3306,
    socket: '/var/run/mysqld/mysqld.sock',
    database: 'dbs_app',
    charset: 'utf8mb4',
  });
  assert.equal(
    sockDsn,
    'mysql:unix_socket=/var/run/mysqld/mysqld.sock;dbname=dbs_app;charset=utf8mb4'
  );
});

test('classifySqlStatement and checkGrantSqlAccess enforce read_only, allow_ddl, and anti-stacking', () => {
  assert.equal(classifySqlStatement('SELECT * FROM orders LIMIT 10;'), 'read');
  assert.equal(classifySqlStatement('INSERT INTO orders VALUES (1)'), 'write');
  assert.equal(classifySqlStatement('ALTER TABLE orders ADD COLUMN status TEXT'), 'ddl');
  assert.equal(classifySqlStatement('SELECT 1; DROP TABLE users'), 'stacked');

  const roGrant = { enabled: true, permission: 'read_only' as const, allowDdl: false };
  assert.equal(checkGrantSqlAccess(roGrant, true, 'SELECT id FROM orders').allowed, true);
  assert.equal(checkGrantSqlAccess(roGrant, true, 'DELETE FROM orders WHERE id = 1').allowed, false);

  const rwNoDdl = { enabled: true, permission: 'read_write' as const, allowDdl: false };
  assert.equal(checkGrantSqlAccess(rwNoDdl, true, 'UPDATE orders SET total = 10 WHERE id = ?').allowed, true);
  assert.equal(checkGrantSqlAccess(rwNoDdl, true, 'DROP TABLE orders').allowed, false);
  assert.equal(checkGrantSqlAccess(rwNoDdl, false, 'UPDATE orders SET total = 10').allowed, false);

  const rwWithDdl = { enabled: true, permission: 'read_write' as const, allowDdl: true };
  assert.equal(checkGrantSqlAccess(rwWithDdl, true, 'CREATE TABLE items (id INT)').allowed, true);
  assert.equal(checkGrantSqlAccess(rwWithDdl, true, 'SELECT 1; DROP TABLE items').allowed, false);
});

test('evaluateMariaDbSecurityPosture flags non-utf8mb4, root user, and remote unencrypted host', () => {
  const warns = evaluateMariaDbSecurityPosture({
    host: 'db.remote.example.com',
    username: 'root',
    charset: 'latin1',
    tlsMode: 'disabled',
    allowWrites: true,
    maxConnections: 120,
  });
  assert.equal(warns.filter((c) => c.status === 'warn').length, 4);

  const clean = evaluateMariaDbSecurityPosture({
    host: 'localhost',
    username: 'dbu_shop',
    charset: 'utf8mb4',
    tlsMode: 'disabled',
    allowWrites: false,
    maxConnections: 20,
  });
  assert.equal(clean.every((c) => c.status === 'pass'), true);
});

test('generateMariaDbConfigPhpSnippet uses getenv() placeholders and never embeds passwords', () => {
  const snippet = generateMariaDbConfigPhpSnippet(
    [
      {
        id: 'mdb_1',
        alias: 'shop_prod',
        label: 'Shop Prod',
        hostId: null,
        provider: 'IONOS',
        host: 'db1.hosting-data.io',
        port: 3306,
        socket: '',
        database: 'dbs_shop',
        username: 'dbu_shop',
        passwordPreview: 'Str••••2026',
        hasPassword: true,
        charset: 'utf8mb4',
        tlsMode: 'preferred',
        allowWrites: true,
        maxConnections: 20,
        notes: '',
        source: 'control_plane',
        lastTestStatus: 'untested',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ],
    [
      {
        id: 'gr_1',
        databaseId: 'mdb_1',
        databaseAlias: 'shop_prod',
        targetType: 'site',
        targetId: 'shop.applh.com',
        permission: 'read_write',
        allowDdl: false,
        tablePrefix: 'shop_',
        maxRows: 200,
        enabled: true,
        notes: '',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ]
  );

  assert.ok(snippet.includes("getenv('MARIADB_PASS_SHOP_PROD')"));
  assert.ok(snippet.includes("'target_id' => 'shop.applh.com'"));
  assert.equal(snippet.includes('Str••••2026'), false);
});

test('catalog ships comprehensive best practices and valid project templates', () => {
  assert.ok(MARIADB_BEST_PRACTICES.length >= 6);
  assert.ok(MARIADB_USE_CASE_PROJECTS.length >= 8);
  for (const project of MARIADB_USE_CASE_PROJECTS) {
    assert.equal(normalizeMariaDbAlias(project.templateProfile.alias), project.templateProfile.alias);
    const grantCheck = validateMariaDbGrantInput({
      databaseId: 'mdb_test',
      ...project.templateGrant,
      enabled: true,
    });
    assert.equal(grantCheck.ok, true, `Invalid template grant for ${project.id}`);
  }
});

test('parseMariaDbCredentialsSnippet parses IONOS French wp-config define block and skips password placeholder', () => {
  const ionosSnippet = `
/* Réglages MySQL - Votre hébergeur doit vous fournir ces informations. */

/* Nom de la base de données de WordPress. */
define( 'DB_NAME', 'dbs12345678' );

/* Utilisateur de la base de données MySQL. */
define( 'DB_USER', 'dbu1234567' );

/* Mot de passe de la base de données MySQL. */
define( 'DB_PASSWORD', '<Veuillez saisir ici votre mot de passe.>' );

/* Adresse de l’hébergement MySQL. */
define( 'DB_HOST', 'db5000000000.hosting-data.io' );
`;

  const parsed = parseMariaDbCredentialsSnippet(ionosSnippet);
  assert.equal(parsed.detectedFormat, 'wp_define');
  assert.equal(parsed.database, 'dbs12345678');
  assert.equal(parsed.username, 'dbu1234567');
  assert.equal(parsed.host, 'db5000000000.hosting-data.io');
  assert.equal(parsed.password, undefined);
  assert.equal(parsed.passwordPlaceholderDetected, true);
  assert.equal(parsed.presetId, 'ionos');
  assert.deepEqual(parsed.matchedFields, ['Host', 'Database', 'Username']);
});

test('parseMariaDbCredentialsSnippet parses PHP variable snippets, .env blocks, and mysql:// URLs', () => {
  const phpVars = `
$host_name = 'db5000000000.hosting-data.io:3307';
$database = 'dbs12345678';
$user_name = 'dbu1234567';
$password = 'RealP@ss\\'2026!';
`;
  const parsedPhp = parseMariaDbCredentialsSnippet(phpVars);
  assert.equal(parsedPhp.detectedFormat, 'php_vars');
  assert.equal(parsedPhp.host, 'db5000000000.hosting-data.io');
  assert.equal(parsedPhp.port, 3307);
  assert.equal(parsedPhp.database, 'dbs12345678');
  assert.equal(parsedPhp.username, 'dbu1234567');
  assert.equal(parsedPhp.password, "RealP@ss'2026!");
  assert.equal(parsedPhp.passwordPlaceholderDetected, false);

  const uri = 'mariadb://ovh_user:S3cr3t%21@myacct.mysql.db:3306/ovh_shop?charset=utf8mb4';
  const parsedUri = parseMariaDbCredentialsSnippet(uri);
  assert.equal(parsedUri.detectedFormat, 'dsn_url');
  assert.equal(parsedUri.host, 'myacct.mysql.db');
  assert.equal(parsedUri.port, 3306);
  assert.equal(parsedUri.username, 'ovh_user');
  assert.equal(parsedUri.password, 'S3cr3t!');
  assert.equal(parsedUri.database, 'ovh_shop');
  assert.equal(parsedUri.charset, 'utf8mb4');
  assert.equal(parsedUri.presetId, 'ovh');

  const envSnippet = `
Nom d'hôte : localhost:/var/run/mysqld/mysqld.sock
Base de données : cpanel_app
Nom d'utilisateur : cpanel_u1
`;
  const parsedEnv = parseMariaDbCredentialsSnippet(envSnippet);
  assert.equal(parsedEnv.detectedFormat, 'env_kv');
  assert.equal(parsedEnv.host, 'localhost');
  assert.equal(parsedEnv.socket, '/var/run/mysqld/mysqld.sock');
  assert.equal(parsedEnv.database, 'cpanel_app');
  assert.equal(parsedEnv.username, 'cpanel_u1');
});

test('mergeSqlExplorerTargets merges remote PHP host vault aliases with local control-plane profiles', () => {
  const merged = mergeSqlExplorerTargets(
    [
      {
        alias: 'papihost001',
        label: 'Local Label',
        database: 'dbs12345678',
        host: 'db5000000000.hosting-data.io',
        username: 'dbu1234567',
      },
      {
        alias: 'local_only',
        label: 'Draft DB',
        database: 'dbs_draft',
        host: 'localhost',
        username: 'draft_u',
      },
    ],
    [
      {
        alias: 'papihost001',
        label: 'Remote Label',
        database: 'dbs12345678',
        host: 'db5000000000.hosting-data.io',
        username: 'dbu1234567',
        source: 'php_host',
      },
      {
        alias: 'remote_vault',
        label: 'Synced Only',
        database: 'dbs9999',
        host: 'db500001.hosting-data.io',
        username: 'dbu9999',
        source: 'php_host',
      },
    ]
  );

  assert.equal(merged.length, 3);
  assert.deepEqual(
    merged.map((m) => [m.alias, m.inControlPlane, m.onPhpHost]),
    [
      ['local_only', true, false],
      ['papihost001', true, true],
      ['remote_vault', false, true],
    ]
  );
  assert.equal(merged[1].label, 'Local Label');
});

test('diagnoseSqlConnectionError classifies IONOS 1045 errors accurately for default PDO vs alias', () => {
  const err =
    "SQLSTATE[HY000] [1045] Access denied for user 'dbu0000001'@'worker0000.example-hosting.invalid' (using password: YES)";

  const onDefault = diagnoseSqlConnectionError(err, { kind: 'default' });
  assert.equal(onDefault.code, 'access_denied_1045');
  assert.equal(onDefault.deniedUser, 'dbu0000001');
  assert.match(onDefault.title, /Default Host PDO/);
  assert.match(onDefault.hint, /config\/config\.php/);

  const onAlias = diagnoseSqlConnectionError(err, { kind: 'alias', alias: 'papihost001' });
  assert.equal(onAlias.code, 'access_denied_1045');
  assert.equal(onAlias.deniedUser, 'dbu0000001');
  assert.match(onAlias.title, /papihost001/);
  assert.match(onAlias.hint, /hosting-data\.io/);
});

test('mergeAccessDatabases exposes PHP-host-registered databases even when local control plane has 0 profiles', () => {
  const merged = mergeAccessDatabases(
    [],
    [
      {
        alias: 'papihost002',
        label: 'Site 2 DB',
        database: 'dbs222',
        host: 'db502.hosting-data.io',
        source: 'php_host',
      },
      {
        alias: 'papihost001',
        label: 'Site 1 DB',
        database: 'dbs111',
        host: 'db501.hosting-data.io',
        source: 'php_host',
      },
    ]
  );

  assert.equal(merged.length, 2);
  assert.deepEqual(
    merged.map((d) => ({ alias: d.alias, localId: d.localId, onPhpHost: d.onPhpHost })),
    [
      { alias: 'papihost001', localId: null, onPhpHost: true },
      { alias: 'papihost002', localId: null, onPhpHost: true },
    ]
  );
});

test('mergeMariaDbAccessGrants merges remote PHP host grants with local control-plane grants without duplicates', () => {
  const merged = mergeMariaDbAccessGrants(
    [
      {
        id: 'mbg_local1',
        databaseId: 'mdb_1',
        databaseAlias: 'papihost001',
        targetType: 'workspace',
        targetId: 'ada-dev',
        permission: 'read_only',
        allowDdl: false,
        tablePrefix: '',
        maxRows: 5000,
        enabled: true,
        notes: 'Local note',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
      {
        id: 'mbg_local_only',
        databaseId: 'mdb_2',
        databaseAlias: 'draft_db',
        targetType: 'site',
        targetId: 'draft.example.com',
        permission: 'read_only',
        allowDdl: false,
        tablePrefix: 'd_',
        maxRows: 1000,
        enabled: true,
        notes: '',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ],
    [
      {
        id: 'mbg_remote1',
        database_alias: 'papihost001',
        target_type: 'workspace',
        target_id: 'ada-dev',
        permission: 'read_write',
        allow_ddl: false,
        table_prefix: 'app_',
        max_rows: 5000,
        enabled: true,
        notes: 'Synced live',
        source: 'php_host',
      },
      {
        id: 'mbg_remote2',
        database_alias: 'papihost009',
        target_type: 'site',
        target_id: 'shop.applh.com',
        permission: 'read_write',
        allow_ddl: false,
        table_prefix: 'shop_',
        max_rows: 5000,
        enabled: true,
        notes: 'Storefront',
        source: 'php_host',
      },
    ]
  );

  assert.equal(merged.length, 3);
  const byKey = new Map(merged.map((g) => [g.key, g]));

  const syncedBoth = byKey.get('papihost001|workspace|ada-dev');
  assert.ok(syncedBoth);
  assert.equal(syncedBoth.syncedOnHost, true);
  assert.equal(syncedBoth.inControlPlane, true);
  assert.equal(syncedBoth.permission, 'read_write');
  assert.equal(syncedBoth.localGrantId, 'mbg_local1');
  assert.equal(syncedBoth.remoteGrantId, 'mbg_remote1');

  const remoteOnly = byKey.get('papihost009|site|shop.applh.com');
  assert.ok(remoteOnly);
  assert.equal(remoteOnly.syncedOnHost, true);
  assert.equal(remoteOnly.inControlPlane, false);
  assert.equal(remoteOnly.localGrantId, null);

  const localOnly = byKey.get('draft_db|site|draft.example.com');
  assert.ok(localOnly);
  assert.equal(localOnly.syncedOnHost, false);
  assert.equal(localOnly.inControlPlane, true);
});



