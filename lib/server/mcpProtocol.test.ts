import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server';
import {
  buildWellKnownManifest,
  classifyError,
  computeToolsSchemaHash,
  DEFAULT_WORKSPACE_MAX_SINGLE_FILE_BYTES,
  DEFAULT_WORKSPACE_QUOTA_BYTES,
  enforceMcpTokenPolicy,
  getMcpSchemaChangelog,
  inferToolAnnotations,
  MCP_LATEST_BREAKING_CHANGE_VERSION,
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_VERSION,
  normalizeMcpArgs,
  sanitizeMcpPolicy,
  toolError,
  toolSuccess,
  validateToolArguments,
  WORKSPACE_DISALLOWED_UPLOAD_EXTENSIONS,
} from './mcpProtocol';
import { createMcpToken, revokeMcpToken, verifyMcpAccess } from './security';

test('sanitizeMcpPolicy strips invalid fields and normalizes valid v1.4 policy values', () => {
  const sanitized = sanitizeMcpPolicy({
    capabilities: ['SQLite', 'vfs', 'invalid_cap', 'sqlite'],
    allowed_dbs: ['Main', 'ANALYTICS'],
    allowed_vfs_prefixes: ['/docs/', '\\exports\\reports/'],
    allowed_kv_prefixes: ['cache:', 'rate:'],
    read_only: true,
    allow_agent_upgrade: true,
    email_daily_cap: 50,
    expires_at: '2035-01-01T00:00:00Z',
  });

  assert.deepEqual(sanitized, {
    capabilities: ['sqlite', 'vfs'],
    allowed_dbs: ['main', 'analytics'],
    allowed_vfs_prefixes: ['docs/', 'exports/reports/'],
    allowed_kv_prefixes: ['cache:', 'rate:'],
    read_only: true,
    allow_agent_upgrade: true,
    email_daily_cap: 50,
    expires_at: '2035-01-01T00:00:00.000Z',
  });

  assert.equal(sanitizeMcpPolicy(null), undefined);
  assert.equal(sanitizeMcpPolicy({}), undefined);
});

test('enforceMcpTokenPolicy blocks expired, read_only writes, disallowed DBs/VFS/KV, and allows dry_run & meta tools', () => {
  const roPolicy = { read_only: true };
  assert.equal(enforceMcpTokenPolicy(roPolicy, 'papihost_whoami', {}).ok, true);
  assert.equal(enforceMcpTokenPolicy(roPolicy, 'papihost_workspace_kv_get', { key: 'a' }).ok, true);
  assert.equal(enforceMcpTokenPolicy(roPolicy, 'papihost_hub_digest', {}).ok, true);
  assert.equal(enforceMcpTokenPolicy(roPolicy, 'papihost_hub_activity', {}).ok, true);
  assert.equal(enforceMcpTokenPolicy(roPolicy, 'papihost_kb_export_bundle', {}).ok, true);
  assert.equal(enforceMcpTokenPolicy(roPolicy, 'papihost_kb_adoption_status', { project_name: 'demo' }).ok, true);
  assert.equal(enforceMcpTokenPolicy(roPolicy, 'papihost_workspace_kv_set', { key: 'a', value: 1 }).ok, false);
  assert.equal(
    enforceMcpTokenPolicy(roPolicy, 'papihost_workspace_kv_set', { key: 'a', value: 1, dry_run: true }).ok,
    true
  );
  assert.equal(
    enforceMcpTokenPolicy(roPolicy, 'papihost_kb_review_batch', {
      items: [{ slug: 'demo', trust_level: 'verified' }],
    }).ok,
    false
  );
  assert.equal(
    enforceMcpTokenPolicy(roPolicy, 'papihost_kb_review_batch', {
      items: [{ slug: 'demo', trust_level: 'verified' }],
      dry_run: true,
    }).ok,
    true
  );
  assert.equal(
    enforceMcpTokenPolicy(roPolicy, 'papihost_workspace_schedule_replay', {
      schedule_id: 'sch_1',
    }).ok,
    false
  );
  assert.equal(
    enforceMcpTokenPolicy(roPolicy, 'papihost_workspace_schedule_replay', {
      schedule_id: 'sch_1',
      dry_run: true,
    }).ok,
    true
  );

  const expiredPolicy = { expires_at: '2020-01-01T00:00:00.000Z' };
  const expCheck = enforceMcpTokenPolicy(expiredPolicy, 'papihost_whoami', {});
  assert.equal(expCheck.ok, false);
  if (!expCheck.ok) {
    assert.equal(expCheck.code, 'UNAUTHORIZED');
  }

  const scopedPolicy = {
    capabilities: ['sqlite', 'vfs', 'kv'],
    allowed_dbs: ['main'],
    allowed_vfs_prefixes: ['docs/'],
    allowed_kv_prefixes: ['cache:'],
  };
  assert.equal(enforceMcpTokenPolicy(scopedPolicy, 'papihost_workspace_db_info', { db_name: 'main' }).ok, true);
  assert.equal(enforceMcpTokenPolicy(scopedPolicy, 'papihost_workspace_db_info', { db_name: 'secret' }).ok, false);
  assert.equal(enforceMcpTokenPolicy(scopedPolicy, 'papihost_workspace_vfs_read', { path: 'docs/a.md' }).ok, true);
  assert.equal(enforceMcpTokenPolicy(scopedPolicy, 'papihost_workspace_vfs_read', { path: 'private/a.md' }).ok, false);
  assert.equal(
    enforceMcpTokenPolicy(scopedPolicy, 'papihost_workspace_vfs_write_batch', {
      files: [
        { path: 'docs/a.md', content: 'ok' },
        { path: 'docs/sub/b.md', content: 'ok' },
      ],
    }).ok,
    true
  );
  assert.equal(
    enforceMcpTokenPolicy(scopedPolicy, 'papihost_workspace_vfs_write_batch', {
      files: [
        { path: 'docs/a.md', content: 'ok' },
        { path: 'private/secret.md', content: 'blocked' },
      ],
    }).ok,
    false
  );
  assert.equal(
    enforceMcpTokenPolicy(scopedPolicy, 'papihost_workspace_vfs_write_batch', {
      files: [{ path: 'docs/../private/secret.md', content: 'blocked' }],
    }).ok,
    false
  );
  assert.equal(
    enforceMcpTokenPolicy(roPolicy, 'papihost_workspace_vfs_write_batch', {
      files: [{ path: 'docs/a.md', content: 'blocked' }],
    }).ok,
    false
  );
  assert.equal(
    enforceMcpTokenPolicy(roPolicy, 'papihost_workspace_vfs_write_batch', {
      files: [{ path: 'docs/a.md', content: 'preview' }],
      dry_run: true,
    }).ok,
    true
  );
  assert.equal(enforceMcpTokenPolicy(scopedPolicy, 'papihost_workspace_kv_get', { key: 'cache:x' }).ok, true);
  assert.equal(enforceMcpTokenPolicy(scopedPolicy, 'papihost_workspace_kv_get', { key: 'secret:x' }).ok, false);
  assert.equal(enforceMcpTokenPolicy(scopedPolicy, 'papihost_send_email', {}).ok, false);
});

test('normalizeMcpArgs maps camelCase and shorthand aliases without overriding explicit snake_case', () => {
  const args = normalizeMcpArgs(
    { db: 'analytics', dryRun: true, autoCreate: true, memberId: 'ada', db_name: 'explicit' },
    'papihost_workspace_db_batch'
  );
  assert.equal(args.db_name, 'explicit');
  assert.equal(args.dry_run, true);
  assert.equal(args.auto_create, true);
  assert.equal(args.member_id, 'ada');

  const batchArgs = normalizeMcpArgs(
    {
      memberId: 'ada',
      dryRun: true,
      items: [{ path: 'templates/a.html', content: '<h1>Hi</h1>', ifMatch: 'abc', ttlSeconds: 300 }],
    },
    'papihost_workspace_vfs_write_batch'
  );
  assert.equal(batchArgs.member_id, 'ada');
  assert.equal(batchArgs.dry_run, true);
  assert.ok(Array.isArray(batchArgs.files) && batchArgs.files.length === 1);
  assert.equal((batchArgs.files as Array<Record<string, unknown>>)[0].if_match, 'abc');
  assert.equal((batchArgs.files as Array<Record<string, unknown>>)[0].ttl_seconds, 300);

  const hubArgs = normalizeMcpArgs(
    {
      updatedSince: '2026-01-01T00:00:00Z',
      sortBy: 'updated_at',
      includeRevisions: false,
      eventType: 'revisions',
      onboardingOnly: true,
      includeExamples: false,
      includeAntiPatterns: false,
      includeTip: true,
    },
    'papihost_kb_export_bundle'
  );
  assert.equal(hubArgs.updated_since, '2026-01-01T00:00:00Z');
  assert.equal(hubArgs.sort_by, 'updated_at');
  assert.equal(hubArgs.include_revisions, false);
  assert.equal(hubArgs.event_type, 'revisions');
  assert.equal(hubArgs.onboarding_only, true);
  assert.equal(hubArgs.include_examples, false);
  assert.equal(hubArgs.include_anti_patterns, false);
  assert.equal(hubArgs.include_tip, true);

  const upgradeArgs = normalizeMcpArgs(
    {
      dryRun: true,
      expectedPlanHash: 'abc123',
      clearOpcache: true,
      autoRollback: true,
      healthCheckUrl: 'https://applh.com/api/health',
      healthCheckStatus: 200,
      allowAgentUpgrade: true,
    },
    'papihost_agent_upgrade'
  );
  assert.equal(upgradeArgs.dry_run, true);
  assert.equal(upgradeArgs.expected_plan_hash, 'abc123');
  assert.equal(upgradeArgs.clear_opcache, true);
  assert.equal(upgradeArgs.auto_rollback, true);
  assert.equal(upgradeArgs.health_check_url, 'https://applh.com/api/health');
  assert.equal(upgradeArgs.health_check_status, 200);
  assert.equal(upgradeArgs.allow_agent_upgrade, true);

  const reviewBatchArgs = normalizeMcpArgs(
    {
      dryRun: true,
      items: [
        {
          slug: 'demo-std',
          trustLevel: 'verified',
          moderationNotes: 'Approved.',
          supersedesSlug: 'old-std',
        },
      ],
    },
    'papihost_kb_review_batch'
  );
  assert.equal(reviewBatchArgs.dry_run, true);
  assert.ok(Array.isArray(reviewBatchArgs.items) && reviewBatchArgs.items.length === 1);
  assert.equal((reviewBatchArgs.items as Array<Record<string, unknown>>)[0].trust_level, 'verified');
  assert.equal((reviewBatchArgs.items as Array<Record<string, unknown>>)[0].moderation_notes, 'Approved.');
  assert.equal((reviewBatchArgs.items as Array<Record<string, unknown>>)[0].supersedes_slug, 'old-std');

  const scheduleReplayArgs = normalizeMcpArgs(
    {
      scheduleId: 'sch_dead_1',
      resetDeadLetter: true,
      runImmediately: true,
      idempotencyKey: 'sync-hourly-v1',
      dryRun: true,
    },
    'papihost_workspace_schedule_replay'
  );
  assert.equal(scheduleReplayArgs.schedule_id, 'sch_dead_1');
  assert.equal(scheduleReplayArgs.reset_dead_letter, true);
  assert.equal(scheduleReplayArgs.run_immediately, true);
  assert.equal(scheduleReplayArgs.idempotency_key, 'sync-hourly-v1');
  assert.equal(scheduleReplayArgs.dry_run, true);
});

test('toolSuccess, toolError, classifyError, inferToolAnnotations, and buildWellKnownManifest return expected shapes', () => {
  const okEnv = toolSuccess({ ping: true });
  assert.equal(okEnv.isError, false);
  assert.deepEqual(okEnv.structuredContent, { ping: true });

  const errEnv = toolError('FORBIDDEN', 'Denied', { tool: 'x' });
  assert.equal(errEnv.isError, true);
  assert.equal(errEnv.structuredContent.code, 'FORBIDDEN');

  assert.equal(classifyError('Unauthorized token', 401), 'UNAUTHORIZED');
  assert.equal(classifyError('Database foo not found'), 'DB_NOT_FOUND');

  const delHints = inferToolAnnotations('papihost_delete_file');
  assert.equal(delHints.readOnlyHint, false);
  assert.equal(delHints.destructiveHint, true);

  const batchHints = inferToolAnnotations('papihost_workspace_vfs_write_batch');
  assert.equal(batchHints.readOnlyHint, false);
  assert.equal(batchHints.destructiveHint, false);
  assert.equal(batchHints.idempotentHint, true);

  for (const roHubTool of [
    'papihost_hub_digest',
    'papihost_hub_activity',
    'papihost_kb_export_bundle',
    'papihost_kb_adoption_status',
  ]) {
    const hints = inferToolAnnotations(roHubTool);
    assert.equal(hints.readOnlyHint, true, `${roHubTool} should advertise readOnlyHint=true`);
    assert.equal(hints.destructiveHint, false);
  }

  const manifest = buildWellKnownManifest('https://console.example.com/');
  assert.equal(manifest.version, MCP_SERVER_VERSION);
  assert.equal(manifest.protocol_version, MCP_PROTOCOL_VERSION);
  assert.equal(manifest.endpoint, 'https://console.example.com/api/mcp');
});

test('Control Plane token issuance, verification, expiration, revocation, and PAPIHOST_MCP_TOKEN env fallback work end-to-end', () => {
  const makeReq = (bearer?: string) =>
    new NextRequest('http://localhost:3000/api/mcp', {
      headers: bearer ? { Authorization: `Bearer ${bearer}` } : {},
    });

  // 1. Missing bearer token
  const missing = verifyMcpAccess(makeReq());
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'missing');

  // 2. Freshly issued Control Plane token succeeds
  const created = createMcpToken('Unit Test Agent', { kind: 'admin' }, { read_only: true });
  try {
    assert.ok(created.token.startsWith('ph_mcp_'));
    const valid = verifyMcpAccess(makeReq(created.token));
    assert.equal(valid.ok, true);
    assert.equal(valid.actor, 'mcp:Unit Test Agent');
    assert.equal(valid.policy?.read_only, true);

    // 3. Revoked token is rejected with clear reason
    assert.equal(revokeMcpToken(created.id), true);
    const afterRevoke = verifyMcpAccess(makeReq(created.token));
    assert.equal(afterRevoke.ok, false);
    assert.equal(afterRevoke.reason, 'invalid');
    assert.match(afterRevoke.error || '', /Control Plane/i);
  } finally {
    revokeMcpToken(created.id);
  }

  // 4. Expired token returns expired reason & error message
  const expiredTok = createMcpToken(
    'Expired Test Agent',
    { kind: 'admin' },
    { expires_at: '2020-01-01T00:00:00.000Z' }
  );
  try {
    const expiredCheck = verifyMcpAccess(makeReq(expiredTok.token));
    assert.equal(expiredCheck.ok, false);
    assert.equal(expiredCheck.reason, 'expired');
    assert.match(expiredCheck.error || '', /expired/i);
  } finally {
    revokeMcpToken(expiredTok.id);
  }

  // 5. PAPIHOST_MCP_TOKEN env variable is accepted on /api/mcp
  const prevEnv = process.env.PAPIHOST_MCP_TOKEN;
  process.env.PAPIHOST_MCP_TOKEN = 'ph_mcp_env_test_secret_token_1234567890';
  try {
    const envCheck = verifyMcpAccess(makeReq('ph_mcp_env_test_secret_token_1234567890'));
    assert.equal(envCheck.ok, true);
    assert.equal(envCheck.actor, 'env-direct-mcp-token');
  } finally {
    if (prevEnv === undefined) {
      delete process.env.PAPIHOST_MCP_TOKEN;
    } else {
      process.env.PAPIHOST_MCP_TOKEN = prevEnv;
    }
  }
});

test('computeToolsSchemaHash is deterministic across tool and key ordering and reacts to schema changes', () => {
  const toolA = {
    name: 'papihost_alpha',
    description: 'Alpha tool',
    inputSchema: {
      type: 'object',
      properties: {
        zeta: { type: 'string', description: 'Z' },
        alpha: { type: 'number', description: 'A' },
      },
      required: ['alpha'],
      additionalProperties: false,
    },
  };
  const toolB = {
    name: 'papihost_beta',
    description: 'Beta tool',
    inputSchema: {
      additionalProperties: false,
      required: ['beta'],
      properties: {
        beta: { description: 'B', type: 'boolean' },
      },
      type: 'object',
    },
  };

  const hash1 = computeToolsSchemaHash([toolA, toolB]);
  const hash2 = computeToolsSchemaHash([
    {
      description: 'Beta tool',
      name: 'papihost_beta',
      inputSchema: {
        type: 'object',
        properties: { beta: { type: 'boolean', description: 'B' } },
        required: ['beta'],
        additionalProperties: false,
      },
    },
    {
      inputSchema: {
        additionalProperties: false,
        required: ['alpha'],
        properties: {
          alpha: { description: 'A', type: 'number' },
          zeta: { description: 'Z', type: 'string' },
        },
        type: 'object',
      },
      name: 'papihost_alpha',
      description: 'Alpha tool',
    },
  ]);

  assert.match(hash1, /^[a-f0-9]{64}$/);
  assert.equal(hash1, hash2);

  // Mutating any schema field changes the hash
  const hashMutated = computeToolsSchemaHash([
    toolA,
    {
      ...toolB,
      inputSchema: {
        ...toolB.inputSchema,
        required: [],
      },
    },
  ]);
  assert.notEqual(hash1, hashMutated);
});

test('validateToolArguments enforces strict argument checking while preserving declared aliases', () => {
  const validateDef = {
    name: 'papihost_plugins_validate',
    inputSchema: {
      type: 'object',
      properties: {
        hostId: { type: 'string' },
        manifest: { type: 'object' },
        manifest_json: { type: 'string' },
        php_code: { type: 'string' },
      },
      additionalProperties: false,
    },
  };

  // Passing `code` instead of `php_code` must be rejected with an actionable hint
  const badCode = validateToolArguments('papihost_plugins_validate', { code: '<?php exec("id");' }, validateDef);
  assert.equal(badCode.ok, false);
  if (!badCode.ok) {
    assert.deepEqual(badCode.unexpected_keys, ['code']);
    assert.ok(badCode.allowed_keys.includes('php_code'));
    assert.match(badCode.message, /php_code/);
  }

  // Valid php_code passes
  assert.equal(
    validateToolArguments('papihost_plugins_validate', { php_code: '<?php echo 1;' }, validateDef).ok,
    true
  );

  // Declared camelCase/shorthand aliases whose canonical target exists on the tool are allowed
  const dbBatchDef = {
    name: 'papihost_workspace_db_batch',
    inputSchema: {
      type: 'object',
      properties: {
        member_id: { type: 'string' },
        db_name: { type: 'string' },
        statements: { type: 'array' },
        dry_run: { type: 'boolean' },
        auto_create: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  };
  assert.equal(
    validateToolArguments(
      'papihost_workspace_db_batch',
      { db: 'main', dryRun: true, autoCreate: true, memberId: 'ada', statements: [] },
      dbBatchDef,
      true
    ).ok,
    true
  );

  // Alias whose canonical target does NOT exist on that tool must still be rejected
  const badAlias = validateToolArguments(
    'papihost_plugins_validate',
    { db: 'main' },
    validateDef,
    false
  );
  assert.equal(badAlias.ok, false);
  if (!badAlias.ok) {
    assert.deepEqual(badAlias.unexpected_keys, ['db']);
  }

  // Mutating tool rejects unknown arguments even if additionalProperties is omitted
  const mutatingWithoutFlag = {
    name: 'papihost_workspace_vfs_write',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        content: { type: 'string' },
      },
    },
  };
  const mutatingErr = validateToolArguments(
    'papihost_workspace_vfs_write',
    { path: 'a.txt', content: 'ok', sneaky: true },
    mutatingWithoutFlag,
    true
  );
  assert.equal(mutatingErr.ok, false);
  if (!mutatingErr.ok) {
    assert.deepEqual(mutatingErr.unexpected_keys, ['sneaky']);
  }

  // Workspace upload limit constants sanity check (25 MB matches PHP MemberManager::DEFAULT_QUOTA_BYTES)
  assert.equal(DEFAULT_WORKSPACE_QUOTA_BYTES, 25 * 1024 * 1024);
  assert.equal(DEFAULT_WORKSPACE_MAX_SINGLE_FILE_BYTES, 25 * 1024 * 1024);
  assert.equal(WORKSPACE_DISALLOWED_UPLOAD_EXTENSIONS.length, 46);
  assert.ok(WORKSPACE_DISALLOWED_UPLOAD_EXTENSIONS.includes('php'));
  assert.ok(WORKSPACE_DISALLOWED_UPLOAD_EXTENSIONS.includes('svg'));
  assert.equal(WORKSPACE_DISALLOWED_UPLOAD_EXTENSIONS.includes('bin'), false);
});

test('v1.7.0 MCP protocol enforces read_only, allowed_vfs_prefixes, vfs capability, aliases, and annotations for sync/batch/copy/share tools', () => {
  assert.equal(MCP_SERVER_VERSION, '1.8.1');
  assert.equal(MCP_LATEST_BREAKING_CHANGE_VERSION, '1.6.1');

  const roPolicy = { read_only: true };
  for (const roTool of [
    'papihost_workspace_vfs_changes',
    'papihost_workspace_vfs_stat_batch',
    'papihost_workspace_vfs_presign_download_batch',
    'papihost_workspace_share_list',
  ]) {
    assert.equal(enforceMcpTokenPolicy(roPolicy, roTool, {}).ok, true, `${roTool} must be allowed on read_only token`);
    const hints = inferToolAnnotations(roTool);
    assert.equal(hints.readOnlyHint, true, `${roTool} must advertise readOnlyHint=true`);
    assert.equal(hints.destructiveHint, false);
  }

  for (const mutTool of [
    'papihost_workspace_vfs_copy',
    'papihost_workspace_vfs_presign_upload_batch',
    'papihost_workspace_share_create',
    'papihost_workspace_share_revoke',
  ]) {
    assert.equal(enforceMcpTokenPolicy(roPolicy, mutTool, {}).ok, false, `${mutTool} must be blocked on read_only token`);
    assert.equal(
      enforceMcpTokenPolicy(roPolicy, mutTool, { dry_run: true }).ok,
      true,
      `${mutTool} must allow dry_run on read_only token`
    );
  }

  assert.equal(inferToolAnnotations('papihost_workspace_share_revoke').destructiveHint, true);

  const vfsScopedPolicy = {
    capabilities: ['vfs'],
    allowed_vfs_prefixes: ['docs/'],
  };
  assert.equal(
    enforceMcpTokenPolicy(vfsScopedPolicy, 'papihost_workspace_share_create', {
      scope: 'link',
      path_or_prefix: 'docs/report.pdf',
    }).ok,
    true
  );
  assert.equal(
    enforceMcpTokenPolicy(vfsScopedPolicy, 'papihost_workspace_share_create', {
      scope: 'link',
      path_or_prefix: 'private/secret.pdf',
    }).ok,
    false
  );
  assert.equal(
    enforceMcpTokenPolicy(vfsScopedPolicy, 'papihost_workspace_vfs_copy', {
      source_path: 'docs/a.png',
      dest_path: 'docs/b.png',
    }).ok,
    true
  );
  assert.equal(
    enforceMcpTokenPolicy(vfsScopedPolicy, 'papihost_workspace_vfs_copy', {
      source_path: 'docs/a.png',
      dest_path: 'private/b.png',
    }).ok,
    false
  );
  assert.equal(
    enforceMcpTokenPolicy(vfsScopedPolicy, 'papihost_workspace_vfs_stat_batch', {
      paths: ['docs/a.png', 'docs/../private/b.png'],
    }).ok,
    false
  );
  assert.equal(
    enforceMcpTokenPolicy(vfsScopedPolicy, 'papihost_workspace_vfs_presign_download_batch', {
      entries: [{ path: 'docs/a.png' }, { path: 'private/b.png' }],
    }).ok,
    false
  );
  assert.equal(
    enforceMcpTokenPolicy(vfsScopedPolicy, 'papihost_workspace_vfs_presign_upload_batch', {
      entries: [{ path: 'docs/new.png' }],
    }).ok,
    true
  );

  // CamelCase and nested entries[] alias normalization
  const copyArgs = normalizeMcpArgs(
    { sourcePath: 'docs/a.png', destPath: 'docs/b.png', ttlSeconds: 3600, dryRun: true },
    'papihost_workspace_vfs_copy'
  );
  assert.equal(copyArgs.source_path, 'docs/a.png');
  assert.equal(copyArgs.dest_path, 'docs/b.png');
  assert.equal(copyArgs.ttl_seconds, 3600);
  assert.equal(copyArgs.dry_run, true);

  const shareArgs = normalizeMcpArgs(
    {
      pathOrPrefix: 'docs/shared/',
      targetMemberId: 'mem_bob',
      maxDownloads: 5,
      expiresInSeconds: 7200,
    },
    'papihost_workspace_share_create'
  );
  assert.equal(shareArgs.path_or_prefix, 'docs/shared/');
  assert.equal(shareArgs.target_member_id, 'mem_bob');
  assert.equal(shareArgs.max_downloads, 5);
  assert.equal(shareArgs.expires_in_seconds, 7200);

  const revokeArgs = normalizeMcpArgs({ id: 'shr_abc123' }, 'papihost_workspace_share_revoke');
  assert.equal(revokeArgs.share_id, 'shr_abc123');

  const changesArgs = normalizeMcpArgs(
    { sinceCursor: '42', ownerMemberId: 'mem_alice', includeDeleted: true },
    'papihost_workspace_vfs_changes'
  );
  assert.equal(changesArgs.since_cursor, '42');
  assert.equal(changesArgs.owner_member_id, 'mem_alice');
  assert.equal(changesArgs.include_deleted, true);

  const uploadBatchArgs = normalizeMcpArgs(
    {
      entries: [
        {
          path: 'docs/photo.webp',
          expiresInSeconds: 900,
          maxBytes: 204800,
          expectedSha256: 'a'.repeat(64),
          ttlSeconds: 86400,
        },
      ],
    },
    'papihost_workspace_vfs_presign_upload_batch'
  );
  const firstEntry = (uploadBatchArgs.entries as Array<Record<string, unknown>>)[0];
  assert.equal(firstEntry.expires_in_seconds, 900);
  assert.equal(firstEntry.max_bytes, 204800);
  assert.equal(firstEntry.expected_sha256, 'a'.repeat(64));
  assert.equal(firstEntry.ttl_seconds, 86400);
});

test('v1.8.0 MCP protocol enforces hub capability, read_only guards, aliases, and machine-readable schema changelog', () => {
  const roPolicy = { read_only: true };
  for (const roTool of [
    'papihost_schema_changelog',
    'papihost_project_get',
    'papihost_project_list',
    'papihost_handoff_list',
    'papihost_handoff_get',
    'papihost_agent_inbox_list',
  ]) {
    assert.equal(enforceMcpTokenPolicy(roPolicy, roTool, {}).ok, true, `${roTool} must be allowed on read_only token`);
    assert.equal(inferToolAnnotations(roTool).readOnlyHint, true, `${roTool} must advertise readOnlyHint=true`);
  }

  for (const mutTool of [
    'papihost_project_register',
    'papihost_handoff_create',
    'papihost_handoff_reply',
    'papihost_handoff_update_status',
    'papihost_agent_inbox_ack',
  ]) {
    assert.equal(enforceMcpTokenPolicy(roPolicy, mutTool, {}).ok, false, `${mutTool} must be blocked on read_only token`);
    assert.equal(
      enforceMcpTokenPolicy(roPolicy, mutTool, { dry_run: true }).ok,
      true,
      `${mutTool} must allow dry_run on read_only token`
    );
  }

  const hubOnlyPolicy = { capabilities: ['hub'] };
  assert.equal(enforceMcpTokenPolicy(hubOnlyPolicy, 'papihost_project_list', {}).ok, true);
  assert.equal(enforceMcpTokenPolicy(hubOnlyPolicy, 'papihost_handoff_list', {}).ok, true);
  assert.equal(enforceMcpTokenPolicy(hubOnlyPolicy, 'papihost_agent_inbox_list', {}).ok, true);
  assert.equal(enforceMcpTokenPolicy(hubOnlyPolicy, 'papihost_schema_changelog', {}).ok, true);

  const nonHubPolicy = { capabilities: ['sqlite'] };
  assert.equal(enforceMcpTokenPolicy(nonHubPolicy, 'papihost_project_list', {}).ok, false);
  assert.equal(enforceMcpTokenPolicy(nonHubPolicy, 'papihost_handoff_create', {}).ok, false);
  assert.equal(enforceMcpTokenPolicy(nonHubPolicy, 'papihost_agent_inbox_list', {}).ok, false);
  assert.equal(enforceMcpTokenPolicy(nonHubPolicy, 'papihost_schema_changelog', {}).ok, false);

  const handoffArgs = normalizeMcpArgs(
    {
      id: 'hnd_abc',
      fromProject: 'papihost-core',
      toProjects: ['MOBANT'],
      summaryMarkdown: 'Adopt v1.8.0',
      contractJson: { a: 1 },
      acceptanceCriteria: ['Works'],
    },
    'papihost_handoff_create'
  );
  assert.equal(handoffArgs.handoff_id, 'hnd_abc');
  assert.equal(handoffArgs.from_project, 'papihost-core');
  assert.deepEqual(handoffArgs.to_projects, ['MOBANT']);
  assert.equal(handoffArgs.summary_markdown, 'Adopt v1.8.0');
  assert.deepEqual(handoffArgs.contract_json, { a: 1 });
  assert.deepEqual(handoffArgs.acceptance_criteria, ['Works']);

  const digestArgs = normalizeMcpArgs({ forProject: 'MOBANT' }, 'papihost_hub_digest');
  assert.equal(digestArgs.for_project, 'MOBANT');

  const fakeHash = 'b'.repeat(64);
  const all = getMcpSchemaChangelog({}, 173, fakeHash) as {
    server_version: string;
    latest_breaking_change_version: string;
    up_to_date: boolean;
    count: number;
    entries: Array<{ version: string; added_tools: string[] }>;
  };
  assert.equal(all.server_version, '1.8.1');
  assert.equal(all.latest_breaking_change_version, '1.6.1');
  assert.equal(all.up_to_date, false);
  assert.equal(all.count, 4);
  assert.equal(all.entries[0].version, '1.8.1');
  assert.equal(all.entries[0].added_tools.length, 9);
  assert.equal(all.entries[1].version, '1.8.0');
  assert.equal(all.entries[1].added_tools.length, 11);

  const upToDate = getMcpSchemaChangelog({ since_hash: fakeHash }, 173, fakeHash) as {
    up_to_date: boolean;
    count: number;
  };
  assert.equal(upToDate.up_to_date, true);
  assert.equal(upToDate.count, 0);

  const since170 = getMcpSchemaChangelog({ since_version: '1.7.0' }, 173, fakeHash) as {
    count: number;
    entries: Array<{ version: string }>;
  };
  assert.equal(since170.count, 2);
  assert.equal(since170.entries[0].version, '1.8.1');
  assert.equal(since170.entries[1].version, '1.8.0');

  const since180 = getMcpSchemaChangelog({ since_version: '1.8.0' }, 173, fakeHash) as {
    count: number;
    entries: Array<{ version: string; added_tools: string[] }>;
  };
  assert.equal(since180.count, 1);
  assert.equal(since180.entries[0].version, '1.8.1');
  assert.equal(since180.entries[0].added_tools.length, 9);
});

test('v1.8.1 MCP protocol enforces github_read capability gate, allowed_projects sanitization, read_only guards, annotations, and aliases', () => {
  const sanitized = sanitizeMcpPolicy({
    capabilities: ['github_read', 'HUB', 'unknown_cap'],
    allowed_projects: [' MOBANT ', 'servant', 'mobant', 'bad project name!'],
  });
  assert.deepEqual(sanitized, {
    capabilities: ['github_read', 'hub'],
    allowed_projects: ['mobant', 'servant'],
  });

  // github_read tools must require github_read capability and NOT files or hub
  const filesAndHubOnly = { capabilities: ['files', 'hub'] };
  const githubOnly = { capabilities: ['github_read'] };
  for (const ghTool of [
    'papihost_github_manifest',
    'papihost_github_repo_tree',
    'papihost_github_read_file',
    'papihost_github_readme',
  ]) {
    assert.equal(
      enforceMcpTokenPolicy(filesAndHubOnly, ghTool, {}).ok,
      false,
      `${ghTool} must require explicit github_read capability`
    );
    assert.equal(
      enforceMcpTokenPolicy(githubOnly, ghTool, {}).ok,
      true,
      `${ghTool} must be allowed when github_read capability is granted`
    );
    assert.equal(
      enforceMcpTokenPolicy({ read_only: true }, ghTool, {}).ok,
      true,
      `${ghTool} must be allowed on read_only token`
    );
    const hints = inferToolAnnotations(ghTool);
    assert.equal(hints.readOnlyHint, true, `${ghTool} must have readOnlyHint=true`);
    assert.equal(hints.openWorldHint, true, `${ghTool} must have openWorldHint=true`);
  }

  // Project docs and CI tools require hub capability and enforce read_only correctly
  const roPolicy = { read_only: true };
  for (const roTool of [
    'papihost_project_doc_list',
    'papihost_project_doc_get',
    'papihost_ci_status_list',
    'papihost_ci_status_get',
  ]) {
    assert.equal(enforceMcpTokenPolicy(roPolicy, roTool, {}).ok, true);
    assert.equal(enforceMcpTokenPolicy({ capabilities: ['hub'] }, roTool, {}).ok, true);
    assert.equal(enforceMcpTokenPolicy({ capabilities: ['sqlite'] }, roTool, {}).ok, false);
    assert.equal(inferToolAnnotations(roTool).readOnlyHint, true);
  }

  assert.equal(enforceMcpTokenPolicy(roPolicy, 'papihost_project_doc_publish', {}).ok, false);
  assert.equal(enforceMcpTokenPolicy(roPolicy, 'papihost_project_doc_publish', { dry_run: true }).ok, true);
  assert.equal(inferToolAnnotations('papihost_project_doc_publish').readOnlyHint, false);

  // Alias normalization for v1.8.1 tools
  const ghFileArgs = normalizeMcpArgs(
    { startLine: 10, maxLines: 50, verifyManifestSha256: true, projectName: 'papihost-core' },
    'papihost_github_read_file'
  );
  assert.equal(ghFileArgs.start_line, 10);
  assert.equal(ghFileArgs.max_lines, 50);
  assert.equal(ghFileArgs.verify_manifest_sha256, true);
  assert.equal(ghFileArgs.project_name, 'papihost-core');

  const docGetArgs = normalizeMcpArgs({ id: 'pdoc_123', includeContent: true }, 'papihost_project_doc_get');
  assert.equal(docGetArgs.doc_id, 'pdoc_123');
  assert.equal(docGetArgs.include_content, true);

  const ciGetArgs = normalizeMcpArgs({ id: 'ci_run_123' }, 'papihost_ci_status_get');
  assert.equal(ciGetArgs.run_id, 'ci_run_123');
});



