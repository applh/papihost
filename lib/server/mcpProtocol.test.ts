import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildWellKnownMcpManifest,
  classifyError,
  enforceMcpTokenPolicy,
  inferToolAnnotations,
  inferToolOutputSchema,
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_VERSION,
  normalizeMcpArgs,
  sanitizeMcpPolicy,
  toolError,
  toolSuccess,
} from './mcpProtocol';

test('normalizeMcpArgs converts camelCase and shorthand aliases to canonical snake_case without clobbering explicit snake_case', () => {
  const res = normalizeMcpArgs(
    {
      db: 'crm',
      maxRows: 50,
      dryRun: true,
      ifMatch: 'etag123',
      ttlSeconds: 600,
      idempotencyKey: 'idem-1',
      cronExpr: '*/5 * * * *',
      signingSecret: 'shhh',
    },
    'papihost_workspace_schedule_create'
  );
  assert.equal(res.db_name, 'crm');
  assert.equal(res.max_rows, 50);
  assert.equal(res.dry_run, true);
  assert.equal(res.if_match, 'etag123');
  assert.equal(res.ttl_seconds, 600);
  assert.equal(res.idempotency_key, 'idem-1');
  assert.equal(res.cron, '*/5 * * * *');
  assert.equal(res.signing_secret, 'shhh');

  // Explicit snake_case takes precedence
  const explicit = normalizeMcpArgs(
    { db: 'ignored', db_name: 'canonical_db' },
    'papihost_workspace_db_query'
  );
  assert.equal(explicit.db_name, 'canonical_db');

  // VFS move aliases
  const moved = normalizeMcpArgs(
    { from: 'a/old.txt', to: 'b/new.txt' },
    'papihost_workspace_vfs_move'
  );
  assert.equal(moved.from_path, 'a/old.txt');
  assert.equal(moved.to_path, 'b/new.txt');
});

test('sanitizeMcpPolicy strips invalid capabilities, normalizes paths, and validates timestamps', () => {
  const policy = sanitizeMcpPolicy({
    capabilities: ['sqlite:read', 'INVALID_CAP', 'vfs:write', 'sqlite:read'],
    allowed_dbs: ['Main', 'bad db!'],
    allowed_vfs_prefixes: ['/uploads//images/', 'notes/'],
    allowed_kv_prefixes: ['session:'],
    email_daily_cap: 25,
    read_only: true,
    expires_at: '2030-01-01T00:00:00Z',
  });
  assert.ok(policy);
  assert.deepEqual(policy.capabilities, ['sqlite:read', 'vfs:write']);
  assert.deepEqual(policy.allowed_dbs, ['main']);
  assert.deepEqual(policy.allowed_vfs_prefixes, ['uploads/images/', 'notes/']);
  assert.deepEqual(policy.allowed_kv_prefixes, ['session:']);
  assert.equal(policy.email_daily_cap, 25);
  assert.equal(policy.read_only, true);
  assert.equal(policy.expires_at, '2030-01-01T00:00:00.000Z');
});

test('enforceMcpTokenPolicy blocks read-only writes, disallowed DBs, disallowed VFS/KV prefixes, and expired tokens', () => {
  const roBlock = enforceMcpTokenPolicy(
    { read_only: true },
    'papihost_workspace_kv_set',
    { key: 'k', value: 'v' }
  );
  assert.equal(roBlock.ok, false);
  if (!roBlock.ok) assert.equal(roBlock.code, 'FORBIDDEN');

  const roAllow = enforceMcpTokenPolicy(
    { read_only: true },
    'papihost_workspace_kv_get',
    { key: 'k' }
  );
  assert.equal(roAllow.ok, true);

  const dbBlock = enforceMcpTokenPolicy(
    { allowed_dbs: ['main'] },
    'papihost_workspace_db_query',
    { db_name: 'billing', mode: 'tables' }
  );
  assert.equal(dbBlock.ok, false);

  const vfsBlock = enforceMcpTokenPolicy(
    { allowed_vfs_prefixes: ['public/'] },
    'papihost_workspace_vfs_read',
    { path: 'secrets/env.txt' }
  );
  assert.equal(vfsBlock.ok, false);

  const kvAllow = enforceMcpTokenPolicy(
    { allowed_kv_prefixes: ['cache:'] },
    'papihost_workspace_kv_get',
    { key: 'cache:homepage' }
  );
  assert.equal(kvAllow.ok, true);

  const expired = enforceMcpTokenPolicy(
    { expires_at: '2020-01-01T00:00:00Z' },
    'papihost_whoami',
    {}
  );
  assert.equal(expired.ok, false);
  if (!expired.ok) assert.equal(expired.code, 'UNAUTHORIZED');
});

test('toolSuccess, toolError, classifyError, annotations, outputSchema, and well-known manifest adhere to v1.4.0 contract', () => {
  const okEnv = toolSuccess({ count: 2 });
  assert.equal(okEnv.isError, false);
  assert.deepEqual(okEnv.structuredContent, { count: 2 });

  const errEnv = toolError('CONFLICT', 'ETag mismatch', { expected: 'abc' });
  assert.equal(errEnv.isError, true);
  assert.equal(errEnv.structuredContent.code, 'CONFLICT');
  assert.equal(errEnv.structuredContent.expected, 'abc');

  assert.equal(classifyError('Quota exceeded for member', 422), 'QUOTA_EXCEEDED');
  assert.equal(classifyError('Rate limit hit', 429), 'RATE_LIMITED');
  assert.equal(classifyError('Database analytics not found', 404), 'DB_NOT_FOUND');

  const delAnn = inferToolAnnotations('papihost_workspace_vfs_delete');
  assert.equal(delAnn.destructiveHint, true);
  assert.equal(delAnn.readOnlyHint, false);

  const getAnn = inferToolAnnotations('papihost_workspace_kv_get');
  assert.equal(getAnn.readOnlyHint, true);
  assert.equal(getAnn.destructiveHint, false);

  const whoamiSchema = inferToolOutputSchema('papihost_whoami');
  assert.equal(whoamiSchema.type, 'object');

  const manifest = buildWellKnownMcpManifest('https://console.example.com/');
  assert.equal((manifest.server as { version: string }).version, MCP_SERVER_VERSION);
  assert.equal(manifest.protocol_version, MCP_PROTOCOL_VERSION);
  assert.equal(
    (manifest.transport as { endpoint: string }).endpoint,
    'https://console.example.com/api/mcp'
  );
});
