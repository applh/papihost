import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMariaDbDsnPreview,
  checkGrantSqlAccess,
  classifySqlStatement,
  evaluateMariaDbSecurityPosture,
  generateMariaDbConfigPhpSnippet,
  MARIADB_BEST_PRACTICES,
  MARIADB_USE_CASE_PROJECTS,
  normalizeMariaDbAlias,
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
  }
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
