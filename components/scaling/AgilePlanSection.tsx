'use client';

import React, { useMemo, useState, useSyncExternalStore } from 'react';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ListChecks,
  RotateCcw,
  Search,
  Sparkles,
  Terminal,
} from 'lucide-react';
import {
  AGILE_SPRINTS,
  AGILE_TRACK_LABELS,
  AI_STUDIO_PLAYBOOK_RULES,
  ALL_AGILE_STEPS,
  buildFullAgilePlanMarkdown,
  buildStepPromptMarkdown,
  computePlanProgress,
  filterAgileSteps,
  type AgileSprintId,
  type AgileStep,
  type AgileStepTrack,
} from '@/lib/agileImplementationPlan';

const STORAGE_KEY = 'papihost_agile_plan_done_v2';
const STORAGE_CHANGE_EVENT = 'papihost-agile-plan-storage-change';
const VALID_STEP_IDS = new Set(ALL_AGILE_STEPS.map((s) => s.id));
const DEFAULT_COMPLETED_JSON = JSON.stringify(ALL_AGILE_STEPS.map((s) => s.id));

function subscribeCompletedStore(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => callback();
  window.addEventListener('storage', handler);
  window.addEventListener(STORAGE_CHANGE_EVENT, handler);
  return () => {
    window.removeEventListener('storage', handler);
    window.removeEventListener(STORAGE_CHANGE_EVENT, handler);
  };
}

function getCompletedRawSnapshot(): string {
  if (typeof window === 'undefined') return DEFAULT_COMPLETED_JSON;
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? DEFAULT_COMPLETED_JSON;
  } catch {
    return DEFAULT_COMPLETED_JSON;
  }
}

function getCompletedServerSnapshot(): string {
  return DEFAULT_COMPLETED_JSON;
}

function writeCompletedStepIds(nextIds: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(nextIds));
    window.dispatchEvent(new Event(STORAGE_CHANGE_EVENT));
  } catch {
    // Ignore storage quota errors
  }
}

interface AgilePlanSectionProps {
  onInspectPlugin: (slug: string) => void;
  highlightedStepId?: string | null;
}

const PRIORITY_TEXT_CLASS: Record<AgileStep['priority'], string> = {
  P0: 'text-rose-700',
  P1: 'text-amber-700',
  P2: 'text-slate-600',
};

const TRACK_TEXT_CLASS: Record<AgileStepTrack, string> = {
  plugin: 'text-blue-700',
  core_php: 'text-indigo-700',
  samples_qa: 'text-emerald-700',
};

export default function AgilePlanSection({
  onInspectPlugin,
  highlightedStepId = null,
}: AgilePlanSectionProps) {
  const completedRaw = useSyncExternalStore(
    subscribeCompletedStore,
    getCompletedRawSnapshot,
    getCompletedServerSnapshot
  );

  const completedIds = useMemo<string[]>(() => {
    try {
      const parsed = JSON.parse(completedRaw);
      if (Array.isArray(parsed)) {
        return parsed.filter((id): id is string => typeof id === 'string' && VALID_STEP_IDS.has(id));
      }
    } catch {
      // Ignore malformed storage values
    }
    return [];
  }, [completedRaw]);

  // Filter controls
  const [sprintFilter, setSprintFilter] = useState<AgileSprintId | 'all'>('all');
  const [trackFilter, setTrackFilter] = useState<AgileStepTrack | 'all'>('all');
  const [priorityFilter, setPriorityFilter] = useState<'P0' | 'P1' | 'P2' | 'all'>('all');
  const [query, setQuery] = useState('');

  // Disclosure & copy feedback
  const [expandedStepIds, setExpandedStepIds] = useState<string[]>(() =>
    highlightedStepId ? [highlightedStepId] : ['S1.1']
  );
  const [showPlaybook, setShowPlaybook] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const completedSet = useMemo(() => new Set(completedIds), [completedIds]);
  const progress = useMemo(() => computePlanProgress(completedIds), [completedIds]);

  const filteredSteps = useMemo(
    () =>
      filterAgileSteps({
        sprintId: sprintFilter,
        track: trackFilter,
        priority: priorityFilter,
        query,
      }),
    [sprintFilter, trackFilter, priorityFilter, query]
  );

  const visibleSprints = useMemo(() => {
    const allowedIds = new Set(filteredSteps.map((s) => s.id));
    return AGILE_SPRINTS.map((sprint) => ({
      ...sprint,
      steps: sprint.steps.filter((step) => allowedIds.has(step.id)),
    })).filter((sprint) => sprint.steps.length > 0);
  }, [filteredSteps]);

  const hasActiveFilters =
    sprintFilter !== 'all' ||
    trackFilter !== 'all' ||
    priorityFilter !== 'all' ||
    query.trim() !== '';

  function resetFilters() {
    setSprintFilter('all');
    setTrackFilter('all');
    setPriorityFilter('all');
    setQuery('');
  }

  function toggleStepCompleted(stepId: string) {
    const next = completedIds.includes(stepId)
      ? completedIds.filter((id) => id !== stepId)
      : [...completedIds, stepId];
    writeCompletedStepIds(next);
  }

  function toggleSprintCompleted(sprintId: AgileSprintId) {
    const sprint = AGILE_SPRINTS.find((s) => s.id === sprintId);
    if (!sprint) return;
    const sprintStepIds = sprint.steps.map((s) => s.id);
    const allDone = sprintStepIds.every((id) => completedSet.has(id));
    const next = new Set(completedIds);
    if (allDone) {
      for (const id of sprintStepIds) next.delete(id);
    } else {
      for (const id of sprintStepIds) next.add(id);
    }
    writeCompletedStepIds(Array.from(next));
  }

  function resetProgress() {
    writeCompletedStepIds([]);
  }

  function toggleExpandStep(stepId: string) {
    setExpandedStepIds((prev) =>
      prev.includes(stepId) ? prev.filter((id) => id !== stepId) : [...prev, stepId]
    );
  }

  async function handleCopyText(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      // Clipboard API may be restricted in headless contexts; still provide visual feedback
    }
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1800);
  }

  function handleDownloadFullPlan() {
    const md = buildFullAgilePlanMarkdown();
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'AGILE_IMPLEMENTATION_PLAN.md';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-5">
      {/* Execution Overview & Live Projected Readiness */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div className="space-y-1.5 max-w-3xl">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span className="font-mono font-semibold text-blue-700">5 Sprints · 15 Atomic Turns</span>
              <span aria-hidden="true">·</span>
              <span>Google AI Studio Build Workflow</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">docs/scaling-use-cases/AGILE_IMPLEMENTATION_PLAN.md</span>
            </div>
            <h2 className="font-display text-lg font-bold text-slate-900">
              Agile Implementation Plan Optimized for Google AI Studio
            </h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              Each step is scoped to one single-turn AI Studio prompt (4–6 files) with exact target
              paths, Definition of Done checks, and test commands. Check off completed steps below
              to simulate readiness climbing from 80%/68%/57%/56% to 100% across every scale tier.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {completedIds.length > 0 && (
              <button
                type="button"
                onClick={resetProgress}
                className="h-9 px-3 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset Progress</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleDownloadFullPlan}
              className="h-9 px-3.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download Plan MD</span>
            </button>
          </div>
        </div>

        {/* Live Progress & Projected Readiness Strip */}
        <div
          aria-label="Agile execution progress and projected readiness"
          className="grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-slate-200"
        >
          <div className="lg:col-span-5 p-5 grid grid-cols-3 gap-4">
            <div>
              <div className="text-xs text-slate-500">Steps Done</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-900">
                {progress.completedSteps}/{progress.totalSteps}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500">
                {progress.completionPercent}% complete
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Plugins Built</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-blue-700">
                {progress.unlockedPluginSlugs.length}/{progress.totalMissingPlugins}
              </div>
              <div className="text-[11px] text-slate-500">Missing specs</div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Core PHP Gaps</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-indigo-700">
                {progress.resolvedCoreGapIds.length}/{progress.totalCoreGaps}
              </div>
              <div className="text-[11px] text-slate-500">Runtime hooks</div>
            </div>
          </div>

          <div className="lg:col-span-7 p-5 bg-slate-50/60">
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <span className="text-xs font-semibold text-slate-900">
                Projected Tier Readiness (Check steps below to update)
              </span>
              <span className="text-[11px] font-mono tabular-nums text-slate-500">
                {progress.remainingSteps} AI Studio turns remaining
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {progress.projectedTiers.map((tier) => {
                const improved = tier.projectedPercent > tier.baselinePercent;
                return (
                  <div
                    key={tier.tierId}
                    className="bg-white border border-slate-200 rounded-lg px-3 py-2"
                  >
                    <div className="flex items-baseline justify-between gap-1 text-xs">
                      <span className="font-medium text-slate-700">{tier.pageCountLabel}</span>
                      <span
                        className={`font-mono font-semibold tabular-nums ${
                          tier.projectedPercent === 100
                            ? 'text-emerald-700'
                            : improved
                              ? 'text-blue-700'
                              : 'text-slate-900'
                        }`}
                      >
                        {tier.projectedPercent}%
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${
                          tier.projectedPercent === 100
                            ? 'bg-emerald-600'
                            : improved
                              ? 'bg-blue-600'
                              : 'bg-slate-400'
                        }`}
                        style={{ width: `${tier.projectedPercent}%` }}
                      />
                    </div>
                    <div className="mt-1 text-[10px] font-mono tabular-nums text-slate-500">
                      {improved
                        ? `Base ${tier.baselinePercent}% (+${tier.projectedPercent - tier.baselinePercent}%)`
                        : `Base ${tier.baselinePercent}%`}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Collapsible AI Studio Prompting Protocol */}
        <div className="border-t border-slate-200 px-6 py-3 bg-white">
          <button
            type="button"
            aria-expanded={showPlaybook}
            onClick={() => setShowPlaybook((prev) => !prev)}
            className="w-full flex items-center justify-between gap-3 text-left text-xs font-semibold text-slate-800 hover:text-blue-700 transition-colors"
          >
            <span className="inline-flex items-center gap-2">
              <Sparkles className="w-3.5 h-3.5 text-blue-600 shrink-0" />
              <span>Google AI Studio Prompting &amp; Verification Protocol (5 Rules)</span>
            </span>
            {showPlaybook ? (
              <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" />
            ) : (
              <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
            )}
          </button>

          {showPlaybook && (
            <ol className="mt-3 pt-3 border-t border-slate-100 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
              {AI_STUDIO_PLAYBOOK_RULES.map((rule, idx) => (
                <li
                  key={rule.id}
                  className="p-3 bg-slate-50/80 border border-slate-200/80 rounded-lg space-y-1"
                >
                  <div className="font-mono text-[11px] font-semibold text-blue-700">
                    0{idx + 1} · {rule.title}
                  </div>
                  <p className="text-slate-600 leading-relaxed">{rule.detail}</p>
                </li>
              ))}
            </ol>
          )}
        </div>
      </section>

      {/* Filter Bar */}
      <section className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-5">
            <label
              htmlFor="agile-step-search"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Search steps, plugins, PHP hooks, or target files
            </label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="agile-step-search"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="e.g. S2.1, FTS5, sitemap, auth, storage_sqlite..."
                className="w-full h-9 pl-8 pr-3 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
              />
            </div>
          </div>

          <div className="md:col-span-3">
            <label
              htmlFor="agile-track-select"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Track
            </label>
            <select
              id="agile-track-select"
              value={trackFilter}
              onChange={(e) => setTrackFilter(e.target.value as AgileStepTrack | 'all')}
              className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
            >
              <option value="all">All Tracks</option>
              <option value="plugin">Plugin Slice (11)</option>
              <option value="core_php">Core PHP Runtime (3)</option>
              <option value="samples_qa">Samples &amp; Scale QA (1)</option>
            </select>
          </div>

          <div className="md:col-span-2">
            <label
              htmlFor="agile-priority-select"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Priority
            </label>
            <select
              id="agile-priority-select"
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value as 'P0' | 'P1' | 'P2' | 'all')}
              className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
            >
              <option value="all">All Priorities</option>
              <option value="P0">P0 Critical</option>
              <option value="P1">P1 High</option>
              <option value="P2">P2 Growth</option>
            </select>
          </div>

          <div className="md:col-span-2 flex items-center justify-between md:justify-end gap-2">
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {filteredSteps.length} / {ALL_AGILE_STEPS.length} steps
            </span>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="h-9 px-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-medium rounded-lg inline-flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset</span>
              </button>
            )}
          </div>
        </div>

        <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center gap-2">
          <span className="text-xs text-slate-500">Sprint:</span>
          <div className="inline-flex flex-wrap items-center gap-1 p-0.5 bg-slate-100 rounded-lg">
            {(
              [
                { id: 'all', label: 'All Sprints' },
                { id: 'sprint-1', label: 'Sprint 1 · Quick Wins' },
                { id: 'sprint-2', label: 'Sprint 2 · Core PHP' },
                { id: 'sprint-3', label: 'Sprint 3 · P0 Scale' },
                { id: 'sprint-4', label: 'Sprint 4 · Auth & Commerce' },
                { id: 'sprint-5', label: 'Sprint 5 · Community & QA' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setSprintFilter(item.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  sprintFilter === item.id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Filtered Sprint Backlogs */}
      {visibleSprints.length === 0 ? (
        <section className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
          <p className="text-sm font-medium text-slate-900">
            No agile steps match your current filters.
          </p>
          <p className="text-xs text-slate-500">
            Reset the sprint, track, or keyword filters to view all 15 steps.
          </p>
          <button
            type="button"
            onClick={resetFilters}
            className="h-9 px-4 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-lg transition-colors"
          >
            Reset Filters
          </button>
        </section>
      ) : (
        <div className="space-y-5">
          {visibleSprints.map((sprint) => {
            const fullSprint = AGILE_SPRINTS.find((s) => s.id === sprint.id) ?? sprint;
            const sprintDoneCount = fullSprint.steps.filter((s) => completedSet.has(s.id)).length;
            const allSprintDone = sprintDoneCount === fullSprint.steps.length;

            return (
              <section
                key={sprint.id}
                className="bg-white border border-slate-200 rounded-xl overflow-hidden"
              >
                {/* Sprint Header */}
                <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-display text-sm font-bold text-slate-900">
                        {sprint.name}
                      </span>
                      <span aria-hidden="true" className="text-slate-300">
                        ·
                      </span>
                      <span className="font-mono tabular-nums text-slate-500">
                        {sprintDoneCount}/{fullSprint.steps.length} done
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 leading-relaxed max-w-3xl">
                      {sprint.goal}
                    </p>
                    <p className="text-xs text-slate-500">
                      <span className="font-medium text-slate-700">Outcome: </span>
                      {sprint.targetOutcome}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => toggleSprintCompleted(sprint.id)}
                    className={`h-8 px-3 text-xs font-medium rounded-lg border transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                      allSprintDone
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                        : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{allSprintDone ? 'Sprint Completed' : 'Mark Sprint Done'}</span>
                  </button>
                </div>

                {/* Atomic Step Rows */}
                <div className="divide-y divide-slate-200">
                  {sprint.steps.map((step) => {
                    const isDone = completedSet.has(step.id);
                    const isExpanded = expandedStepIds.includes(step.id);
                    const isHighlighted = highlightedStepId === step.id;
                    const unmetDeps = step.dependsOn.filter((dep) => !completedSet.has(dep));

                    return (
                      <article
                        key={step.id}
                        className={`p-5 space-y-3 transition-colors ${
                          isHighlighted ? 'bg-blue-50/40' : isDone ? 'bg-slate-50/50' : 'bg-white'
                        }`}
                      >
                        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
                          <div className="flex items-start gap-3 min-w-0">
                            <input
                              id={`step-check-${step.id}`}
                              type="checkbox"
                              checked={isDone}
                              onChange={() => toggleStepCompleted(step.id)}
                              aria-label={`Mark step ${step.id} complete`}
                              className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600 shrink-0 cursor-pointer"
                            />
                            <div className="space-y-1 min-w-0">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                                <span className="font-mono font-semibold text-slate-900">
                                  {step.id}
                                </span>
                                <span aria-hidden="true" className="text-slate-300">
                                  ·
                                </span>
                                <span
                                  className={`font-mono font-semibold ${PRIORITY_TEXT_CLASS[step.priority]}`}
                                >
                                  {step.priority}
                                </span>
                                <span aria-hidden="true" className="text-slate-300">
                                  ·
                                </span>
                                <span className={`font-medium ${TRACK_TEXT_CLASS[step.track]}`}>
                                  {AGILE_TRACK_LABELS[step.track]}
                                </span>
                                <span aria-hidden="true" className="text-slate-300">
                                  ·
                                </span>
                                <span className="font-mono tabular-nums text-slate-500">
                                  {step.turnBudget} (~{step.estimatedFiles} files)
                                </span>
                                {step.dependsOn.length > 0 && (
                                  <>
                                    <span aria-hidden="true" className="text-slate-300">
                                      ·
                                    </span>
                                    <span
                                      className={`font-mono ${
                                        unmetDeps.length > 0 ? 'text-amber-700' : 'text-emerald-700'
                                      }`}
                                    >
                                      Depends on: {step.dependsOn.join(', ')}
                                    </span>
                                  </>
                                )}
                              </div>

                              <label
                                htmlFor={`step-check-${step.id}`}
                                className={`block font-display text-sm sm:text-base font-semibold cursor-pointer ${
                                  isDone ? 'text-slate-500 line-through' : 'text-slate-900'
                                }`}
                              >
                                {step.title}
                              </label>
                              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                                {step.summary}
                              </p>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0 pl-7 lg:pl-0">
                            <button
                              type="button"
                              onClick={() =>
                                void handleCopyText(`prompt-${step.id}`, step.aiStudioPrompt)
                              }
                              className="h-8 px-3 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                            >
                              {copiedKey === `prompt-${step.id}` ? (
                                <Check className="w-3.5 h-3.5 text-emerald-400" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                              <span>
                                {copiedKey === `prompt-${step.id}`
                                  ? 'Copied Prompt'
                                  : 'Copy AI Studio Prompt'}
                              </span>
                            </button>

                            <button
                              type="button"
                              aria-expanded={isExpanded}
                              onClick={() => toggleExpandStep(step.id)}
                              className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                            >
                              <span>{isExpanded ? 'Hide Details' : 'Prompt & DoD'}</span>
                              {isExpanded ? (
                                <ChevronUp className="w-3.5 h-3.5" />
                              ) : (
                                <ChevronDown className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>

                        {/* Cross-links for plugins & target files */}
                        <div className="pl-7 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-slate-500">
                            {step.targetFiles.map((file) => (
                              <span key={file}>{file}</span>
                            ))}
                          </div>

                          {step.deliversPluginSlugs.length > 0 && (
                            <div className="flex flex-wrap items-center gap-3 shrink-0">
                              {step.deliversPluginSlugs.map((slug) => (
                                <button
                                  key={slug}
                                  type="button"
                                  onClick={() => onInspectPlugin(slug)}
                                  className="font-mono font-medium text-blue-700 hover:text-blue-800 hover:underline underline-offset-4 inline-flex items-center gap-1 whitespace-nowrap"
                                >
                                  <span>Inspect blueprint: {slug}</span>
                                  <ArrowRight className="w-3 h-3" />
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* Expanded Definition of Done + Verification Command + AI Studio Prompt */}
                        {isExpanded && (
                          <div className="ml-7 pt-3 border-t border-slate-200 space-y-4">
                            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 text-xs">
                              <div className="lg:col-span-7 space-y-1.5">
                                <div className="font-semibold text-slate-900 inline-flex items-center gap-1.5">
                                  <ListChecks className="w-3.5 h-3.5 text-blue-600" />
                                  <span>Definition of Done</span>
                                </div>
                                <ul className="space-y-1.5 text-slate-600">
                                  {step.acceptanceCriteria.map((criterion) => (
                                    <li key={criterion} className="leading-relaxed">
                                      · {criterion}
                                    </li>
                                  ))}
                                </ul>
                              </div>

                              <div className="lg:col-span-5 space-y-2">
                                <div className="font-semibold text-slate-900 inline-flex items-center gap-1.5">
                                  <Terminal className="w-3.5 h-3.5 text-blue-600" />
                                  <span>Verification Gate</span>
                                </div>
                                <div className="p-2.5 bg-slate-100 border border-slate-200 rounded-lg font-mono text-[11px] text-slate-800 break-all">
                                  {step.verificationCommand}
                                </div>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleCopyText(
                                      `step-md-${step.id}`,
                                      buildStepPromptMarkdown(step)
                                    )
                                  }
                                  className="h-7 px-2.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-[11px] font-medium rounded-md inline-flex items-center gap-1.5"
                                >
                                  {copiedKey === `step-md-${step.id}` ? (
                                    <Check className="w-3 h-3 text-emerald-700" />
                                  ) : (
                                    <Copy className="w-3 h-3" />
                                  )}
                                  <span>
                                    {copiedKey === `step-md-${step.id}`
                                      ? 'Copied Step Spec'
                                      : 'Copy Full Step Markdown'}
                                  </span>
                                </button>
                              </div>
                            </div>

                            <div className="rounded-lg border border-slate-200 overflow-hidden">
                              <div className="px-3.5 py-2 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-2 text-[11px]">
                                <span className="font-mono font-medium text-slate-200">
                                  Ready-to-Paste Google AI Studio Prompt ({step.id})
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleCopyText(`code-prompt-${step.id}`, step.aiStudioPrompt)
                                  }
                                  className="text-slate-300 hover:text-white inline-flex items-center gap-1 font-medium"
                                >
                                  {copiedKey === `code-prompt-${step.id}` ? (
                                    <Check className="w-3 h-3 text-emerald-400" />
                                  ) : (
                                    <Copy className="w-3 h-3" />
                                  )}
                                  <span>
                                    {copiedKey === `code-prompt-${step.id}` ? 'Copied' : 'Copy'}
                                  </span>
                                </button>
                              </div>
                              <pre className="p-3.5 bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed whitespace-pre-wrap overflow-x-auto">
                                <code>{step.aiStudioPrompt}</code>
                              </pre>
                            </div>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
