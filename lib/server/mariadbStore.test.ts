import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  createMariaDbProfile,
  deleteMariaDbGrant,
  deleteMariaDbProfile,
  getMariaDbProfileDecrypted,
  listGrantsForTarget,
  listMariaDbOverview,
  updateMariaDbProfile,
  upsertMariaDbGrant,
} from './mariadbStore';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'papihost-mariadb-test-'));
}

test('mariadbStore encrypts passwords at rest and masks them in public responses', () => {
  const dir = makeTempDir();
  try {
    const secretPassword = 'UltraSecretMariaDbPass#2026!';
    const created = createMariaDbProfile(
      {
        alias: 'shop_prod',
        label: 'Shop Production',
        provider: 'IONOS Shared Hosting',
        host: 'db50123456.hosting-data.io',
        port: 3306,
        database: 'dbs998877',
        username: 'dbu998877',
        password: secretPassword,
        charset: 'utf8mb4',
        tlsMode: 'preferred',
        allowWrites: true,
        maxConnections: 25,
      },
      dir
    );

    assert.equal(created.ok, true);
    if (!created.ok) return;

    assert.equal(created.database.hasPassword, true);
    assert.equal(created.database.passwordPreview.includes(secretPassword), false);

    // Ensure raw file on disk never stores plaintext password
    const rawJson = fs.readFileSync(path.join(dir, 'mariadb.json'), 'utf8');
    assert.equal(rawJson.includes(secretPassword), false);

    // Server-side decryption recovers exact password
    const decrypted = getMariaDbProfileDecrypted(created.database.id, dir);
    assert.equal(decrypted?.password, secretPassword);

    // Partial update without password preserves existing encrypted secret
    const updated = updateMariaDbProfile(
      created.database.id,
      { label: 'Shop Production Primary', allowWrites: false },
      dir
    );
    assert.equal(updated.ok, true);
    const decryptedAfter = getMariaDbProfileDecrypted(created.database.id, dir);
    assert.equal(decryptedAfter?.password, secretPassword);
    assert.equal(decryptedAfter?.allowWrites, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mariadbStore manages site and workspace access grants and cascades delete', () => {
  const dir = makeTempDir();
  try {
    const db = createMariaDbProfile(
      {
        alias: 'lms_main',
        label: 'Formations LMS',
        host: 'localhost',
        port: 3306,
        database: 'dbs_lms',
        username: 'dbu_lms',
        password: 'LmsPassword99!',
        charset: 'utf8mb4',
        tlsMode: 'disabled',
        allowWrites: true,
      },
      dir
    );
    assert.equal(db.ok, true);
    if (!db.ok) return;

    const siteGrant = upsertMariaDbGrant(
      {
        databaseId: db.database.id,
        targetType: 'site',
        targetId: 'formations.ai.studio',
        permission: 'read_write',
        allowDdl: false,
        tablePrefix: 'lms_',
        maxRows: 250,
        enabled: true,
      },
      dir
    );
    assert.equal(siteGrant.ok, true);
    if (!siteGrant.ok) return;
    assert.equal(siteGrant.created, true);

    // Upserting same (databaseId, targetType, targetId) updates existing grant instead of duplicating
    const siteGrantUpdate = upsertMariaDbGrant(
      {
        databaseId: db.database.id,
        targetType: 'site',
        targetId: 'formations.ai.studio',
        permission: 'read_only',
        allowDdl: true,
        tablePrefix: 'lms_',
        maxRows: 100,
        enabled: true,
      },
      dir
    );
    assert.equal(siteGrantUpdate.ok, true);
    if (!siteGrantUpdate.ok) return;
    assert.equal(siteGrantUpdate.created, false);
    assert.equal(siteGrantUpdate.grant.permission, 'read_only');
    assert.equal(siteGrantUpdate.grant.allowDdl, false);

    const wsGrant = upsertMariaDbGrant(
      {
        databaseId: db.database.id,
        targetType: 'workspace',
        targetId: 'ada-dev',
        permission: 'read_only',
        allowDdl: false,
        tablePrefix: '',
        maxRows: 200,
        enabled: true,
      },
      dir
    );
    assert.equal(wsGrant.ok, true);
    if (!wsGrant.ok) return;

    const overview = listMariaDbOverview({ dataDir: dir });
    assert.equal(overview.summary.totalDatabases, 1);
    assert.equal(overview.summary.enabledSiteGrants, 1);
    assert.equal(overview.summary.enabledWorkspaceGrants, 1);
    assert.equal(listGrantsForTarget('workspace', 'ada-dev', dir).length, 1);

    assert.equal(deleteMariaDbGrant(db.database.id, wsGrant.grant.id, dir), true);
    assert.equal(listGrantsForTarget('workspace', 'ada-dev', dir).length, 0);

    // Deleting DB cascades remaining grants
    const deleted = deleteMariaDbProfile(db.database.id, dir);
    assert.equal(deleted.ok, true);
    if (deleted.ok) {
      assert.equal(deleted.removedGrants, 1);
    }
    assert.equal(listMariaDbOverview({ dataDir: dir }).summary.totalGrants, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
