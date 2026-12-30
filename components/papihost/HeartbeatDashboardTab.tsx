'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Play,
  RefreshCw,
  ShieldCheck,
  Terminal,
  XCircle,
} from 'lucide-react';
import { callHostProxy } from '@/lib/client/hostProxy';
import { useHostProxy } from '@/hooks/use-host-proxy';
import {
  computeIntervalDrift,
  deriveHeartbeatUrl,
  formatIntervalDuration,
  formatRelativeAge,
  formatUtcTimestamp,
  isLegacyAgentHeartbeatError,
  parseHeartbeatStats,
  type HeartbeatRunRecord,
  type HeartbeatStatsData,
  type HeartbeatTaskResult,
} from '@/lib/heartbeatStats';
import type { HostItem, NavSection } from './types';

interface HeartbeatDashboardTabProps {
  token: string;
  activeHost: HostItem | null;
  onNavigate: (section: NavSection) => void;
}

const CADENCE_OPTIONS = [
  { label: 'Hourly (60m)', seconds: 3600 },
  { label: 'Every 15m', seconds: 900 },
  { label: 'Every 5m', seconds: 300 },
] as const;

const LIMIT_OPTIONS = [20, 50, 100, 200] as const;

function summarizeTask(name: string, task: HeartbeatTaskResult): string {
  if (!task.ok) {
    return `${name}: error${task.error ? ` (${task.error})` : ''}`;
  }
  if (task.skipped) {
    return `${name}: skipped${task.reason ? ` (${task.reason})` : ''}`;
  }
  if (name === 'schedules') {
    return `schedules: ${task.processed ?? 0} due`;
  }
  if (name === 'plugin_cron') {
    return `plugins: ${task.dispatched ?? 0} hooks`;
  }
  if (name === 'cache_gc') {
    const freed = (task.expired_deleted ?? 0) + (task.lru_deleted ?? 0);
    return `cache_gc: ${freed} pruned`;
  }
  if (name === 'notfound_compact') {
    return `404 spool: ${task.events_ingested ?? 0} ingested`;
  }
  return `${name}: ok`;
}

export default function HeartbeatDashboardTab({
  token,
  activeHost,
  onNavigate,
}: HeartbeatDashboardTabProps) {
  const activeHostId = activeHost?.id ?? '';
  const [limit, setLimit] = useState<number>(50);
  const [expectedCadenceSec, setExpectedCadenceSec] = useState<number>(3600);
  const [loadedState, setLoadedState] = useState<{
    hostId: string;
    stats: HeartbeatStatsData | null;
    error: string | null;
  }>({ hostId: '', stats: null, error: null });
  const [loading, setLoading] = useState<boolean>(false);
  const [copiedKey, setCopiedKey] = useState<'url' | 'curl' | null>(null);
  const [selectedRunIdx, setSelectedRunIdx] = useState<number | null>(null);
  const [runningManual, setRunningManual] = useState<string | null>(null);
  const [manualFeedback, setManualFeedback] = useState<{ ok: boolean; message: string } | null>(
    null
  );

  const stats = loadedState.hostId === activeHostId ? loadedState.stats : null;
  const error = loadedState.hostId === activeHostId ? loadedState.error : null;

  const proxyCall = useHostProxy(activeHost?.id, token, {
    missingHostMessage: 'No active host selected.',
  });

  const heartbeatUrl = useMemo(
    () => deriveHeartbeatUrl(activeHost?.endpointUrl || 'https://applh.com'),
    [activeHost?.endpointUrl]
  );

  const curlSnippet = useMemo(
    () => `curl -sS -i "${heartbeatUrl}"`,
    [heartbeatUrl]
  );

  const loadStats = useCallback(async () => {
    if (!activeHostId) return;
    setLoading(true);
    try {
      const res = await proxyCall('heartbeat.stats', { limit });
      if (!res.ok) {
        setLoadedState({
          hostId: activeHostId,
          stats: null,
          error: res.error || 'Could not load heartbeat statistics.',
        });
        return;
      }
      const parsed = parseHeartbeatStats(res.data);
      if (!parsed) {
        setLoadedState({
          hostId: activeHostId,
          stats: null,
          error: 'PHP agent returned an unexpected heartbeat statistics payload.',
        });
        return;
      }
      setLoadedState({ hostId: activeHostId, stats: parsed, error: null });
    } catch {
      setLoadedState({
        hostId: activeHostId,
        stats: null,
        error: 'Network error while contacting PHP agent.',
      });
    } finally {
      setLoading(false);
    }
  }, [activeHostId, limit, proxyCall]);

  useEffect(() => {
    if (!activeHostId) return;

    let cancelled = false;
    const controller = new AbortController();

    callHostProxy({
      hostId: activeHostId,
      token,
      action: 'heartbeat.stats',
      payload: { limit },
      signal: controller.signal,
    })
      .then((res) => {
        if (cancelled) return;
        if (!res.ok) {
          setLoadedState({
            hostId: activeHostId,
            stats: null,
            error: res.error || 'Could not load heartbeat statistics.',
          });
          return;
        }
        const parsed = parseHeartbeatStats(res.data);
        if (!parsed) {
          setLoadedState({
            hostId: activeHostId,
            stats: null,
            error: 'PHP agent returned an unexpected heartbeat statistics payload.',
          });
          return;
        }
        setLoadedState({ hostId: activeHostId, stats: parsed, error: null });
      })
      .catch((err) => {
        if (!cancelled && err?.name !== 'AbortError') {
          setLoadedState({
            hostId: activeHostId,
            stats: null,
            error: 'Network error while contacting PHP agent.',
          });
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [activeHostId, limit, token]);

  async function handleCopy(kind: 'url' | 'curl', text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(kind);
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setCopiedKey(null);
    }
  }

  async function handleManualTrigger(
    id: string,
    label: string,
    action: string,
    payload: Record<string, unknown>
  ) {
    if (!activeHost) return;
    setRunningManual(id);
    setManualFeedback(null);
    try {
      const res = await proxyCall(action, payload);
      if (!res.ok) {
        setManualFeedback({
          ok: false,
          message: `${label} failed: ${res.error || 'Unknown error'}`,
        });
        return;
      }
      const processed =
        typeof res.data?.processed === 'number'
          ? ` (${res.data.processed} due processed)`
          : typeof res.data?.duration_ms === 'number'
            ? ` (${res.data.duration_ms} ms)`
            : '';
      setManualFeedback({
        ok: true,
        message: `${label} completed${processed}.`,
      });
      await loadStats();
    } catch {
      setManualFeedback({ ok: false, message: `Network error running ${label}.` });
    } finally {
      setRunningManual(null);
    }
  }

  // Chronological slice (oldest -> newest) for the periodicity chart (up to 24 bars)
  const chartRuns: HeartbeatRunRecord[] = useMemo(() => {
    if (!stats || stats.recent_runs.length === 0) return [];
    return [...stats.recent_runs.slice(0, 24)].reverse();
  }, [stats]);

  const chartMaxSec = useMemo(() => {
    const observedMax = chartRuns.reduce((max, r) => {
      if (r.interval_sec !== null && r.interval_sec > max) return r.interval_sec;
      return max;
    }, 0);
    return Math.max(expectedCadenceSec * 1.35, observedMax * 1.1, 60);
  }, [chartRuns, expectedCadenceSec]);

  const targetLinePct = Math.min(95, Math.max(8, (expectedCadenceSec / chartMaxSec) * 100));
  const inspectedRun =
    selectedRunIdx !== null && chartRuns[selectedRunIdx] ? chartRuns[selectedRunIdx] : null;

  if (!activeHost) {
    return (
      <section className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-4">
        <div className="mx-auto w-10 h-10 rounded-lg bg-slate-100 flex items-center justify-center text-slate-600">
          <Activity className="w-5 h-5" />
        </div>
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-slate-900">No Active PHP Host Selected</h2>
          <p className="text-sm text-slate-600 max-w-md mx-auto">
            Connect or select a PHP host (for example <code className="font-mono text-xs">applh.com</code>)
            to inspect live <code className="font-mono text-xs">/_heartbeat</code> timestamps,
            periodicity drift, and cron success rate.
          </p>
        </div>
        <div>
          <button
            type="button"
            onClick={() => onNavigate('hosts')}
            className="h-9 px-4 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-lg transition-colors"
          >
            Go to PHP Hosts
          </button>
        </div>
      </section>
    );
  }

  const legacyError = isLegacyAgentHeartbeatError(error);
  const successRateTone =
    stats?.success_rate_pct === null || stats?.success_rate_pct === undefined
      ? 'text-slate-900'
      : stats.success_rate_pct >= 98
        ? 'text-emerald-700'
        : stats.success_rate_pct >= 90
          ? 'text-amber-700'
          : 'text-red-700';

  return (
    <div className="space-y-5">
      {/* Endpoint & Controls Bar */}
      <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
              <Activity className="w-3.5 h-3.5 text-blue-600 shrink-0" />
              <span>Public Wake-Up Endpoint (Tokenless · Cooldown &amp; Lock Guarded)</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <code className="px-2.5 py-1 bg-slate-100 border border-slate-200 rounded-md font-mono text-xs text-slate-900 break-all">
                GET {heartbeatUrl}
              </code>
              <button
                type="button"
                onClick={() => void handleCopy('url', heartbeatUrl)}
                className="h-7 px-2.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-md inline-flex items-center gap-1.5 transition-colors"
              >
                {copiedKey === 'url' ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy URL</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => void handleCopy('curl', curlSnippet)}
                className="h-7 px-2.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-md inline-flex items-center gap-1.5 transition-colors"
              >
                {copiedKey === 'curl' ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Copied curl</span>
                  </>
                ) : (
                  <>
                    <Terminal className="w-3.5 h-3.5" />
                    <span>Copy curl</span>
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
              <span>Target</span>
              <select
                aria-label="Target cadence for drift comparison"
                value={expectedCadenceSec}
                onChange={(e) => setExpectedCadenceSec(Number(e.target.value))}
                className="h-8 px-2 bg-white border border-slate-300 rounded-md text-xs text-slate-800 focus:outline-none focus:border-blue-600"
              >
                {CADENCE_OPTIONS.map((opt) => (
                  <option key={opt.seconds} value={opt.seconds}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
              <span>History</span>
              <select
                aria-label="Number of recent heartbeat runs to load"
                value={limit}
                onChange={(e) => setLimit(Number(e.target.value))}
                className="h-8 px-2 bg-white border border-slate-300 rounded-md text-xs text-slate-800 focus:outline-none focus:border-blue-600"
              >
                {LIMIT_OPTIONS.map((n) => (
                  <option key={n} value={n}>
                    Last {n} runs
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              onClick={() => void loadStats()}
              disabled={loading}
              className="h-8 px-3 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{loading ? 'Refreshing...' : 'Refresh Stats'}</span>
            </button>
          </div>
        </div>
      </section>

      {/* Error / Upgrade Notice */}
      {error && (
        <div
          role="alert"
          className={`rounded-xl border px-4 py-3.5 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
            legacyError
              ? 'bg-amber-50 border-amber-200 text-amber-900'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="font-semibold">
                {legacyError
                  ? 'Deploy updated php-src agent to enable Heartbeat Stats'
                  : 'Unable to load heartbeat statistics'}
              </p>
              <p className="opacity-90">{error}</p>
            </div>
          </div>
          {legacyError && (
            <button
              type="button"
              onClick={() => onNavigate('php-src')}
              className="h-8 px-3 bg-amber-900 hover:bg-amber-950 text-white text-xs font-medium rounded-md shrink-0 transition-colors"
            >
              Open PHP Agent (php-src)
            </button>
          )}
        </div>
      )}

      {/* 4-Card KPI Summary Strip */}
      {stats && (
        <>
          <section
            aria-label="Heartbeat key metrics"
            className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4"
          >
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Success Rate</span>
                <CheckCircle2 className="w-4 h-4 text-slate-400" />
              </div>
              <div className={`text-2xl font-bold font-mono tabular-nums ${successRateTone}`}>
                {stats.success_rate_pct !== null ? `${stats.success_rate_pct.toFixed(1)}%` : '—'}
              </div>
              <p className="text-xs text-slate-500 font-mono tabular-nums">
                {stats.success_count} ok · {stats.error_count} err · {stats.total_runs} total
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Observed Periodicity</span>
                <Clock className="w-4 h-4 text-slate-400" />
              </div>
              <div className="text-2xl font-bold font-mono tabular-nums text-slate-900">
                {formatIntervalDuration(
                  stats.periodicity.median_interval_sec ?? stats.periodicity.avg_interval_sec
                )}
              </div>
              <p className="text-xs text-slate-500 font-mono tabular-nums">
                {stats.periodicity.sample_intervals > 0
                  ? `avg ${formatIntervalDuration(stats.periodicity.avg_interval_sec)} · ${formatIntervalDuration(stats.periodicity.min_interval_sec)}–${formatIntervalDuration(stats.periodicity.max_interval_sec)}`
                  : 'Needs ≥ 2 runs to measure interval'}
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Last Executed Run</span>
                <Activity className="w-4 h-4 text-slate-400" />
              </div>
              <div className="text-2xl font-bold font-mono tabular-nums text-slate-900">
                {formatRelativeAge(stats.seconds_since_last_run)}
              </div>
              <p className="text-xs text-slate-500 font-mono tabular-nums truncate" title={stats.last_run_at || ''}>
                {stats.last_run_at
                  ? `${formatUtcTimestamp(stats.last_run_at)} · ${stats.last_duration_ms ?? 0} ms`
                  : 'Waiting for first /_heartbeat ping'}
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Wake-Up Guard</span>
                <ShieldCheck className="w-4 h-4 text-slate-400" />
              </div>
              <div className="text-2xl font-bold text-slate-900 flex items-baseline gap-2">
                <span>{stats.enabled ? 'Active' : 'Disabled'}</span>
                {stats.read_only && (
                  <span className="text-xs font-mono font-medium text-amber-700">read-only</span>
                )}
              </div>
              <p className="text-xs text-slate-500 font-mono tabular-nums">
                cooldown {stats.cooldown_sec}s (
                {stats.cooldown_remaining_sec > 0
                  ? `${stats.cooldown_remaining_sec}s left`
                  : 'ready'}
                ) · max {stats.schedules_limit}/tick
              </p>
            </div>
          </section>

          {/* Periodicity & Drift Timeline Chart */}
          {chartRuns.length > 0 && (
            <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    Interval Periodicity Timeline (Last {chartRuns.length} Runs)
                  </h2>
                  <p className="text-xs text-slate-500">
                    Bar height shows actual gap since the previous execution vs. the dashed{' '}
                    <span className="font-mono text-slate-700">
                      {formatIntervalDuration(expectedCadenceSec)}
                    </span>{' '}
                    target cadence. Select a bar to inspect details.
                  </p>
                </div>
                <div className="flex items-center gap-3 text-[11px] text-slate-600">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500 inline-block" />
                    On time
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-amber-500 inline-block" />
                    Jitter
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-red-500 inline-block" />
                    Late / Error
                  </span>
                </div>
              </div>

              <div className="relative h-40 pt-3 pb-1 px-2 bg-slate-50 border border-slate-200/80 rounded-lg flex items-end gap-1.5 overflow-hidden">
                {/* Dashed Target Cadence Reference Line */}
                <div
                  className="pointer-events-none absolute left-0 right-0 border-t border-dashed border-blue-500/70 z-10"
                  style={{ bottom: `${targetLinePct}%` }}
                >
                  <span className="absolute right-2 -top-4 text-[10px] font-mono text-blue-700 bg-slate-50/90 px-1 rounded">
                    target {formatIntervalDuration(expectedCadenceSec)}
                  </span>
                </div>

                {chartRuns.map((run, idx) => {
                  const drift = computeIntervalDrift(run.interval_sec, expectedCadenceSec);
                  const heightPct =
                    run.interval_sec !== null
                      ? Math.min(96, Math.max(8, (run.interval_sec / chartMaxSec) * 100))
                      : 12;
                  const barColor = !run.ok
                    ? 'bg-red-500 hover:bg-red-600'
                    : drift?.severity === 'late'
                      ? 'bg-red-400 hover:bg-red-500'
                      : drift?.severity === 'warn'
                        ? 'bg-amber-400 hover:bg-amber-500'
                        : run.interval_sec === null
                          ? 'bg-slate-400 hover:bg-slate-500'
                          : 'bg-emerald-500 hover:bg-emerald-600';
                  const isSelected = selectedRunIdx === idx;
                  const label = `${formatUtcTimestamp(run.ts)} · interval ${formatIntervalDuration(run.interval_sec)} · ${run.ok ? 'OK' : 'Error'}`;

                  return (
                    <button
                      key={`${run.ts}-${idx}`}
                      type="button"
                      aria-label={label}
                      title={label}
                      onClick={() => setSelectedRunIdx(isSelected ? null : idx)}
                      className={`relative flex-1 min-w-[8px] max-w-[36px] rounded-t transition-all focus:outline-none focus:ring-2 focus:ring-blue-600 ${barColor} ${
                        isSelected ? 'ring-2 ring-slate-900' : ''
                      }`}
                      style={{ height: `${heightPct}%` }}
                    />
                  );
                })}
              </div>

              {inspectedRun && (
                <div className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-md text-xs font-mono text-slate-700 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    {formatUtcTimestamp(inspectedRun.ts)} · interval{' '}
                    <strong>{formatIntervalDuration(inspectedRun.interval_sec)}</strong> (
                    {computeIntervalDrift(inspectedRun.interval_sec, expectedCadenceSec)?.label ||
                      'first run'}
                    ) · {inspectedRun.duration_ms} ms
                  </span>
                  <span className={inspectedRun.ok ? 'text-emerald-700 font-semibold' : 'text-red-700 font-semibold'}>
                    {inspectedRun.ok ? 'OK' : 'ERROR'}
                  </span>
                </div>
              )}
            </section>
          )}

          {/* Quick Manual Authenticated Cron Triggers */}
          <section className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-700">
                Manual Authenticated Triggers
              </h2>
              <p className="text-xs text-slate-500">
                Run individual cron tasks immediately over the signed admin channel (bypasses public cooldown).
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={runningManual !== null}
                onClick={() =>
                  void handleManualTrigger('schedules', 'Tick Due Schedules', 'schedules.tick', {
                    limit: stats.schedules_limit || 10,
                  })
                }
                className="h-8 px-3 bg-slate-100 hover:bg-slate-200 disabled:opacity-60 text-slate-800 text-xs font-medium rounded-md inline-flex items-center gap-1.5 transition-colors"
              >
                <Play className="w-3 h-3" />
                <span>{runningManual === 'schedules' ? 'Running...' : 'Tick Schedules'}</span>
              </button>
              <button
                type="button"
                disabled={runningManual !== null}
                onClick={() =>
                  void handleManualTrigger('plugin_cron', 'Plugin Cron', 'cron.run', {
                    job_id: 'plugin_cron',
                  })
                }
                className="h-8 px-3 bg-slate-100 hover:bg-slate-200 disabled:opacity-60 text-slate-800 text-xs font-medium rounded-md inline-flex items-center gap-1.5 transition-colors"
              >
                <Play className="w-3 h-3" />
                <span>{runningManual === 'plugin_cron' ? 'Running...' : 'Run plugin_cron'}</span>
              </button>
              <button
                type="button"
                disabled={runningManual !== null}
                onClick={() =>
                  void handleManualTrigger('cache_gc', 'Cache GC', 'cron.run', {
                    job_id: 'cache_gc',
                  })
                }
                className="h-8 px-3 bg-slate-100 hover:bg-slate-200 disabled:opacity-60 text-slate-800 text-xs font-medium rounded-md inline-flex items-center gap-1.5 transition-colors"
              >
                <Play className="w-3 h-3" />
                <span>{runningManual === 'cache_gc' ? 'Running...' : 'Run cache_gc'}</span>
              </button>
            </div>
          </section>

          {manualFeedback && (
            <div
              role="status"
              aria-live="polite"
              className={`rounded-lg border px-4 py-2.5 text-xs ${
                manualFeedback.ok
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-red-50 border-red-200 text-red-800'
              }`}
            >
              {manualFeedback.message}
            </div>
          )}

          {/* Recent Runs Table */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">Recent Heartbeat Runs</h2>
                <p className="text-xs text-slate-500">
                  Showing {stats.recent_runs.length} of {stats.retained_runs} retained runs
                  {stats.server_time_utc ? ` · Server clock ${formatUtcTimestamp(stats.server_time_utc)}` : ''}
                </p>
              </div>
            </div>

            {stats.recent_runs.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <p className="text-sm font-medium text-slate-800">No heartbeat runs recorded yet</p>
                <p className="text-xs text-slate-500 max-w-lg mx-auto">
                  Trigger the GitHub Actions workflow <code className="font-mono">applh.com Hourly Heartbeat</code>{' '}
                  or ping <code className="font-mono">{heartbeatUrl}</code> directly, then click{' '}
                  <span className="font-medium text-slate-700">Refresh Stats</span>.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium">
                      <th className="py-2.5 px-4 whitespace-nowrap">Timestamp (UTC)</th>
                      <th className="py-2.5 px-4 whitespace-nowrap">Interval &amp; Drift</th>
                      <th className="py-2.5 px-4 whitespace-nowrap">Status</th>
                      <th className="py-2.5 px-4 whitespace-nowrap text-right">Duration</th>
                      <th className="py-2.5 px-4 whitespace-nowrap">Source</th>
                      <th className="py-2.5 px-4">Subtasks</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {stats.recent_runs.map((run, idx) => {
                      const drift = computeIntervalDrift(run.interval_sec, expectedCadenceSec);
                      const driftClass =
                        drift?.severity === 'late'
                          ? 'text-red-700'
                          : drift?.severity === 'warn'
                            ? 'text-amber-700'
                            : 'text-emerald-700';
                      const taskEntries = Object.entries(run.tasks);

                      return (
                        <tr key={`${run.ts}-${idx}`} className="hover:bg-slate-50/70">
                          <td className="py-2.5 px-4 font-mono tabular-nums text-slate-900 whitespace-nowrap">
                            {formatUtcTimestamp(run.ts)}
                          </td>
                          <td className="py-2.5 px-4 font-mono tabular-nums whitespace-nowrap">
                            <span className="text-slate-900">
                              {formatIntervalDuration(run.interval_sec)}
                            </span>
                            {drift && (
                              <span className={`ml-2 text-[11px] ${driftClass}`}>
                                ({drift.label})
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-4 whitespace-nowrap">
                            {run.ok ? (
                              <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                OK
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 font-medium text-red-700">
                                <XCircle className="w-3.5 h-3.5" />
                                Error
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-4 font-mono tabular-nums text-slate-700 text-right whitespace-nowrap">
                            {run.duration_ms} ms
                          </td>
                          <td className="py-2.5 px-4 font-mono text-slate-600 whitespace-nowrap">
                            {run.source}
                          </td>
                          <td className="py-2.5 px-4 font-mono text-[11px] text-slate-600">
                            {taskEntries.length === 0 ? (
                              <span className="text-slate-400">—</span>
                            ) : (
                              <div className="flex flex-wrap gap-x-3 gap-y-1">
                                {taskEntries.map(([taskName, taskRes]) => (
                                  <span
                                    key={taskName}
                                    className={taskRes.ok ? 'text-slate-700' : 'text-red-700 font-medium'}
                                  >
                                    {summarizeTask(taskName, taskRes)}
                                  </span>
                                ))}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
