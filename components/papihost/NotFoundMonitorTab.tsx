'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Database,
  ExternalLink,
  Filter,
  Globe,
  Play,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import { callHostProxy } from '@/lib/client/hostProxy';
import { useHostProxy } from '@/hooks/use-host-proxy';
import {
  formatBytes,
  formatNotFoundTimestamp,
  getSuggestedNotFoundAction,
  isLegacyAgentNotFoundError,
  parseNotFoundStats,
  type NotFoundCategory,
  type NotFoundStatsData,
} from '@/lib/notFoundStats';
import type { HostItem, NavSection } from './types';

interface NotFoundMonitorTabProps {
  token: string;
  activeHost: HostItem | null;
  onNavigate: (section: NavSection) => void;
}

type CategoryFilter = '' | NotFoundCategory;

const CATEGORY_OPTIONS: Array<{ id: CategoryFilter; label: string }> = [
  { id: '', label: 'All' },
  { id: 'seo', label: 'SEO Broken Links' },
  { id: 'probe', label: 'Attack Probes' },
  { id: 'noise', label: 'Noise' },
  { id: 'unknown', label: 'Unknown' },
];

function categoryLabel(cat: NotFoundCategory): { text: string; className: string } {
  switch (cat) {
    case 'seo':
      return {
        text: 'SEO',
        className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
      };
    case 'probe':
      return {
        text: 'PROBE',
        className: 'bg-rose-50 text-rose-800 border-rose-200',
      };
    case 'noise':
      return {
        text: 'NOISE',
        className: 'bg-slate-100 text-slate-700 border-slate-200',
      };
    default:
      return {
        text: 'UNKNOWN',
        className: 'bg-amber-50 text-amber-800 border-amber-200',
      };
  }
}

export default function NotFoundMonitorTab({
  token,
  activeHost,
  onNavigate,
}: NotFoundMonitorTabProps) {
  const activeHostId = activeHost?.id ?? '';
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('');
  const [hostFilter, setHostFilter] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [loadedState, setLoadedState] = useState<{
    hostId: string;
    stats: NotFoundStatsData | null;
    error: string | null;
  }>({ hostId: '', stats: null, error: null });
  const [loading, setLoading] = useState<boolean>(false);
  const [compacting, setCompacting] = useState<boolean>(false);
  const [compactFeedback, setCompactFeedback] = useState<{ ok: boolean; message: string } | null>(
    null
  );

  const stats = loadedState.hostId === activeHostId ? loadedState.stats : null;
  const error = loadedState.hostId === activeHostId ? loadedState.error : null;

  const proxyCall = useHostProxy(activeHost?.id, token, {
    missingHostMessage: 'No active host selected.',
  });

  const loadStats = useCallback(async () => {
    if (!activeHostId) return;
    setLoading(true);
    try {
      const res = await proxyCall('notfound.stats', {
        category: categoryFilter,
        host: hostFilter,
        limit: 200,
      });
      if (!res.ok) {
        setLoadedState({
          hostId: activeHostId,
          stats: null,
          error: res.error || 'Could not load 404 monitor statistics.',
        });
        return;
      }
      const parsed = parseNotFoundStats(res.data);
      if (!parsed) {
        setLoadedState({
          hostId: activeHostId,
          stats: null,
          error: 'PHP agent returned an unexpected 404 monitor payload.',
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
  }, [activeHostId, categoryFilter, hostFilter, proxyCall]);

  useEffect(() => {
    if (!activeHostId) return;

    let cancelled = false;
    const controller = new AbortController();

    callHostProxy({
      hostId: activeHostId,
      token,
      action: 'notfound.stats',
      payload: {
        category: categoryFilter,
        host: hostFilter,
        limit: 200,
      },
      signal: controller.signal,
    })
      .then((res) => {
        if (cancelled) return;
        if (!res.ok) {
          setLoadedState({
            hostId: activeHostId,
            stats: null,
            error: res.error || 'Could not load 404 monitor statistics.',
          });
          return;
        }
        const parsed = parseNotFoundStats(res.data);
        if (!parsed) {
          setLoadedState({
            hostId: activeHostId,
            stats: null,
            error: 'PHP agent returned an unexpected 404 monitor payload.',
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
  }, [activeHostId, categoryFilter, hostFilter, token]);

  async function handleCompactNow() {
    if (!activeHost) return;
    setCompacting(true);
    setCompactFeedback(null);
    try {
      const res = await proxyCall('notfound.compact', {});
      if (!res.ok) {
        setCompactFeedback({
          ok: false,
          message: `Compaction failed: ${res.error || 'Unknown error'}`,
        });
        return;
      }
      const ingested = typeof res.data?.events_ingested === 'number' ? res.data.events_ingested : 0;
      const pruned = typeof res.data?.pruned === 'number' ? res.data.pruned : 0;
      const skipped = res.data?.skipped === true;
      setCompactFeedback({
        ok: true,
        message: skipped
          ? `Compaction skipped (${String(res.data?.reason || 'locked')}).`
          : `Compacted 404 spool: ${ingested} event${ingested === 1 ? '' : 's'} ingested${
              pruned > 0 ? `, ${pruned} expired pruned` : ''
            }.`,
      });
      await loadStats();
    } catch {
      setCompactFeedback({ ok: false, message: 'Network error while compacting 404 spool.' });
    } finally {
      setCompacting(false);
    }
  }

  const visiblePaths = useMemo(() => {
    if (!stats) return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return stats.paths;
    return stats.paths.filter(
      (item) =>
        item.path.toLowerCase().includes(q) ||
        item.host.toLowerCase().includes(q) ||
        (item.sampleReferer && item.sampleReferer.toLowerCase().includes(q)) ||
        (item.sampleUa && item.sampleUa.toLowerCase().includes(q))
    );
  }, [stats, searchQuery]);

  if (!activeHost) {
    return (
      <section className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-4">
        <div className="mx-auto w-10 h-10 rounded-lg bg-slate-100 flex items-center justify-center text-slate-600">
          <ShieldAlert className="w-5 h-5" />
        </div>
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-slate-900">No Active PHP Host Selected</h2>
          <p className="text-sm text-slate-600 max-w-md mx-auto">
            Connect or select a PHP host (for example <code className="font-mono text-xs">applh.com</code>)
            to monitor SEO broken links, attack probes, and 404 spool compaction.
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

  const legacyError = isLegacyAgentNotFoundError(error);
  const spoolUsagePct = stats
    ? Math.min(100, Math.round((stats.spoolBytes / stats.spoolMaxBytes) * 100))
    : 0;

  return (
    <div className="space-y-5">
      {/* Controls & Filter Header */}
      <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
              <ShieldAlert className="w-3.5 h-3.5 text-blue-600 shrink-0" />
              <span>Size-Capped 404 Spool &amp; Heartbeat Compaction · SEO vs. Attack Probes</span>
            </div>
            <p className="text-xs text-slate-600 max-w-2xl">
              Live 404s append in &lt;1 ms to <code className="font-mono">notfound_spool.ndjson</code> (query strings stripped, IPs daily-salted &amp; hashed) and compact automatically on every <code className="font-mono">/_heartbeat</code>.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleCompactNow()}
              disabled={compacting || Boolean(stats?.readOnly)}
              className="h-8 px-3 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-800 text-xs font-medium rounded-md inline-flex items-center gap-1.5 transition-colors"
            >
              <Play className="w-3 h-3" />
              <span>{compacting ? 'Compacting...' : 'Compact Spool Now'}</span>
            </button>
            <button
              type="button"
              onClick={() => void loadStats()}
              disabled={loading}
              className="h-8 px-3 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
            </button>
          </div>
        </div>

        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pt-3 border-t border-slate-100">
          {/* Category Filter */}
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filter 404 category">
            {CATEGORY_OPTIONS.map((opt) => {
              const active = categoryFilter === opt.id;
              const count = stats
                ? opt.id === ''
                  ? stats.totals.uniquePaths
                  : opt.id === 'seo'
                    ? stats.totals.seoPaths
                    : opt.id === 'probe'
                      ? stats.totals.probePaths
                      : opt.id === 'noise'
                        ? stats.totals.noisePaths
                        : stats.totals.unknownPaths
                : null;
              return (
                <button
                  key={opt.id || 'all'}
                  type="button"
                  onClick={() => setCategoryFilter(opt.id)}
                  className={`h-8 px-2.5 text-xs font-medium rounded-md border transition-colors ${
                    active
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {opt.label}
                  {count !== null ? ` (${count})` : ''}
                </button>
              );
            })}
          </div>

          {/* Host & Search Filters */}
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
              <Filter className="w-3.5 h-3.5 text-slate-400" />
              <select
                aria-label="Filter by hostname"
                value={hostFilter}
                onChange={(e) => setHostFilter(e.target.value)}
                className="h-8 px-2 bg-white border border-slate-300 rounded-md text-xs text-slate-800 focus:outline-none focus:border-blue-600"
              >
                <option value="">All hosts</option>
                {(stats?.trackedHosts ?? []).map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </label>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                aria-label="Filter 404 paths or referers"
                placeholder="Search path or referer..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="h-8 pl-8 pr-3 w-48 sm:w-56 bg-white border border-slate-300 rounded-md text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
              />
            </div>
          </div>
        </div>
      </section>

      {compactFeedback && (
        <div
          role="status"
          aria-live="polite"
          className={`rounded-lg border px-4 py-2.5 text-xs ${
            compactFeedback.ok
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          {compactFeedback.message}
        </div>
      )}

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
                  ? 'Deploy updated php-src agent to enable 404 Monitor'
                  : 'Unable to load 404 monitor statistics'}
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

      {stats && (
        <>
          {/* 4-Card KPI Summary Strip */}
          <section
            aria-label="404 monitor key metrics"
            className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4"
          >
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>SEO Broken Links</span>
                <Sparkles className="w-4 h-4 text-emerald-600" />
              </div>
              <div className="text-2xl font-bold font-mono tabular-nums text-emerald-700">
                {stats.totals.seoHits}
              </div>
              <p className="text-xs text-slate-500 font-mono tabular-nums">
                {stats.totals.seoPaths} broken path{stats.totals.seoPaths === 1 ? '' : 's'} ·{' '}
                {stats.topReferers.length} referer{stats.topReferers.length === 1 ? '' : 's'}
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Attack Probes</span>
                <ShieldAlert className="w-4 h-4 text-rose-600" />
              </div>
              <div
                className={`text-2xl font-bold font-mono tabular-nums ${
                  stats.totals.probeHits > 0 ? 'text-rose-700' : 'text-slate-900'
                }`}
              >
                {stats.totals.probeHits}
              </div>
              <p className="text-xs text-slate-500 font-mono tabular-nums">
                {stats.totals.probePaths} paths · {stats.burstAlerts.length} burst alert
                {stats.burstAlerts.length === 1 ? '' : 's'} (≥{stats.burstThreshold}/24h)
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Tracked Paths &amp; Noise</span>
                <Globe className="w-4 h-4 text-slate-400" />
              </div>
              <div className="text-2xl font-bold font-mono tabular-nums text-slate-900">
                {stats.totals.uniquePaths}
                <span className="text-sm font-normal text-slate-400">/{stats.maxPaths}</span>
              </div>
              <p className="text-xs text-slate-500 font-mono tabular-nums">
                {stats.totals.noiseHits} noise · {stats.totals.unknownHits} unknown ·{' '}
                {stats.retentionDays}d window
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Pending Spool Buffer</span>
                <Database className="w-4 h-4 text-slate-400" />
              </div>
              <div
                className={`text-2xl font-bold font-mono tabular-nums ${
                  stats.spoolCapped ? 'text-amber-700' : 'text-slate-900'
                }`}
              >
                {formatBytes(stats.spoolBytes)}
                <span className="text-sm font-normal text-slate-400">
                  {' '}
                  / {formatBytes(stats.spoolMaxBytes)}
                </span>
              </div>
              <p className="text-xs text-slate-500 font-mono tabular-nums truncate">
                {stats.spoolCapped
                  ? 'Spool capped (compact now)'
                  : stats.lastCompactedAt
                    ? `Compacted ${formatNotFoundTimestamp(stats.lastCompactedAt)}`
                    : `${spoolUsagePct}% used · awaiting compaction`}
              </p>
            </div>
          </section>

          {/* Burst Probe Alerts & Top Broken Referers */}
          {(stats.burstAlerts.length > 0 || stats.topReferers.length > 0) && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {stats.burstAlerts.length > 0 && (
                <section className="bg-white border border-rose-200 rounded-xl overflow-hidden">
                  <div className="px-4 py-3 bg-rose-50/70 border-b border-rose-200 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 whitespace-nowrap">
                      <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0" />
                      <h2 className="text-xs font-semibold text-rose-900 uppercase tracking-wider">
                        Burst Probe Alerts (24h)
                      </h2>
                    </div>
                    <span className="text-[11px] font-mono text-rose-800 whitespace-nowrap shrink-0">
                      Salted IP hashes · no raw PII
                    </span>
                  </div>
                  <div className="divide-y divide-slate-100">
                    {stats.burstAlerts.slice(0, 6).map((alert) => (
                      <div
                        key={alert.ipHash}
                        className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-mono text-slate-900 truncate">
                            <span className="font-semibold text-rose-700">#{alert.ipHash}</span>{' '}
                            <span className="text-slate-500">→</span> {alert.host}
                            {alert.samplePath}
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono">
                            Last seen {formatNotFoundTimestamp(alert.lastSeen)}
                          </div>
                        </div>
                        <span className="font-mono font-semibold text-rose-700 shrink-0 tabular-nums">
                          {alert.probeHits} probes
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {stats.topReferers.length > 0 && (
                <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ExternalLink className="w-4 h-4 text-emerald-700 shrink-0" />
                      <h2 className="text-xs font-semibold text-slate-800 uppercase tracking-wider">
                        Top Broken-Link Referers (SEO)
                      </h2>
                    </div>
                    <span className="text-[11px] text-slate-500">Query strings stripped</span>
                  </div>
                  <div className="divide-y divide-slate-100">
                    {stats.topReferers.slice(0, 6).map((item) => (
                      <div
                        key={item.referer}
                        className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs"
                      >
                        <span className="font-mono text-slate-800 truncate" title={item.referer}>
                          {item.referer}
                        </span>
                        <span className="font-mono font-semibold text-emerald-700 shrink-0 tabular-nums">
                          {item.hits} hit{item.hits === 1 ? '' : 's'}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}

          {/* Tracked 404 Paths Table */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">Tracked 404 Paths</h2>
                <p className="text-xs text-slate-500">
                  Showing {visiblePaths.length} of {stats.matchedPaths} matched paths (
                  {stats.totals.allHits} total compacted hits)
                </p>
              </div>
              {!stats.enabled && (
                <span className="text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded">
                  404 monitor disabled in config.php
                </span>
              )}
            </div>

            {visiblePaths.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <p className="text-sm font-medium text-slate-800">
                  {stats.totals.uniquePaths === 0
                    ? 'No compacted 404 paths recorded yet'
                    : 'No 404 paths match the active filter'}
                </p>
                <p className="text-xs text-slate-500 max-w-lg mx-auto">
                  {stats.totals.uniquePaths === 0
                    ? '404 hits are appended to the size-capped spool and automatically compacted on every /_heartbeat run. Click "Compact Spool Now" to ingest recent hits immediately.'
                    : 'Clear the category, host, or search filter to inspect all tracked paths.'}
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium">
                      <th className="py-2.5 px-3 min-w-[180px]">Host &amp; Path</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">Category</th>
                      <th className="py-2.5 px-3 whitespace-nowrap text-right">Hits</th>
                      <th className="py-2.5 px-3 whitespace-nowrap text-right">Sources</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">Last Seen (UTC)</th>
                      <th className="py-2.5 px-3">Referer / Crawler Signal</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">Suggested Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {visiblePaths.map((item) => {
                      const badge = categoryLabel(item.category);
                      const action = getSuggestedNotFoundAction(item);
                      const actionColor =
                        action.tone === 'emerald'
                          ? 'text-emerald-700'
                          : action.tone === 'rose'
                            ? 'text-rose-700'
                            : action.tone === 'amber'
                              ? 'text-amber-700'
                              : 'text-slate-600';

                      return (
                        <tr
                          key={`${item.host}:${item.path}`}
                          className="hover:bg-slate-50/70 align-top"
                        >
                          <td className="py-2.5 px-3 font-mono text-slate-900 min-w-[180px]">
                            <div className="text-[11px] text-slate-500">{item.host}</div>
                            <div className="break-words font-medium">{item.path}</div>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span
                              className={`inline-block px-2 py-0.5 text-[10px] font-mono font-semibold border rounded ${badge.className}`}
                            >
                              {badge.text}
                            </span>
                            {item.crawlerHit && (
                              <div className="mt-1 text-[10px] font-mono text-blue-700">
                                Search crawler
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums text-right font-semibold text-slate-900 whitespace-nowrap">
                            {item.hitCount}
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums text-right text-slate-600 whitespace-nowrap">
                            {item.uniqueSources}
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                            {formatNotFoundTimestamp(item.lastSeen)}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600 max-w-[210px]">
                            {item.sampleReferer ? (
                              <div className="truncate text-slate-800" title={item.sampleReferer}>
                                {item.sampleReferer}
                              </div>
                            ) : (
                              <span className="text-slate-400">No referer</span>
                            )}
                            {item.sampleUa && (
                              <div
                                className="truncate text-[10px] text-slate-400 mt-0.5"
                                title={item.sampleUa}
                              >
                                {item.sampleUa}
                              </div>
                            )}
                          </td>
                          <td className={`py-2.5 px-3 text-xs font-medium whitespace-nowrap ${actionColor}`}>
                            {action.label}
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
