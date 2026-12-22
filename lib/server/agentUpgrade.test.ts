import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgentSelfUpgrade } from './agentUpgrade';
import type { PhpAgentResponse } from './phpClient';

const SAMPLE_BOOTSTRAP = [
  { path: 'src/Deployer.php', content: '<?php // new deployer', encoding: 'utf-8' as const, sha256: 'a'.repeat(64) },
];

const SAMPLE_FULL = [
  { path: 'public/cache/public/.htaccess', content: 'Options -ExecCGI', encoding: 'utf-8' as const, sha256: 'b'.repeat(64) },
  { path: 'src/Cache/CacheStore.php', content: '<?php // cache', encoding: 'utf-8' as const, sha256: 'c'.repeat(64) },
  ...SAMPLE_BOOTSTRAP,
];

test('dry_run against legacy agent detects rejected path and stays read-only with bootstrap_required', async () => {
  const calls: Array<{ dry_run: unknown; paths: string[] }> = [];

  const invokeAgent = async (
    _hostId: string,
    _action: string,
    payload: Record<string, unknown>
  ): Promise<PhpAgentResponse> => {
    const files = (payload.files as Array<{ path: string }>) || [];
    const paths = files.map((f) => f.path);
    calls.push({ dry_run: payload.dry_run, paths });

    if (paths.includes('public/cache/public/.htaccess')) {
      return {
        ok: false,
        error: 'Path is not permitted for agent self-upgrade: public/cache/public/.htaccess',
        httpStatus: 400,
        latencyMs: 25,
      };
    }

    return {
      ok: true,
      httpStatus: 200,
      latencyMs: 20,
      data: {
        dry_run: true,
        up_to_date: false,
        to_update_count: 1,
        to_create_count: 0,
        unchanged_count: 0,
        to_update: ['src/Deployer.php'],
        to_create: [],
      },
    };
  };

  const res = await runAgentSelfUpgrade('host_1', {
    dryRun: true,
    step: 'auto',
    retryDelayMs: 0,
    invokeAgent,
    bootstrapFiles: SAMPLE_BOOTSTRAP,
    fullFiles: SAMPLE_FULL,
  });

  assert.equal(res.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0]?.dry_run, true);
  assert.equal(calls[1]?.dry_run, true);
  assert.deepEqual(calls[1]?.paths, ['src/Deployer.php']);

  const data = res.data as Record<string, unknown>;
  assert.equal(data.bootstrap_required, true);
  assert.equal(data.legacy_rejected_path, 'public/cache/public/.htaccess');
  assert.equal(data.pending_full_file_count, SAMPLE_FULL.length);
});

test('auto apply upgrades legacy agent in 2 steps (Step 1 Deployer.php -> Step 2 full runtime)', async () => {
  let remoteDeployerUpgraded = false;
  const calls: Array<{ dry_run: unknown; paths: string[] }> = [];

  const invokeAgent = async (
    _hostId: string,
    _action: string,
    payload: Record<string, unknown>
  ): Promise<PhpAgentResponse> => {
    const files = (payload.files as Array<{ path: string }>) || [];
    const paths = files.map((f) => f.path);
    calls.push({ dry_run: payload.dry_run, paths });

    if (!remoteDeployerUpgraded && paths.includes('public/cache/public/.htaccess')) {
      return {
        ok: false,
        error: 'Path is not permitted for agent self-upgrade: public/cache/public/.htaccess',
        httpStatus: 400,
        latencyMs: 15,
      };
    }

    if (!remoteDeployerUpgraded && paths.length === 1 && paths[0] === 'src/Deployer.php') {
      remoteDeployerUpgraded = true;
      return {
        ok: true,
        httpStatus: 200,
        latencyMs: 30,
        data: {
          dry_run: false,
          up_to_date: false,
          snapshot_id: 'agent_step1_snap',
          updated_count: 1,
          created_count: 0,
          unchanged_count: 0,
          updated_files: ['src/Deployer.php'],
          created_files: [],
          opcache_cleared: true,
        },
      };
    }

    return {
      ok: true,
      httpStatus: 200,
      latencyMs: 40,
      data: {
        dry_run: false,
        up_to_date: false,
        snapshot_id: 'agent_step2_snap',
        updated_count: 0,
        created_count: 2,
        unchanged_count: 1,
        updated_files: [],
        created_files: ['public/cache/public/.htaccess', 'src/Cache/CacheStore.php'],
        opcache_cleared: true,
      },
    };
  };

  const res = await runAgentSelfUpgrade('host_1', {
    dryRun: false,
    step: 'auto',
    retryDelayMs: 0,
    invokeAgent,
    bootstrapFiles: SAMPLE_BOOTSTRAP,
    fullFiles: SAMPLE_FULL,
  });

  assert.equal(res.ok, true);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[1]?.paths, ['src/Deployer.php']);
  assert.equal(calls[2]?.paths.length, SAMPLE_FULL.length);

  const data = res.data as Record<string, unknown>;
  assert.equal(data.two_step_bootstrap, true);
  assert.equal(data.bootstrap_snapshot_id, 'agent_step1_snap');
  assert.equal(data.snapshot_id, 'agent_step2_snap');
  assert.deepEqual(data.updated_files, ['src/Deployer.php']);
  assert.equal(data.updated_count, 1);
  assert.deepEqual(data.created_files, ['public/cache/public/.htaccess', 'src/Cache/CacheStore.php']);
  assert.equal(data.created_count, 2);
  assert.equal(data.unchanged_count, 0);
});

test('explicit step=bootstrap pushes only src/Deployer.php and marks bootstrap_only', async () => {
  const seenPaths: string[][] = [];
  const invokeAgent = async (
    _hostId: string,
    _action: string,
    payload: Record<string, unknown>
  ): Promise<PhpAgentResponse> => {
    const files = (payload.files as Array<{ path: string }>) || [];
    seenPaths.push(files.map((f) => f.path));
    return {
      ok: true,
      httpStatus: 200,
      latencyMs: 18,
      data: {
        snapshot_id: 'agent_bootstrap_only',
        updated_count: 1,
        created_count: 0,
        unchanged_count: 0,
        updated_files: ['src/Deployer.php'],
        created_files: [],
      },
    };
  };

  const res = await runAgentSelfUpgrade('host_1', {
    dryRun: false,
    step: 'bootstrap',
    retryDelayMs: 0,
    invokeAgent,
    bootstrapFiles: SAMPLE_BOOTSTRAP,
    fullFiles: SAMPLE_FULL,
  });

  assert.equal(res.ok, true);
  assert.deepEqual(seenPaths, [['src/Deployer.php']]);
  const data = res.data as Record<string, unknown>;
  assert.equal(data.bootstrap_only, true);
  assert.equal(data.snapshot_id, 'agent_bootstrap_only');
});
