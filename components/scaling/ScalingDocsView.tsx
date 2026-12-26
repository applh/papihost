'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  FileCode2,
  Puzzle,
  RotateCcw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { EXAMPLE_PLUGINS } from '@/lib/examplePlugins';
import { validatePluginManifest } from '@/lib/pluginManifest';
import {
  buildPluginBriefMarkdown,
  computeAllTierReadiness,
  CORE_RUNTIME_GAPS,
  COVERAGE_STATUS_LABELS,
  filterScalingUseCases,
  getMissingPluginBySlug,
  getScaleTierById,
  MISSING_PLUGINS,
  SCALE_TIERS,
  SCALING_USE_CASES,
  USE_CASE_CATEGORY_LABELS,
  type AppSurfaceType,
  type CoverageStatus,
  type MissingPluginBlueprint,
  type ScaleTierId,
  type UseCaseCategory,
} from '@/lib/scalingUseCases';
import {
  ALL_AGILE_STEPS,
  getAgileStepForPlugin,
} from '@/lib/agileImplementationPlan';
import AgilePlanSection from './AgilePlanSection';
import MariaDbGuideTab from '@/components/papihost/mariadb/MariaDbGuideTab';
import type { NavSection } from '@/components/papihost/types';

type ActiveViewTab = 'tiers' | 'audit' | 'plugins' | 'runtime' | 'plan' | 'mariadb';

interface ScalingDocsViewProps {
  embedded?: boolean;
  onNavigate?: (section: NavSection) => void;
}

const STATUS_TEXT_CLASS: Record<CoverageStatus, string> = {
  available_core: 'text-emerald-700',
  available_plugin: 'text-blue-700',
  partial: 'text-amber-700',
  missing_plugin: 'text-rose-700',
};

const PRIORITY_TEXT_CLASS: Record<MissingPluginBlueprint['priority'], string> = {
  P0: 'text-rose-700',
  P1: 'text-amber-700',
  P2: 'text-slate-600',
};

const APP_SURFACE_LABELS: Record<AppSurfaceType, string> = {
  website: 'Website',
  webapp: 'WebApp',
  both: 'Website & WebApp',
};

function formatTiersInline(tiers: ScaleTierId[]): string {
  return tiers.map((t) => (t === '1000' ? '1,000p+' : `${t}p`)).join(' · ');
}

export default function ScalingDocsView({ embedded = false, onNavigate }: ScalingDocsViewProps) {
  const [activeTab, setActiveTab] = useState<ActiveViewTab>('tiers');
  const [selectedTierId, setSelectedTierId] = useState<ScaleTierId>('100');

  // Gap audit filter state
  const [auditTier, setAuditTier] = useState<ScaleTierId | 'all'>('all');
  const [auditSurface, setAuditSurface] = useState<AppSurfaceType | 'all'>('all');
  const [auditStatus, setAuditStatus] = useState<CoverageStatus | 'all'>('all');
  const [auditCategory, setAuditCategory] = useState<UseCaseCategory | 'all'>('all');
  const [auditQuery, setAuditQuery] = useState('');

  // Missing plugin inspector state
  const [selectedPluginSlug, setSelectedPluginSlug] = useState<string>(MISSING_PLUGINS[0].slug);
  const [pluginTierFilter, setPluginTierFilter] = useState<ScaleTierId | 'all'>('all');
  const [highlightedStepId, setHighlightedStepId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const tierReadinessList = useMemo(() => computeAllTierReadiness(), []);
  const selectedTier = useMemo(() => getScaleTierById(selectedTierId), [selectedTierId]);
  const selectedTierReadiness = useMemo(
    () => tierReadinessList.find((r) => r.tierId === selectedTierId) ?? tierReadinessList[0],
    [tierReadinessList, selectedTierId]
  );

  const filteredUseCases = useMemo(
    () =>
      filterScalingUseCases({
        tier: auditTier,
        appType: auditSurface,
        status: auditStatus,
        category: auditCategory,
        query: auditQuery,
      }),
    [auditTier, auditSurface, auditStatus, auditCategory, auditQuery]
  );

  const filteredMissingPlugins = useMemo(() => {
    if (pluginTierFilter === 'all') return MISSING_PLUGINS;
    return MISSING_PLUGINS.filter((p) => p.targetTiers.includes(pluginTierFilter));
  }, [pluginTierFilter]);

  const activePlugin = useMemo(() => {
    const found = filteredMissingPlugins.find((p) => p.slug === selectedPluginSlug);
    return found ?? filteredMissingPlugins[0] ?? MISSING_PLUGINS[0];
  }, [filteredMissingPlugins, selectedPluginSlug]);

  const activeManifestCheck = useMemo(
    () => validatePluginManifest(activePlugin.manifest),
    [activePlugin]
  );

  const overallCounts = useMemo(() => {
    let core = 0;
    let plugin = 0;
    let partial = 0;
    let missing = 0;
    for (const uc of SCALING_USE_CASES) {
      if (uc.coverageStatus === 'available_core') core++;
      else if (uc.coverageStatus === 'available_plugin') plugin++;
      else if (uc.coverageStatus === 'partial') partial++;
      else missing++;
    }
    return { total: SCALING_USE_CASES.length, core, plugin, partial, missing };
  }, []);

  const implementedCoreGapsCount = useMemo(
    () => CORE_RUNTIME_GAPS.filter((g) => g.implemented).length,
    []
  );

  const hasActiveAuditFilters =
    auditTier !== 'all' ||
    auditSurface !== 'all' ||
    auditStatus !== 'all' ||
    auditCategory !== 'all' ||
    auditQuery.trim() !== '';

  function resetAuditFilters() {
    setAuditTier('all');
    setAuditSurface('all');
    setAuditStatus('all');
    setAuditCategory('all');
    setAuditQuery('');
  }

  function handleInspectPlugin(slug: string) {
    const match = getMissingPluginBySlug(slug);
    if (!match) return;
    setPluginTierFilter('all');
    setSelectedPluginSlug(match.slug);
    setActiveTab('plugins');
  }

  function handleViewTierGapAudit(tierId: ScaleTierId) {
    setAuditTier(tierId);
    setAuditStatus('all');
    setAuditSurface('all');
    setAuditCategory('all');
    setAuditQuery('');
    setActiveTab('audit');
  }

  function handleJumpToAgileStep(stepId: string) {
    setHighlightedStepId(stepId);
    setActiveTab('plan');
  }

  async function handleCopyText(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1800);
    } catch {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1800);
    }
  }

  function handleDownloadManifest(plugin: MissingPluginBlueprint) {
    const json = JSON.stringify(plugin.manifest, null, 2) + '\n';
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${plugin.slug}.plugin.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  const content = (
    <div className="space-y-6">
      {/* Page Header */}
      <section className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="max-w-3xl space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span className="font-mono text-blue-700 font-medium">docs/scaling-use-cases</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">1 -&gt; 10 -&gt; 100 -&gt; 1,000+ pages</span>
            <span aria-hidden="true">·</span>
            <span>PHP 8.1+ Shared Hosting Audit</span>
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 [text-wrap:balance]">
            Website &amp; WebApp Scaling Architecture &amp; Plugin Gap Review
          </h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            Reference guide for building popular websites and WebApps from 1 to 1,000+ pages on
            PapiHost—now backed by all {implementedCoreGapsCount} core{' '}
            <span className="font-mono text-xs text-slate-800">php-src</span> runtime upgrades and{' '}
            {EXAMPLE_PLUGINS.length} built-in plugins covering 100% of audited scale use cases.
          </p>
        </div>

        {embedded && onNavigate && (
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('plugins')}
              className="h-9 px-3.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Puzzle className="w-3.5 h-3.5" />
              <span>Open Plugin Manager</span>
            </button>
          </div>
        )}
      </section>

      {/* Summary KPI Strip (Single elevation, clean dividers, tabular numerals) */}
      <section
        aria-label="Current project readiness summary"
        className="bg-white border border-slate-200 rounded-xl grid grid-cols-2 lg:grid-cols-5"
      >
        <div className="p-4 border-b border-r border-slate-200 lg:border-b-0">
          <div className="text-xs text-slate-500">Audited Use Cases</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900">
            {overallCounts.total}
          </div>
          <div className="mt-0.5 text-xs text-slate-500">Across 4 page-scale tiers</div>
        </div>
        <div className="p-4 border-b border-slate-200 lg:border-b-0 lg:border-r">
          <div className="text-xs text-slate-500">Available in Core</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-emerald-700">
            {overallCounts.core}
          </div>
          <div className="mt-0.5 text-xs text-slate-500">Native php-src engines</div>
        </div>
        <div className="p-4 border-b border-r border-slate-200 lg:border-b-0">
          <div className="text-xs text-slate-500">Built-in Plugins</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-blue-700">
            {overallCounts.plugin}
          </div>
          <div className="mt-0.5 text-xs text-slate-500">
            {EXAMPLE_PLUGINS.length} shipped built-in ZIPs
          </div>
        </div>
        <div className="p-4 border-b border-slate-200 lg:border-b-0 lg:border-r">
          <div className="text-xs text-slate-500">Open Gaps</div>
          <div
            className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
              overallCounts.partial + overallCounts.missing === 0
                ? 'text-emerald-700'
                : 'text-amber-700'
            }`}
          >
            {overallCounts.partial + overallCounts.missing}
          </div>
          <div className="mt-0.5 text-xs text-slate-500">
            {overallCounts.partial + overallCounts.missing === 0
              ? '100% ready (1–1,000p+)'
              : `${overallCounts.partial} partial · ${overallCounts.missing} missing`}
          </div>
        </div>
        <div className="p-4 col-span-2 lg:col-span-1">
          <div className="text-xs text-slate-500">Core PHP Upgrades</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-emerald-700">
            {implementedCoreGapsCount}/{CORE_RUNTIME_GAPS.length}
          </div>
          <div className="mt-0.5 text-xs text-slate-500">Manifest v1.0 validated</div>
        </div>
      </section>

      {/* Primary View Navigation Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Scaling documentation sections"
          className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg"
        >
          {(
            [
              { id: 'tiers', label: 'Scale Tiers (1 -> 1,000+)' },
              { id: 'audit', label: `Codebase Audit (${SCALING_USE_CASES.length})` },
              { id: 'plugins', label: `Plugin Blueprints (${MISSING_PLUGINS.length})` },
              { id: 'runtime', label: `Core PHP Runtime (${CORE_RUNTIME_GAPS.length})` },
              { id: 'plan', label: `Agile Plan (${ALL_AGILE_STEPS.length})` },
              { id: 'mariadb', label: 'MariaDB Guide' },
            ] as const
          ).map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="text-xs text-slate-500 font-mono tabular-nums">
          Docs: docs/scaling-use-cases/README.md · PLUGIN_BLUEPRINTS.md · AGILE_IMPLEMENTATION_PLAN.md
        </div>
      </div>

      {/* TAB 1: SCALE TIERS (1 -> 10 -> 100 -> 1,000+ PAGES) */}
      {activeTab === 'tiers' && (
        <div className="space-y-6">
          {/* 4-Tier Selector Strip */}
          <div
            role="group"
            aria-label="Select page scale tier"
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3"
          >
            {SCALE_TIERS.map((tier) => {
              const metrics =
                tierReadinessList.find((r) => r.tierId === tier.id) ?? tierReadinessList[0];
              const active = selectedTierId === tier.id;
              return (
                <button
                  key={tier.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedTierId(tier.id)}
                  className={`text-left p-4 rounded-xl border transition-colors ${
                    active
                      ? 'bg-white border-blue-600 ring-1 ring-blue-600/20'
                      : 'bg-white border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-display text-base font-bold text-slate-900">
                      {tier.pageCountLabel}
                    </span>
                    <span
                      className={`font-mono text-xs font-semibold tabular-nums ${
                        metrics.readinessPercent >= 80
                          ? 'text-emerald-700'
                          : metrics.readinessPercent >= 60
                            ? 'text-amber-700'
                            : 'text-rose-700'
                      }`}
                    >
                      {metrics.readinessPercent}% ready
                    </span>
                  </div>
                  <div className="mt-1 text-xs font-medium text-slate-700 line-clamp-1">
                    {tier.title}
                  </div>
                  <div className="mt-3 h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${
                        metrics.readinessPercent >= 80
                          ? 'bg-emerald-600'
                          : metrics.readinessPercent >= 60
                            ? 'bg-amber-500'
                            : 'bg-rose-500'
                      }`}
                      style={{ width: `${metrics.readinessPercent}%` }}
                    />
                  </div>
                  <div className="mt-2.5 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500">
                    <span>
                      {metrics.readyCount}/{metrics.totalUseCases} ready
                    </span>
                    <span
                      className={
                        metrics.missingPluginCount === 0 && metrics.partialCount === 0
                          ? 'text-emerald-700'
                          : ''
                      }
                    >
                      {metrics.missingPluginCount === 0 && metrics.partialCount === 0
                        ? `${metrics.requiredMissingPlugins.length} scale plugins built-in`
                        : `${metrics.requiredMissingPlugins.length} missing plugins`}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Selected Tier Architecture Dossier */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span className="font-mono font-semibold text-blue-700">
                    {selectedTier.pageCountLabel}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    {selectedTierReadiness.availableCoreCount} core ·{' '}
                    {selectedTierReadiness.availablePluginCount} plugins ·{' '}
                    {selectedTierReadiness.partialCount} partial ·{' '}
                    {selectedTierReadiness.missingPluginCount} missing
                  </span>
                </div>
                <h2 className="font-display text-lg font-bold text-slate-900">
                  {selectedTier.title}
                </h2>
                <p className="text-sm text-slate-600 max-w-3xl leading-relaxed">
                  {selectedTier.tagline}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleViewTierGapAudit(selectedTier.id)}
                  className="h-9 px-3.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <span>Audit {selectedTier.pageCountLabel} Requirements</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Popular Websites vs Popular WebApps */}
            <div className="grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
              <div className="lg:col-span-4 p-6 space-y-3">
                <h3 className="text-xs font-semibold text-slate-900">Popular Websites</h3>
                <ul className="space-y-2 text-sm text-slate-600">
                  {selectedTier.popularWebsites.map((item) => (
                    <li key={item} className="leading-snug">
                      · {item}
                    </li>
                  ))}
                </ul>
              </div>

              <div className="lg:col-span-4 p-6 space-y-3">
                <h3 className="text-xs font-semibold text-slate-900">Popular WebApps</h3>
                <ul className="space-y-2 text-sm text-slate-600">
                  {selectedTier.popularWebApps.map((item) => (
                    <li key={item} className="leading-snug">
                      · {item}
                    </li>
                  ))}
                </ul>
              </div>

              <div className="lg:col-span-4 p-6 space-y-3 bg-slate-50/60">
                <h3 className="text-xs font-semibold text-slate-900">
                  Hosting Resource Envelope (PHP / IONOS)
                </h3>
                <dl className="space-y-2 text-xs">
                  <div className="flex items-start justify-between gap-3 py-1 border-b border-slate-200/70">
                    <dt className="text-slate-500 shrink-0">ZIP Archive</dt>
                    <dd className="font-mono text-slate-900 text-right tabular-nums">
                      {selectedTier.hostingBudget.zipArchiveSize}
                    </dd>
                  </div>
                  <div className="flex items-start justify-between gap-3 py-1 border-b border-slate-200/70">
                    <dt className="text-slate-500 shrink-0">File Entries</dt>
                    <dd className="font-mono text-slate-900 text-right tabular-nums">
                      {selectedTier.hostingBudget.fileEntries}
                    </dd>
                  </div>
                  <div className="flex items-start justify-between gap-3 py-1 border-b border-slate-200/70">
                    <dt className="text-slate-500 shrink-0">Cache Inodes</dt>
                    <dd className="font-mono text-slate-900 text-right tabular-nums">
                      {selectedTier.hostingBudget.publicCacheInodes}
                    </dd>
                  </div>
                  <div className="flex items-start justify-between gap-3 py-1 border-b border-slate-200/70">
                    <dt className="text-slate-500 shrink-0">SQLite Data</dt>
                    <dd className="font-mono text-slate-900 text-right tabular-nums">
                      {selectedTier.hostingBudget.sqliteFootprint}
                    </dd>
                  </div>
                  <div className="flex items-start justify-between gap-3 py-1">
                    <dt className="text-slate-500 shrink-0">Target TTFB</dt>
                    <dd className="font-mono text-slate-900 text-right tabular-nums">
                      {selectedTier.hostingBudget.targetTtfb}
                    </dd>
                  </div>
                </dl>
              </div>
            </div>

            {/* Architectural Shift, Delivery Modes & Bottlenecks */}
            <div className="border-t border-slate-200 grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
              <div className="lg:col-span-6 p-6 space-y-4">
                <div>
                  <h3 className="text-xs font-semibold text-slate-900">Architectural Shift</h3>
                  <p className="mt-1.5 text-sm text-slate-600 leading-relaxed">
                    {selectedTier.architecturalShift}
                  </p>
                </div>

                <div>
                  <h3 className="text-xs font-semibold text-slate-900">
                    Recommended PapiHost Delivery Modes
                  </h3>
                  <ul className="mt-1.5 space-y-1 text-xs font-mono text-slate-700">
                    {selectedTier.recommendedModes.map((mode) => (
                      <li key={mode}>· {mode}</li>
                    ))}
                  </ul>
                </div>

                <div>
                  <h3 className="text-xs font-semibold text-slate-900">
                    Built-In Sample Sites Covering This Tier
                  </h3>
                  <p className="mt-1 text-xs text-slate-600">
                    {selectedTier.existingSamples.join(' · ')}
                  </p>
                </div>
              </div>

              <div className="lg:col-span-6 p-6 space-y-4">
                <div>
                  <h3 className="text-xs font-semibold text-slate-900">
                    {selectedTierReadiness.missingPluginCount === 0 &&
                    selectedTierReadiness.partialCount === 0
                      ? 'Scale Challenges Addressed'
                      : 'Observed Bottlenecks in Current Project'}
                  </h3>
                  <ul className="mt-2 space-y-2 text-sm text-slate-600">
                    {selectedTier.primaryBottlenecks.map((item) => (
                      <li key={item} className="leading-snug">
                        · {item}
                      </li>
                    ))}
                  </ul>
                </div>

                <div>
                  <h3 className="text-xs font-semibold text-slate-900">
                    {selectedTierReadiness.missingPluginCount === 0 &&
                    selectedTierReadiness.partialCount === 0
                      ? `Built-In Scale Plugins for ${selectedTier.pageCountLabel}`
                      : `Missing Plugins Needed at ${selectedTier.pageCountLabel}`}{' '}
                    ({selectedTierReadiness.requiredMissingPlugins.length})
                  </h3>
                  <div className="mt-2 divide-y divide-slate-100 border border-slate-200 rounded-lg">
                    {selectedTierReadiness.requiredMissingPlugins.map((plugin) => (
                      <button
                        key={plugin.slug}
                        type="button"
                        onClick={() => handleInspectPlugin(plugin.slug)}
                        className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 transition-colors flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 text-xs">
                            <span
                              className={`font-mono font-semibold ${PRIORITY_TEXT_CLASS[plugin.priority]}`}
                            >
                              {plugin.priority}
                            </span>
                            <span className="font-mono text-slate-900 font-medium truncate">
                              {plugin.slug}
                            </span>
                          </div>
                          <div className="text-xs text-slate-500 truncate mt-0.5">
                            {plugin.name}
                          </div>
                        </div>
                        <ArrowRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Scale Matrix Overview Table */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200">
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Cross-Tier Readiness &amp; Shared-Hosting Limits Comparison
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500">
                    <th className="py-2.5 px-5 font-medium">Scale Tier</th>
                    <th className="py-2.5 px-4 font-medium text-right">Readiness</th>
                    <th className="py-2.5 px-4 font-medium text-right">Core</th>
                    <th className="py-2.5 px-4 font-medium text-right">Plugins</th>
                    <th className="py-2.5 px-4 font-medium text-right">Partial</th>
                    <th className="py-2.5 px-4 font-medium text-right">Missing</th>
                    <th className="py-2.5 px-5 font-medium">ZIP / Inode Ceiling Check</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {SCALE_TIERS.map((tier) => {
                    const m =
                      tierReadinessList.find((r) => r.tierId === tier.id) ?? tierReadinessList[0];
                    return (
                      <tr key={tier.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-5 font-medium text-slate-900 whitespace-nowrap">
                          {tier.pageCountLabel} · {tier.title}
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-right font-semibold text-slate-900">
                          {m.readinessPercent}%
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-right text-emerald-700">
                          {m.availableCoreCount}
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-right text-blue-700">
                          {m.availablePluginCount}
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-right text-amber-700">
                          {m.partialCount}
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-right text-rose-700">
                          {m.missingPluginCount}
                        </td>
                        <td className="py-3 px-5 text-slate-600">
                          {tier.hostingBudget.fileEntries} · {tier.hostingBudget.zipArchiveSize}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* TAB 2: CODEBASE GAP AUDIT */}
      {activeTab === 'audit' && (
        <div className="space-y-4">
          {/* Filter Bar */}
          <section className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
              <div className="md:col-span-4">
                <label
                  htmlFor="audit-search-input"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Search use cases, PHP classes, or plugin slugs
                </label>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="audit-search-input"
                    type="search"
                    value={auditQuery}
                    onChange={(e) => setAuditQuery(e.target.value)}
                    placeholder="e.g. sitemap, search, SQLite, auth, ZipSiteHandler..."
                    className="w-full h-9 pl-8 pr-3 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                  />
                </div>
              </div>

              <div className="md:col-span-3">
                <label
                  htmlFor="audit-category-select"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Category
                </label>
                <select
                  id="audit-category-select"
                  value={auditCategory}
                  onChange={(e) => setAuditCategory(e.target.value as UseCaseCategory | 'all')}
                  className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                >
                  <option value="all">All Categories</option>
                  {(Object.keys(USE_CASE_CATEGORY_LABELS) as UseCaseCategory[]).map((cat) => (
                    <option key={cat} value={cat}>
                      {USE_CASE_CATEGORY_LABELS[cat]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="md:col-span-2">
                <label
                  htmlFor="audit-surface-select"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Surface
                </label>
                <select
                  id="audit-surface-select"
                  value={auditSurface}
                  onChange={(e) => setAuditSurface(e.target.value as AppSurfaceType | 'all')}
                  className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                >
                  <option value="all">Websites &amp; WebApps</option>
                  <option value="website">Websites</option>
                  <option value="webapp">WebApps</option>
                </select>
              </div>

              <div className="md:col-span-3 flex items-center justify-between md:justify-end gap-2">
                <span className="text-xs font-mono tabular-nums text-slate-500">
                  Showing {filteredUseCases.length} / {SCALING_USE_CASES.length}
                </span>
                {hasActiveAuditFilters && (
                  <button
                    type="button"
                    onClick={resetAuditFilters}
                    className="h-9 px-3 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset</span>
                  </button>
                )}
              </div>
            </div>

            <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
              {/* Scale tier filter buttons */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-slate-500">Scale:</span>
                <div className="inline-flex flex-wrap items-center gap-1 p-0.5 bg-slate-100 rounded-lg">
                  {(
                    [
                      { id: 'all', label: 'All Tiers' },
                      { id: '1', label: '1p' },
                      { id: '10', label: '10p' },
                      { id: '100', label: '100p' },
                      { id: '1000', label: '1,000p+' },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setAuditTier(item.id)}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        auditTier === item.id
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Coverage status filter buttons */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-slate-500">Status:</span>
                <div className="inline-flex flex-wrap items-center gap-1 p-0.5 bg-slate-100 rounded-lg">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'available_core', label: 'Core' },
                      { id: 'available_plugin', label: 'Built-in Plugin' },
                      { id: 'partial', label: 'Partial' },
                      { id: 'missing_plugin', label: 'Missing Plugin' },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setAuditStatus(item.id)}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        auditStatus === item.id
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </section>

          {/* Filtered Audit Results */}
          {filteredUseCases.length === 0 ? (
            <section className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
              <p className="text-sm font-medium text-slate-900">
                No use cases match the current filters.
              </p>
              <p className="text-xs text-slate-500">
                Try clearing your search query or switching back to All Tiers and All Statuses.
              </p>
              <button
                type="button"
                onClick={resetAuditFilters}
                className="h-9 px-4 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-lg transition-colors"
              >
                Reset All Filters
              </button>
            </section>
          ) : (
            <section className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-200">
              {filteredUseCases.map((uc) => (
                <article key={uc.id} className="p-5 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span>{USE_CASE_CATEGORY_LABELS[uc.category]}</span>
                        <span aria-hidden="true">·</span>
                        <span>{APP_SURFACE_LABELS[uc.appType]}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums text-slate-700">
                          {formatTiersInline(uc.tiers)}
                        </span>
                      </div>
                      <h3 className="font-display text-base font-semibold text-slate-900">
                        {uc.title}
                      </h3>
                    </div>

                    <div
                      className={`text-xs font-semibold whitespace-nowrap shrink-0 ${STATUS_TEXT_CLASS[uc.coverageStatus]}`}
                    >
                      {COVERAGE_STATUS_LABELS[uc.coverageStatus]}
                    </div>
                  </div>

                  <p className="text-sm text-slate-600 leading-relaxed">{uc.summary}</p>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2 border-t border-slate-100 text-xs">
                    <div className="space-y-1">
                      <div className="font-medium text-slate-800">Why It Matters at Scale</div>
                      <p className="text-slate-600 leading-relaxed">{uc.whyNeededAtScale}</p>
                    </div>
                    <div className="space-y-1">
                      <div className="font-medium text-slate-800">Current Project Review</div>
                      <p className="text-slate-600 leading-relaxed">{uc.existingImplementation}</p>
                      {uc.gapNotes && (
                        <p className="text-amber-800 leading-relaxed pt-1">
                          <span className="font-medium">Gap: </span>
                          {uc.gapNotes}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 text-xs">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-500 font-mono text-[11px]">
                      {uc.codebaseRefs.map((ref) => (
                        <span key={ref}>{ref}</span>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-3 shrink-0">
                      {uc.existingPluginSlugs?.map((slug) => (
                        <span key={slug} className="font-mono text-blue-700">
                          Shipped plugin: {slug}
                        </span>
                      ))}
                      {uc.missingPluginSlugs?.map((slug) => (
                        <button
                          key={slug}
                          type="button"
                          onClick={() => handleInspectPlugin(slug)}
                          className="font-mono font-medium text-blue-700 hover:text-blue-800 hover:underline underline-offset-4 inline-flex items-center gap-1 whitespace-nowrap"
                        >
                          <span>Inspect spec: {slug}</span>
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      ))}
                    </div>
                  </div>
                </article>
              ))}
            </section>
          )}
        </div>
      )}

      {/* TAB 3: MISSING PLUGINS SPECIFICATIONS */}
      {activeTab === 'plugins' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left selector rail */}
          <aside className="lg:col-span-4 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-3.5 border-b border-slate-200 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Puzzle className="w-4 h-4 text-blue-600 shrink-0" />
                  <h2 className="font-display text-sm font-semibold text-slate-900">
                    Missing Plugin Blueprints
                  </h2>
                </div>
                <span className="font-mono text-xs tabular-nums text-slate-500">
                  {filteredMissingPlugins.length} specs
                </span>
              </div>

              <div className="inline-flex flex-wrap items-center gap-1 p-0.5 bg-slate-100 rounded-lg">
                {(
                  [
                    { id: 'all', label: 'All' },
                    { id: '1', label: '1p' },
                    { id: '10', label: '10p' },
                    { id: '100', label: '100p' },
                    { id: '1000', label: '1,000p+' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setPluginTierFilter(item.id)}
                    className={`px-2 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      pluginTierFilter === item.id
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="divide-y divide-slate-100">
              {filteredMissingPlugins.map((plugin) => {
                const selected = plugin.slug === activePlugin.slug;
                return (
                  <button
                    key={plugin.slug}
                    type="button"
                    onClick={() => setSelectedPluginSlug(plugin.slug)}
                    className={`w-full text-left p-4 transition-colors ${
                      selected ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span
                        className={`font-mono font-semibold ${PRIORITY_TEXT_CLASS[plugin.priority]}`}
                      >
                        {plugin.priority} · {plugin.slug}
                      </span>
                      <span className="font-mono tabular-nums text-slate-500">
                        {formatTiersInline(plugin.targetTiers)}
                      </span>
                    </div>
                    <div
                      className={`mt-1 text-sm font-semibold leading-snug ${
                        selected ? 'text-blue-950' : 'text-slate-900'
                      }`}
                    >
                      {plugin.name}
                    </div>
                    <div className="mt-1 text-xs text-slate-500 line-clamp-2">{plugin.summary}</div>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Right detail dossier */}
          <article className="lg:col-span-8 space-y-5">
            <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span
                      className={`font-mono font-semibold ${PRIORITY_TEXT_CLASS[activePlugin.priority]}`}
                    >
                      Priority {activePlugin.priority}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono text-slate-800">{activePlugin.slug}</span>
                    <span aria-hidden="true">·</span>
                    <span>{APP_SURFACE_LABELS[activePlugin.appType]}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {formatTiersInline(activePlugin.targetTiers)}
                    </span>
                  </div>
                  <h2 className="font-display text-xl font-bold text-slate-900">
                    {activePlugin.name}
                  </h2>
                  <p className="text-sm text-slate-600 leading-relaxed">{activePlugin.summary}</p>
                  {(() => {
                    const scheduledStep = getAgileStepForPlugin(activePlugin.slug);
                    if (!scheduledStep) return null;
                    return (
                      <div className="pt-1">
                        <button
                          type="button"
                          onClick={() => handleJumpToAgileStep(scheduledStep.id)}
                          className="text-xs font-mono font-medium text-blue-700 hover:text-blue-800 hover:underline underline-offset-4 inline-flex items-center gap-1"
                        >
                          <span>
                            Scheduled in Agile Step {scheduledStep.id} ({scheduledStep.turnBudget}) — View AI Studio Prompt
                          </span>
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      </div>
                    );
                  })()}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      void handleCopyText(
                        `brief-${activePlugin.slug}`,
                        buildPluginBriefMarkdown(activePlugin)
                      )
                    }
                    className="h-9 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    {copiedKey === `brief-${activePlugin.slug}` ? (
                      <Check className="w-3.5 h-3.5 text-emerald-700" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {copiedKey === `brief-${activePlugin.slug}` ? 'Copied Brief' : 'Copy Spec MD'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDownloadManifest(activePlugin)}
                    className="h-9 px-3 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>plugin.json</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-4 border-t border-slate-200 text-xs">
                <div className="space-y-1.5">
                  <h3 className="font-semibold text-slate-900">Problem Solved</h3>
                  <p className="text-slate-600 leading-relaxed">{activePlugin.problemSolved}</p>
                </div>
                <div className="space-y-1.5">
                  <h3 className="font-semibold text-slate-900">Runtime Architecture</h3>
                  <p className="text-slate-600 leading-relaxed">{activePlugin.architectureNotes}</p>
                </div>
                <div className="space-y-1.5">
                  <h3 className="font-semibold text-slate-900">Storage Design</h3>
                  <p className="text-slate-600 leading-relaxed">{activePlugin.storageDesign}</p>
                </div>
                <div className="space-y-1.5">
                  <h3 className="font-semibold text-slate-900">Security Controls</h3>
                  <p className="text-slate-600 leading-relaxed">{activePlugin.securityNotes}</p>
                </div>
              </div>

              {/* Capabilities, Routes & MCP Tools Summary */}
              <div className="pt-4 border-t border-slate-200 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                <div className="space-y-1.5">
                  <div className="font-semibold text-slate-900">Capabilities &amp; Hooks</div>
                  <div className="font-mono text-slate-700">
                    {activePlugin.manifest.capabilities.join(', ')}
                  </div>
                  <div className="text-slate-500 font-mono text-[11px]">
                    {activePlugin.manifest.hooks.length > 0
                      ? activePlugin.manifest.hooks.join(', ')
                      : 'No front-site hooks (route/MCP driven)'}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="font-semibold text-slate-900">
                    HTTP Routes ({activePlugin.manifest.routes.length})
                  </div>
                  {activePlugin.manifest.routes.length === 0 ? (
                    <div className="text-slate-500">No custom HTTP routes</div>
                  ) : (
                    <ul className="space-y-1 font-mono text-[11px] text-slate-700">
                      {activePlugin.manifest.routes.map((r) => (
                        <li key={`${r.method}:${r.path}`}>
                          {r.method} /_plugins/{activePlugin.slug}
                          {r.path} ({r.public ? 'public' : 'admin'})
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="space-y-1.5">
                  <div className="font-semibold text-slate-900">
                    MCP Tools ({activePlugin.manifest.mcp_tools.length})
                  </div>
                  <ul className="space-y-1 font-mono text-[11px] text-slate-700">
                    {activePlugin.manifest.mcp_tools.map((t) => (
                      <li key={t.name}>
                        {t.name} ({t.read_only ? 'read' : 'write'})
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              {/* Core Runtime Prerequisites */}
              <div className="pt-4 border-t border-slate-200 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-slate-900">
                    Core <span className="font-mono">php-src</span> Runtime Prerequisites
                  </h3>
                  {activePlugin.corePrerequisites.length === 0 ? (
                    <span className="text-xs font-medium text-emerald-700 inline-flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Buildable today on Manifest v1.0</span>
                    </span>
                  ) : (
                    <span className="text-xs font-medium text-amber-700 inline-flex items-center gap-1">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      <span>
                        {activePlugin.corePrerequisites.length} core enhancement
                        {activePlugin.corePrerequisites.length > 1 ? 's' : ''} recommended
                      </span>
                    </span>
                  )}
                </div>

                {activePlugin.corePrerequisites.length === 0 ? (
                  <p className="text-xs text-slate-600">
                    All required capabilities and hooks already exist in{' '}
                    <span className="font-mono">php-src/src/Plugins/PluginRuntime.php</span>. This
                    plugin can be packaged and installed immediately.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg text-xs">
                    {activePlugin.corePrerequisites.map((req) => (
                      <div key={req.name} className="p-3 space-y-0.5">
                        <div className="font-mono font-semibold text-slate-900">
                          {req.area.toUpperCase()} · {req.name}
                        </div>
                        <p className="text-slate-600 leading-relaxed">{req.rationale}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>

            {/* Live Schema-Validated plugin.json Preview */}
            <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs">
                  <FileCode2 className="w-4 h-4 text-blue-600 shrink-0" />
                  <span className="font-semibold text-slate-900">
                    Validated <span className="font-mono">plugin.json</span> (Schema v1.0)
                  </span>
                  <span aria-hidden="true" className="text-slate-300">
                    ·
                  </span>
                  <span
                    className={`font-medium ${
                      activeManifestCheck.ok ? 'text-emerald-700' : 'text-rose-700'
                    }`}
                  >
                    {activeManifestCheck.ok
                      ? 'Schema v1.0 Valid (0 errors)'
                      : `${activeManifestCheck.errors.length} schema errors`}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    void handleCopyText(
                      `manifest-${activePlugin.slug}`,
                      JSON.stringify(activePlugin.manifest, null, 2) + '\n'
                    )
                  }
                  className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  {copiedKey === `manifest-${activePlugin.slug}` ? (
                    <Check className="w-3.5 h-3.5 text-emerald-700" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {copiedKey === `manifest-${activePlugin.slug}` ? 'Copied JSON' : 'Copy JSON'}
                  </span>
                </button>
              </div>
              <pre className="p-5 bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed overflow-auto max-h-[420px]">
                <code>{JSON.stringify(activePlugin.manifest, null, 2)}</code>
              </pre>
            </section>
          </article>
        </div>
      )}

      {/* TAB 4: CORE PHP RUNTIME GAPS */}
      {activeTab === 'runtime' && (
        <div className="space-y-5">
          <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-2">
            <div className="flex items-center gap-2">
              <Cpu className="w-4 h-4 text-blue-600 shrink-0" />
              <h2 className="font-display text-base font-semibold text-slate-900">
                Core <span className="font-mono">php-src</span> Plugin Engine Upgrades for 100 – 1,000+ Pages
              </h2>
            </div>
            <p className="text-sm text-slate-600 leading-relaxed max-w-4xl">
              PapiHost&apos;s Plugin Manifest v1.0 already supports{' '}
              <span className="font-mono text-xs text-slate-800">
                http_headers, http_routes, front_site_inject, hooks, mcp_tools, storage
              </span>
              . To cleanly power 1,000+ page sites without workarounds or shared-hosting inode
              exhaustion, these six additive runtime extensions are recommended in{' '}
              <span className="font-mono text-xs text-slate-800">php-src/src/Plugins/</span> and{' '}
              <span className="font-mono text-xs text-slate-800">php-src/src/FrontController.php</span>.
            </p>
          </section>

          <section className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-200">
            {CORE_RUNTIME_GAPS.map((gap, index) => (
              <article key={gap.id} className="p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <div className="text-xs font-mono text-slate-500">
                      0{index + 1} · {gap.area.toUpperCase()}
                    </div>
                    <h3 className="font-display text-base font-semibold text-slate-900">
                      {gap.title}
                    </h3>
                  </div>
                  {gap.implemented && (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Shipped in php-src</span>
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                  <div className="space-y-1">
                    <div className="font-medium text-slate-800">Current Project State</div>
                    <p className="text-slate-600 leading-relaxed">{gap.currentState}</p>
                  </div>
                  <div className="space-y-1">
                    <div className="font-medium text-slate-800">Recommended Core Upgrade</div>
                    <p className="text-slate-600 leading-relaxed">{gap.proposedUpgrade}</p>
                  </div>
                </div>

                <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-3 text-xs">
                  <span className="text-slate-500">Unblocks plugins:</span>
                  {gap.unblocksPlugins.map((slug) => (
                    <button
                      key={slug}
                      type="button"
                      onClick={() => handleInspectPlugin(slug)}
                      className="font-mono font-medium text-blue-700 hover:text-blue-800 hover:underline underline-offset-4 inline-flex items-center gap-1"
                    >
                      <span>{slug}</span>
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  ))}
                </div>
              </article>
            ))}
          </section>

          {/* Shared Hosting Config Tuning Callout */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0" />
              <h2 className="font-display text-sm font-semibold text-slate-900">
                1,000+ Page Tuning Checklist (<span className="font-mono">php-src/config/config.php</span>)
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500">
                    <th className="py-2.5 px-5 font-medium">Config Key</th>
                    <th className="py-2.5 px-4 font-medium">Current Default</th>
                    <th className="py-2.5 px-4 font-medium">1,000+ Page Recommendation</th>
                    <th className="py-2.5 px-5 font-medium">Operational Rationale</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  <tr>
                    <td className="py-3 px-5 font-mono text-slate-900">
                      domains_manager.max_zip_files
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-700">5,000</td>
                    <td className="py-3 px-4 font-mono tabular-nums text-blue-700">
                      15,000 (or CMS DB)
                    </td>
                    <td className="py-3 px-5 text-slate-600">
                      1,000 static HTML pages with 4+ local assets each exceed 5,000 ZIP entries.
                    </td>
                  </tr>
                  <tr>
                    <td className="py-3 px-5 font-mono text-slate-900">
                      domains_manager.max_zip_bytes
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-700">50 MB</td>
                    <td className="py-3 px-4 font-mono tabular-nums text-blue-700">
                      Keep 50 MB; offload media
                    </td>
                    <td className="py-3 px-5 text-slate-600">
                      Keep static ZIPs fast to stage &amp; deploy; serve large media from external CDN or Workspaces.
                    </td>
                  </tr>
                  <tr>
                    <td className="py-3 px-5 font-mono text-slate-900">cache.max_disk_files</td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-700">10,000</td>
                    <td className="py-3 px-4 font-mono tabular-nums text-blue-700">
                      Monitor IONOS ~262k cap
                    </td>
                    <td className="py-3 px-5 text-slate-600">
                      Schedule <span className="font-mono">bin/cron.php cache_gc</span> hourly so multi-domain public caches stay bounded.
                    </td>
                  </tr>
                  <tr>
                    <td className="py-3 px-5 font-mono text-slate-900">
                      plugins.signing.require_signature
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-700">false</td>
                    <td className="py-3 px-4 font-mono text-blue-700">true (Ed25519)</td>
                    <td className="py-3 px-5 text-slate-600">
                      Require signed plugin ZIPs before deploying search, CMS, auth, or commerce plugins in production.
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* TAB 5: AGILE IMPLEMENTATION PLAN (OPTIMIZED FOR GOOGLE AI STUDIO) */}
      {activeTab === 'plan' && (
        <AgilePlanSection
          key={highlightedStepId ?? 'default'}
          onInspectPlugin={handleInspectPlugin}
          highlightedStepId={highlightedStepId}
        />
      )}

      {/* TAB 6: SHARED-HOSTING MARIADB ARCHITECTURE, BEST PRACTICES & USE CASES */}
      {activeTab === 'mariadb' && (
        <MariaDbGuideTab
          onOpenConsoleDatabase={
            embedded && onNavigate ? () => onNavigate('database') : undefined
          }
        />
      )}
    </div>
  );

  if (embedded) {
    return content;
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 h-16 bg-white/95 backdrop-blur border-b border-slate-200">
        <div className="max-w-6xl mx-auto h-full px-5 sm:px-6 lg:px-8 flex items-center justify-between gap-8">
          <Link
            href="/"
            className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            PapiHost
          </Link>

          <nav
            aria-label="Documentation sections"
            className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600"
          >
            <button
              type="button"
              onClick={() => setActiveTab('tiers')}
              className={`hover:text-slate-950 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'tiers' ? 'text-slate-950 underline underline-offset-4' : ''
              }`}
            >
              Scale Tiers
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('audit')}
              className={`hover:text-slate-950 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'audit' ? 'text-slate-950 underline underline-offset-4' : ''
              }`}
            >
              Gap Audit
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('plugins')}
              className={`hover:text-slate-950 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'plugins' ? 'text-slate-950 underline underline-offset-4' : ''
              }`}
            >
              Plugin Blueprints
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('runtime')}
              className={`hover:text-slate-950 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'runtime' ? 'text-slate-950 underline underline-offset-4' : ''
              }`}
            >
              Core PHP Runtime
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('plan')}
              className={`hover:text-slate-950 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'plan' ? 'text-slate-950 underline underline-offset-4' : ''
              }`}
            >
              Agile Plan
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('mariadb')}
              className={`hover:text-slate-950 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'mariadb' ? 'text-slate-950 underline underline-offset-4' : ''
              }`}
            >
              MariaDB Guide
            </button>
          </nav>

          <div className="flex items-center shrink-0">
            <Link
              href="/console"
              className="h-9 px-4 bg-blue-700 hover:bg-blue-800 text-white text-xs sm:text-sm font-medium rounded-lg transition-colors inline-flex items-center justify-center whitespace-nowrap shrink-0"
            >
              Host Console
            </Link>
          </div>
        </div>
      </header>

      <main className="flex-1 w-full max-w-6xl mx-auto px-5 sm:px-6 lg:px-8 py-8">{content}</main>

      <footer className="border-t border-slate-200 bg-white py-6">
        <div className="max-w-6xl mx-auto px-5 sm:px-6 lg:px-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs text-slate-500">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-display font-bold text-slate-900">PapiHost</span>
            <span aria-hidden="true">·</span>
            <span>Website &amp; WebApp Scaling Reference (1 to 1,000+ Pages)</span>
          </div>
          <div className="flex flex-wrap items-center gap-5">
            <Link href="/" className="hover:text-slate-900 hover:underline underline-offset-4">
              Home
            </Link>
            <Link
              href="/forms-builder"
              className="hover:text-slate-900 hover:underline underline-offset-4"
            >
              Forms Builder
            </Link>
            <Link
              href="/config-tool"
              className="hover:text-slate-900 hover:underline underline-offset-4"
            >
              Config Tool
            </Link>
            <Link
              href="/console"
              className="hover:text-slate-900 hover:underline underline-offset-4"
            >
              Host Console
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
