export interface HeartbeatTaskResult {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  processed?: number;
  dispatched?: number;
  expired_deleted?: number;
  lru_deleted?: number;
  events_ingested?: number;
  duration_ms?: number;
  error?: string;
}

export interface HeartbeatRunRecord {
  ts: string;
  unix_ts: number;
  interval_sec: number | null;
  ok: boolean;
  duration_ms: number;
  source: string;
  tasks: Record<string, HeartbeatTaskResult>;
}

export interface HeartbeatPeriodicity {
  sample_intervals: number;
  avg_interval_sec: number | null;
  min_interval_sec: number | null;
  max_interval_sec: number | null;
  median_interval_sec: number | null;
}

export interface HeartbeatStatsData {
  server_time_utc: string | null;
  enabled: boolean;
  read_only: boolean;
  cooldown_sec: number;
  cooldown_remaining_sec: number;
  schedules_limit: number;
  total_runs: number;
  success_count: number;
  error_count: number;
  success_rate_pct: number | null;
  last_run_at: string | null;
  last_ok: boolean | null;
  last_duration_ms: number | null;
  seconds_since_last_run: number | null;
  periodicity: HeartbeatPeriodicity;
  retained_runs: number;
  recent_runs: HeartbeatRunRecord[];
}

export interface IntervalDriftInfo {
  deltaSec: number;
  label: string;
  severity: 'ok' | 'warn' | 'late';
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function toNonNegInt(value: unknown, fallback = 0): number {
  const num = toFiniteNumber(value);
  if (num === null) return fallback;
  return Math.max(0, Math.round(num));
}

function parseTaskMap(raw: unknown): Record<string, HeartbeatTaskResult> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, HeartbeatTaskResult> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
    const obj = val as Record<string, unknown>;
    out[key] = {
      ok: obj.ok !== false,
      skipped: obj.skipped === true,
      reason: typeof obj.reason === 'string' ? obj.reason : undefined,
      processed: toFiniteNumber(obj.processed) ?? undefined,
      dispatched: toFiniteNumber(obj.dispatched) ?? undefined,
      expired_deleted: toFiniteNumber(obj.expired_deleted) ?? undefined,
      lru_deleted: toFiniteNumber(obj.lru_deleted) ?? undefined,
      events_ingested: toFiniteNumber(obj.events_ingested) ?? undefined,
      duration_ms: toFiniteNumber(obj.duration_ms) ?? undefined,
      error: typeof obj.error === 'string' ? obj.error : undefined,
    };
  }
  return out;
}

/**
 * Safely parses untrusted JSON returned by PHP `heartbeat.stats` / `papihost_heartbeat_stats`.
 */
export function parseHeartbeatStats(raw: unknown): HeartbeatStatsData | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  const rawPeriodicity =
    obj.periodicity && typeof obj.periodicity === 'object' && !Array.isArray(obj.periodicity)
      ? (obj.periodicity as Record<string, unknown>)
      : {};

  const rawRuns = Array.isArray(obj.recent_runs) ? obj.recent_runs : [];
  const recentRuns: HeartbeatRunRecord[] = [];
  for (const item of rawRuns) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const ts = typeof rec.ts === 'string' ? rec.ts : '';
    if (!ts) continue;
    const intervalVal = toFiniteNumber(rec.interval_sec);
    recentRuns.push({
      ts,
      unix_ts: toNonNegInt(rec.unix_ts, 0),
      interval_sec: intervalVal !== null && intervalVal >= 0 ? Math.round(intervalVal) : null,
      ok: rec.ok !== false,
      duration_ms: toNonNegInt(rec.duration_ms, 0),
      source: typeof rec.source === 'string' && rec.source.trim() ? rec.source.trim() : 'public_heartbeat',
      tasks: parseTaskMap(rec.tasks),
    });
  }

  return {
    server_time_utc: typeof obj.server_time_utc === 'string' ? obj.server_time_utc : null,
    enabled: obj.enabled !== false,
    read_only: obj.read_only === true,
    cooldown_sec: toNonNegInt(obj.cooldown_sec, 60),
    cooldown_remaining_sec: toNonNegInt(obj.cooldown_remaining_sec, 0),
    schedules_limit: toNonNegInt(obj.schedules_limit, 10),
    total_runs: toNonNegInt(obj.total_runs, 0),
    success_count: toNonNegInt(obj.success_count, 0),
    error_count: toNonNegInt(obj.error_count, 0),
    success_rate_pct: toFiniteNumber(obj.success_rate_pct),
    last_run_at: typeof obj.last_run_at === 'string' ? obj.last_run_at : null,
    last_ok: typeof obj.last_ok === 'boolean' ? obj.last_ok : null,
    last_duration_ms: toFiniteNumber(obj.last_duration_ms),
    seconds_since_last_run: toFiniteNumber(obj.seconds_since_last_run),
    periodicity: {
      sample_intervals: toNonNegInt(rawPeriodicity.sample_intervals, 0),
      avg_interval_sec: toFiniteNumber(rawPeriodicity.avg_interval_sec),
      min_interval_sec: toFiniteNumber(rawPeriodicity.min_interval_sec),
      max_interval_sec: toFiniteNumber(rawPeriodicity.max_interval_sec),
      median_interval_sec: toFiniteNumber(rawPeriodicity.median_interval_sec),
    },
    retained_runs: toNonNegInt(obj.retained_runs, recentRuns.length),
    recent_runs: recentRuns,
  };
}

/**
 * Derives the public `/_heartbeat` URL from any registered host URL.
 */
export function deriveHeartbeatUrl(hostUrl: string): string {
  const trimmed = hostUrl.trim();
  if (!trimmed) return 'https://applh.com/_heartbeat';
  try {
    const parsed = new URL(trimmed);
    let path = parsed.pathname.replace(/\/+$/, '');
    path = path.replace(/\/(?:index\.php|mcp|api(?:\/.*)?)$/i, '');
    return `${parsed.origin}${path}/_heartbeat`;
  } catch {
    return `${trimmed.replace(/\/+$/, '')}/_heartbeat`;
  }
}

/**
 * Formats an interval in seconds into a concise human-readable duration (e.g. `1h 02m`, `59m 40s`, `45s`).
 */
export function formatIntervalDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return '—';
  }
  const total = Math.round(seconds);
  if (total < 60) {
    return `${total}s`;
  }
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return mins > 0 ? `${hours}h ${String(mins).padStart(2, '0')}m` : `${hours}h 00m`;
  }
  return secs > 0 ? `${mins}m ${String(secs).padStart(2, '0')}s` : `${mins}m`;
}

/**
 * Formats elapsed seconds since an event as a relative age string.
 */
export function formatRelativeAge(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return 'Never';
  }
  const total = Math.round(seconds);
  if (total < 5) return 'Just now';
  if (total < 60) return `${total}s ago`;
  if (total < 3600) {
    const mins = Math.floor(total / 60);
    return `${mins}m ago`;
  }
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  if (hours < 48) {
    return mins > 0 ? `${hours}h ${mins}m ago` : `${hours}h ago`;
  }
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

/**
 * Computes drift between an observed interval and an expected cadence (default 3600s hourly).
 * - `ok`: within ±10% (or ±120s minimum)
 * - `warn`: within ±25% (or ±600s)
 * - `late`: outside ±25% (e.g. skipped GitHub Actions cron tick or severe delay)
 */
export function computeIntervalDrift(
  intervalSec: number | null,
  expectedSec = 3600
): IntervalDriftInfo | null {
  if (intervalSec === null || !Number.isFinite(intervalSec) || expectedSec <= 0) {
    return null;
  }
  const deltaSec = Math.round(intervalSec - expectedSec);
  const absDelta = Math.abs(deltaSec);
  const sign = deltaSec > 0 ? '+' : deltaSec < 0 ? '-' : '±';
  const label = absDelta === 0 ? 'on time' : `${sign}${formatIntervalDuration(absDelta)}`;

  const okThreshold = Math.max(120, Math.round(expectedSec * 0.1));
  const warnThreshold = Math.max(600, Math.round(expectedSec * 0.25));

  const severity: 'ok' | 'warn' | 'late' =
    absDelta <= okThreshold ? 'ok' : absDelta <= warnThreshold ? 'warn' : 'late';

  return { deltaSec, label, severity };
}

/**
 * Formats an ISO-8601 UTC timestamp cleanly as `YYYY-MM-DD HH:MM:SS UTC`.
 */
export function formatUtcTimestamp(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}:${ss} UTC`;
}

/**
 * Detects errors returned by older deployed PHP agents that do not yet expose `heartbeat.stats`.
 */
export function isLegacyAgentHeartbeatError(error: string | null | undefined): boolean {
  if (!error) return false;
  return /unknown action|unknown tool|not found|unsupported action|papihost_heartbeat_stats|heartbeat\.stats/i.test(
    error
  );
}
