import { callPhpAgent, type PhpAgentResponse } from './phpClient';
import {
  buildAgentBootstrapFiles,
  buildAgentUpgradeFiles,
  type AgentUpgradeFileEntry,
} from './phpSrc';

export type AgentUpgradeStep = 'auto' | 'bootstrap' | 'full';

export interface RunAgentSelfUpgradeOptions {
  dryRun?: boolean;
  clearOpcache?: boolean;
  step?: AgentUpgradeStep;
  retryDelayMs?: number;
  invokeAgent?: (
    hostId: string,
    action: string,
    payload: Record<string, unknown>,
    actor: string
  ) => Promise<PhpAgentResponse>;
  fullFiles?: AgentUpgradeFileEntry[];
  bootstrapFiles?: AgentUpgradeFileEntry[];
}

interface AgentUpgradePayloadData {
  dry_run?: boolean;
  up_to_date?: boolean;
  snapshot_id?: string;
  updated_count?: number;
  created_count?: number;
  to_update_count?: number;
  to_create_count?: number;
  unchanged_count?: number;
  updated_files?: string[];
  created_files?: string[];
  to_update?: string[];
  to_create?: string[];
  unchanged?: string[];
  opcache_cleared?: boolean;
  config_preserved?: boolean;
  [key: string]: unknown;
}

const LEGACY_PATH_ERROR_RE = /Path is not permitted for agent self-upgrade:\s*(.+)$/i;

export function parseLegacyPathNotPermittedError(
  error?: string
): { matched: boolean; rejectedPath?: string } {
  if (!error) return { matched: false };
  const match = error.match(LEGACY_PATH_ERROR_RE);
  if (!match) return { matched: false };
  return { matched: true, rejectedPath: match[1].trim() };
}

function asUpgradeData(raw: unknown): AgentUpgradePayloadData {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as AgentUpgradePayloadData;
  }
  return {};
}

function uniqueSorted(values: string[]): string[] {
  return Array.from(new Set(values.filter((v) => typeof v === 'string' && v.length > 0))).sort();
}

async function delay(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Orchestrates remote PHP agent self-upgrade with safe 2-step bootstrap support:
 *
 * - `step: 'bootstrap'` pushes ONLY `src/Deployer.php` (always permitted by older agents)
 *   so the remote server updates its path allowlist and clears OPcache first.
 * - `step: 'full'` pushes all canonical runtime files in one call.
 * - `step: 'auto'` (default) attempts the full upgrade first:
 *   - On `dryRun: true`: if the legacy agent rejects a newly added path (such as
 *     `public/cache/public/.htaccess`), it runs a read-only dry-run of `src/Deployer.php`
 *     alone without modifying the host and returns `bootstrap_required: true`.
 *   - On `dryRun: false`: if the legacy agent rejects a newly added path, it runs
 *     Step 1 (bootstrap `src/Deployer.php` + clear OPcache) and then Step 2 (full runtime
 *     upgrade), returning combined results with both rollback snapshot IDs.
 */
export async function runAgentSelfUpgrade(
  hostId: string,
  options: RunAgentSelfUpgradeOptions = {},
  actor = 'console-admin'
): Promise<PhpAgentResponse> {
  const dryRun = Boolean(options.dryRun);
  const clearOpcache = options.clearOpcache !== false;
  const step: AgentUpgradeStep = options.step ?? 'auto';
  const retryDelayMs = options.retryDelayMs ?? 150;
  const invoke = options.invokeAgent ?? callPhpAgent;

  const bootstrapFiles = options.bootstrapFiles ?? buildAgentBootstrapFiles();
  const fullFiles = options.fullFiles ?? buildAgentUpgradeFiles();

  // Explicit Step 1: Bootstrap only src/Deployer.php
  if (step === 'bootstrap') {
    const res = await invoke(
      hostId,
      'agent.upgrade',
      {
        files: bootstrapFiles,
        dry_run: dryRun,
        clear_opcache: clearOpcache,
      },
      actor
    );
    if (!res.ok) {
      return res;
    }
    const data = asUpgradeData(res.data);
    return {
      ...res,
      data: {
        ...data,
        step: 'bootstrap',
        bootstrap_only: true,
        pending_full_file_count: fullFiles.length,
      },
    };
  }

  // Attempt full runtime upgrade (or dry run)
  const fullRes = await invoke(
    hostId,
    'agent.upgrade',
    {
      files: fullFiles,
      dry_run: dryRun,
      clear_opcache: clearOpcache,
    },
    actor
  );

  if (fullRes.ok) {
    const data = asUpgradeData(fullRes.data);
    return {
      ...fullRes,
      data: {
        ...data,
        step: 'full',
      },
    };
  }

  const legacyCheck = parseLegacyPathNotPermittedError(fullRes.error);
  if (!legacyCheck.matched) {
    return fullRes;
  }

  // Dry-run mode MUST stay strictly read-only: probe Step 1 (src/Deployer.php) only
  if (dryRun) {
    const bootstrapDry = await invoke(
      hostId,
      'agent.upgrade',
      {
        files: bootstrapFiles,
        dry_run: true,
        clear_opcache: false,
      },
      actor
    );
    if (!bootstrapDry.ok) {
      return fullRes;
    }
    const dryData = asUpgradeData(bootstrapDry.data);
    return {
      ...bootstrapDry,
      data: {
        ...dryData,
        up_to_date: false,
        step: 'bootstrap',
        bootstrap_required: true,
        legacy_rejected_path: legacyCheck.rejectedPath,
        pending_full_file_count: fullFiles.length,
      },
    };
  }

  // If caller explicitly forced step='full', do not auto-bootstrap
  if (step === 'full') {
    return fullRes;
  }

  // Automatic 2-step apply: Step 1 -> upgrade src/Deployer.php, Step 2 -> upgrade full runtime
  const step1Res = await invoke(
    hostId,
    'agent.upgrade',
    {
      files: bootstrapFiles,
      dry_run: false,
      clear_opcache: true,
    },
    actor
  );

  if (!step1Res.ok) {
    return {
      ...step1Res,
      error: `Step 1 (bootstrap src/Deployer.php) failed: ${step1Res.error || 'Unknown error.'}`,
    };
  }

  const step1Data = asUpgradeData(step1Res.data);
  const bootstrapSnapshotId =
    typeof step1Data.snapshot_id === 'string' ? step1Data.snapshot_id : undefined;

  await delay(retryDelayMs);

  const step2Res = await invoke(
    hostId,
    'agent.upgrade',
    {
      files: fullFiles,
      dry_run: false,
      clear_opcache: clearOpcache,
    },
    actor
  );

  if (!step2Res.ok) {
    return {
      ...step2Res,
      latencyMs: fullRes.latencyMs + step1Res.latencyMs + step2Res.latencyMs,
      error:
        `Step 1 upgraded src/Deployer.php${bootstrapSnapshotId ? ` (snapshot ${bootstrapSnapshotId})` : ''}, ` +
        `but Step 2 failed: ${step2Res.error || 'Unknown error.'} ` +
        `Wait a moment for PHP OPcache to refresh and run Step 2 (Full Upgrade) again.`,
      data: {
        step: 'bootstrap',
        bootstrap_completed: true,
        bootstrap_snapshot_id: bootstrapSnapshotId,
        legacy_rejected_path: legacyCheck.rejectedPath,
        pending_full_file_count: fullFiles.length,
      },
    };
  }

  const step2Data = asUpgradeData(step2Res.data);
  const step1Updated = Array.isArray(step1Data.updated_files)
    ? (step1Data.updated_files as string[])
    : [];
  const step2Updated = Array.isArray(step2Data.updated_files)
    ? (step2Data.updated_files as string[])
    : [];
  const step2Created = Array.isArray(step2Data.created_files)
    ? (step2Data.created_files as string[])
    : [];

  const mergedUpdated = uniqueSorted([...step1Updated, ...step2Updated]);
  const mergedCreated = uniqueSorted(step2Created);
  const step2UnchangedCount =
    typeof step2Data.unchanged_count === 'number' ? step2Data.unchanged_count : 0;
  const newlyUpdatedInStep1Only = step1Updated.filter((p) => !step2Updated.includes(p)).length;
  const adjustedUnchangedCount = Math.max(0, step2UnchangedCount - newlyUpdatedInStep1Only);

  return {
    ...step2Res,
    latencyMs: fullRes.latencyMs + step1Res.latencyMs + step2Res.latencyMs,
    data: {
      ...step2Data,
      up_to_date: mergedUpdated.length === 0 && mergedCreated.length === 0,
      step: 'auto',
      two_step_bootstrap: true,
      bootstrap_snapshot_id: bootstrapSnapshotId,
      legacy_rejected_path: legacyCheck.rejectedPath,
      updated_files: mergedUpdated,
      updated_count: mergedUpdated.length,
      created_files: mergedCreated,
      created_count: mergedCreated.length,
      unchanged_count: adjustedUnchangedCount,
    },
  };
}
