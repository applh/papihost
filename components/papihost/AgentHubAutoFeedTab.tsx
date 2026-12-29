'use client';

import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  FileCode2,
  Send,
  ShieldCheck,
  Sparkles,
  Webhook,
} from 'lucide-react';
import {
  buildAiStudioPromptSnippet,
  buildGitHubActionYaml,
  buildWebhookCronSnippet,
  DEFAULT_MCP_URL,
  normalizeAutoFeedConfig,
  SAMPLE_AUTOFEED_NOTES,
  type AutoFeedSchedule,
  type NormalizedAutoFeedCandidate,
} from '@/lib/hubAutoFeed';
import type { HostItem } from './types';

type TemplatePreset = 'aistudio' | 'github' | 'webhook';

interface AgentHubAutoFeedTabProps {
  token: string;
  activeHost: HostItem | null;
  targetScope: 'control_plane' | 'php_host';
  onPublished: (slug?: string) => Promise<void> | void;
  onOpenStandard: (slug: string) => void;
}

interface AutoFeedApiResponse {
  ok: boolean;
  error?: string;
  dry_run?: boolean;
  published?: boolean;
  target?: 'control_plane' | 'php_host';
  host_id?: string | null;
  candidate?: NormalizedAutoFeedCandidate;
}

function deriveHostMcpUrl(endpointUrl?: string): string {
  if (!endpointUrl) return DEFAULT_MCP_URL;
  try {
    const parsed = new URL(endpointUrl);
    return `${parsed.origin}/mcp`;
  } catch {
    return `${endpointUrl.replace(/\/+$/, '').replace(/\/api$/i, '')}/mcp`;
  }
}

export default function AgentHubAutoFeedTab({
  token,
  activeHost,
  targetScope,
  onPublished,
  onOpenStandard,
}: AgentHubAutoFeedTabProps) {
  const defaultMcpUrl = deriveHostMcpUrl(activeHost?.endpointUrl);

  const [customMcpUrl, setCustomMcpUrl] = useState<string | null>(null);
  const [projectName, setProjectName] = useState('applh-site');
  const [schedule, setSchedule] = useState<AutoFeedSchedule>('weekly');
  const [preset, setPreset] = useState<TemplatePreset>('aistudio');
  const [appOrigin] = useState(() =>
    typeof window !== 'undefined' && window.location.origin
      ? window.location.origin
      : 'https://your-papihost-console.run.app'
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [rawNotes, setRawNotes] = useState('');
  const [busyMode, setBusyMode] = useState<'dry' | 'publish' | 'commit' | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<AutoFeedApiResponse | null>(null);

  const mcpUrl = customMcpUrl ?? defaultMcpUrl;
  const activeHostId = targetScope === 'php_host' && activeHost?.id ? activeHost.id : undefined;

  const templateConfig = useMemo(
    () =>
      normalizeAutoFeedConfig({
        mcpUrl,
        autofeedUrl: `${appOrigin.replace(/\/+$/, '')}/api/hub/autofeed`,
        projectName,
        schedule,
        hostId: activeHostId,
      }),
    [mcpUrl, appOrigin, projectName, schedule, activeHostId]
  );

  const templateText = useMemo(() => {
    if (preset === 'aistudio') return buildAiStudioPromptSnippet(templateConfig);
    if (preset === 'github') return buildGitHubActionYaml(templateConfig);
    return buildWebhookCronSnippet(templateConfig);
  }, [preset, templateConfig]);

  async function handleCopy(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((curr) => (curr === key ? null : curr));
      }, 1800);
    } catch {
      setFormError('Clipboard copy failed in this browser context. Select and copy the snippet manually.');
    }
  }

  async function runGeminiDistill(dryRun: boolean) {
    setFormError(null);
    setNotice(null);

    const trimmedNotes = rawNotes.trim();
    if (trimmedNotes.length < 15) {
      setFormError('Enter at least 15 characters of session notes, bug fixes, or commit messages first.');
      return;
    }

    setBusyMode(dryRun ? 'dry' : 'publish');
    try {
      const res = await fetch('/api/hub/autofeed', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          projectName: templateConfig.projectName,
          rawNotes: trimmedNotes,
          dryRun,
          hostId: activeHostId,
        }),
      });
      const data = (await res.json()) as AutoFeedApiResponse;
      if (!res.ok || !data.ok) {
        setLastResult(data.candidate ? data : null);
        setFormError(data.error || 'Gemini Auto-Feed request failed.');
        return;
      }

      setLastResult(data);
      if (data.published && data.candidate?.standard) {
        setNotice(
          `Published "${data.candidate.standard.title}" as a community draft (${data.candidate.mode}).`
        );
        await onPublished(data.candidate.standard.slug);
      } else if (data.candidate && !data.candidate.should_publish) {
        setNotice(`Quality gate skipped publishing: ${data.candidate.skip_reason}`);
      } else {
        setNotice('Dry-run preview ready. Review below and click Publish Previewed Draft to save.');
      }
    } catch {
      setFormError('Network error while contacting /api/hub/autofeed.');
    } finally {
      setBusyMode(null);
    }
  }

  async function handlePublishPreviewedCandidate() {
    const candidate = lastResult?.candidate;
    if (!candidate?.should_publish || !candidate.standard) return;

    setFormError(null);
    setNotice(null);
    setBusyMode('commit');
    try {
      const res = await fetch('/api/hub/standards', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          ...(activeHostId ? { hostId: activeHostId } : {}),
          slug: candidate.standard.slug,
          title: candidate.standard.title,
          category: candidate.standard.category,
          severity: candidate.standard.severity,
          tags: candidate.standard.tags,
          summary: candidate.standard.summary,
          content_markdown: candidate.standard.content_markdown,
          examples_markdown: candidate.standard.examples_markdown || undefined,
          anti_patterns_markdown: candidate.standard.anti_patterns_markdown || undefined,
          author_project: candidate.standard.author_project,
          expected_version: candidate.expected_version,
          change_note: candidate.standard.change_note,
          dry_run: false,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setFormError(data.error || 'Failed to publish previewed draft.');
        return;
      }

      setLastResult((prev) => (prev ? { ...prev, dry_run: false, published: true } : prev));
      setNotice(`Published "${candidate.standard.title}" to the Knowledge Base.`);
      await onPublished(candidate.standard.slug);
    } catch {
      setFormError('Network error while publishing standard.');
    } finally {
      setBusyMode(null);
    }
  }

  const candidate = lastResult?.candidate;

  return (
    <div className="space-y-6">
      {/* Concise 2-path overview */}
      <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-slate-900">
            Simple Auto-Feed for <span className="font-mono text-blue-700">{templateConfig.mcpUrl}</span>
          </h3>
          <p className="text-xs text-slate-600 max-w-3xl">
            Let Gemini distill raw commits or session notes into deduplicated, secret-scanned{' '}
            <span className="font-medium text-slate-800">community</span> drafts via{' '}
            <code className="whitespace-nowrap rounded bg-white border border-slate-200 px-1.5 py-0.5 font-mono text-[11px] text-slate-800">
              POST /api/hub/autofeed
            </code>
            , or paste one prompt/workflow below so every project feeds your hub automatically.
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-600 shrink-0">
          <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>Lands as community draft until verified</span>
        </div>
      </div>

      {/* SECTION 1: INSTANT GEMINI DISTILLER */}
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-blue-600" />
            <h4 className="text-sm font-semibold text-slate-900">
              1. Distill &amp; Feed Now (Built-in Gemini Endpoint)
            </h4>
          </div>
          <button
            type="button"
            onClick={() => {
              setRawNotes(SAMPLE_AUTOFEED_NOTES);
              setFormError(null);
            }}
            className="text-xs font-medium text-blue-700 hover:text-blue-800 hover:underline"
          >
            Load sample notes
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label
                htmlFor="autofeed-project-name"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Project Name
              </label>
              <input
                id="autofeed-project-name"
                type="text"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder="applh-site"
                className="w-full h-9 px-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
              />
            </div>

            <div className="md:col-span-2">
              <label
                htmlFor="autofeed-mcp-url"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Target MCP Endpoint
              </label>
              <input
                id="autofeed-mcp-url"
                type="url"
                value={mcpUrl}
                onChange={(e) => setCustomMcpUrl(e.target.value)}
                placeholder="https://applh.com/mcp"
                className="w-full h-9 px-3 text-sm font-mono bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="autofeed-raw-notes"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Raw Engineering Notes, Bug Fixes, or Recent Git Log
            </label>
            <textarea
              id="autofeed-raw-notes"
              rows={5}
              value={rawNotes}
              onChange={(e) => setRawNotes(e.target.value)}
              placeholder="Paste commit summaries, production fixes, or AI Studio session learnings. Gemini checks existing standards, skips routine noise, strips secrets, and formats a clean standard..."
              className="w-full p-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
            />
          </div>

          {formError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600 mt-0.5" />
              <span>{formError}</span>
            </div>
          )}

          {notice && (
            <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 mt-0.5" />
              <span>{notice}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span className="text-xs text-slate-500">
              Target:{' '}
              <strong className="text-slate-700">
                {activeHostId ? `Live PHP Host (${activeHost?.name || activeHostId})` : 'Control Plane Hub'}
              </strong>
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busyMode !== null}
                onClick={() => void runGeminiDistill(true)}
                className="h-9 px-3.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                <Sparkles className="w-3.5 h-3.5 text-blue-600" />
                {busyMode === 'dry' ? 'Distilling Preview...' : 'Preview with Gemini (Dry Run)'}
              </button>
              <button
                type="button"
                disabled={busyMode !== null}
                onClick={() => void runGeminiDistill(false)}
                className="h-9 px-4 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5" />
                {busyMode === 'publish' ? 'Distilling & Publishing...' : 'Distill & Publish Draft'}
              </button>
            </div>
          </div>

          {candidate && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span
                    className={`font-semibold uppercase tracking-wide ${
                      candidate.mode === 'skip'
                        ? 'text-slate-600'
                        : candidate.mode === 'update'
                          ? 'text-amber-700'
                          : 'text-emerald-700'
                    }`}
                  >
                    {candidate.mode === 'create'
                      ? 'New Standard'
                      : candidate.mode === 'update'
                        ? `Update Existing (v${candidate.expected_version} → v${(candidate.expected_version || 1) + 1})`
                        : 'Skipped by Quality Gate'}
                  </span>
                  {candidate.standard && (
                    <>
                      <span className="text-slate-300">•</span>
                      <span className="font-mono text-slate-600">{candidate.standard.slug}</span>
                      <span className="text-slate-300">•</span>
                      <span className="uppercase text-slate-700 font-medium">
                        {candidate.standard.severity} / {candidate.standard.category}
                      </span>
                    </>
                  )}
                </div>

                {candidate.standard && (
                  <span
                    className={`text-xs font-medium ${
                      candidate.secret_findings.length === 0 ? 'text-emerald-700' : 'text-rose-700'
                    }`}
                  >
                    {candidate.secret_findings.length === 0
                      ? 'Secret scan passed'
                      : `${candidate.secret_findings.length} secret finding(s)`}
                  </span>
                )}
              </div>

              {candidate.standard ? (
                <div className="space-y-2.5 text-sm">
                  <h5 className="font-semibold text-slate-900">{candidate.standard.title}</h5>
                  <p className="text-xs text-slate-600">{candidate.standard.summary}</p>
                  <pre className="max-h-56 overflow-auto rounded-lg border border-slate-200 bg-white p-3 text-xs text-slate-800 whitespace-pre-wrap font-mono leading-relaxed">
                    {candidate.standard.content_markdown}
                  </pre>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <span className="text-xs text-slate-500">
                      Tags: {candidate.standard.tags.join(', ')}
                    </span>
                    <div className="flex items-center gap-2">
                      {lastResult?.published ? (
                        <button
                          type="button"
                          onClick={() => onOpenStandard(candidate.standard!.slug)}
                          className="h-8 px-3 text-xs font-medium text-blue-700 bg-white border border-blue-200 rounded-lg hover:bg-blue-50"
                        >
                          View in Standards
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={busyMode !== null || candidate.secret_findings.length > 0}
                          onClick={() => void handlePublishPreviewedCandidate()}
                          className="h-8 px-3.5 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg disabled:opacity-50"
                        >
                          {busyMode === 'commit' ? 'Publishing...' : 'Publish Previewed Draft'}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-slate-600">{candidate.skip_reason}</p>
              )}
            </div>
          )}
        </div>
      </section>

      {/* SECTION 2: COPY-PASTE REGULAR AUTOMATION */}
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-blue-600" />
            <h4 className="text-sm font-semibold text-slate-900">
              2. Copy-Paste Regular Automation
            </h4>
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="autofeed-schedule" className="text-xs text-slate-600">
              Schedule
            </label>
            <select
              id="autofeed-schedule"
              value={schedule}
              onChange={(e) => setSchedule(e.target.value as AutoFeedSchedule)}
              className="h-8 px-2.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-800"
            >
              <option value="weekly">Weekly (Mon 07:00 UTC)</option>
              <option value="daily">Daily (03:00 UTC)</option>
              <option value="on_push">On Push to main</option>
            </select>
          </div>
        </div>

        <div className="p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex flex-wrap rounded-lg border border-slate-200 bg-slate-50 p-1 gap-1">
              {(
                [
                  { id: 'aistudio', label: 'Google AI Studio Prompt', icon: Bot },
                  { id: 'github', label: 'GitHub Action (Cron)', icon: FileCode2 },
                  { id: 'webhook', label: 'Webhook / Cron', icon: Webhook },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = preset === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setPreset(item.id)}
                    className={`h-8 px-3 rounded-md text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                      active
                        ? 'bg-white text-slate-900 shadow-xs border border-slate-200'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => void handleCopy(templateText, preset)}
              className="h-8 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1.5"
            >
              {copiedKey === preset ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy Snippet</span>
                </>
              )}
            </button>
          </div>

          <pre
            className={`max-h-96 overflow-auto rounded-lg border border-slate-200 bg-slate-900 p-4 font-mono text-xs leading-5 text-slate-100 ${
              preset === 'aistudio' ? 'whitespace-pre-wrap break-words' : ''
            }`}
          >
            <code>{templateText}</code>
          </pre>

          <p className="text-xs text-slate-600">
            {preset === 'aistudio' && (
              <>
                <strong>Fastest setup:</strong> Paste this block into each Google AI Studio project&apos;s instructions (or{' '}
                <code className="font-mono text-slate-800">AGENTS.md</code>) and add a member-scoped{' '}
                <code className="font-mono text-slate-800">PAPIHOST_MCP_TOKEN</code> under Settings → Secrets.
              </>
            )}
            {preset === 'github' && (
              <>
                <strong>Zero-maintenance cadence:</strong> Drop this file into{' '}
                <code className="font-mono text-slate-800">.github/workflows/sync-applh-kb.yml</code> and add{' '}
                <code className="font-mono text-slate-800">PAPIHOST_MCP_TOKEN</code> in GitHub repo secrets. Your recent commits are distilled automatically on schedule.
              </>
            )}
            {preset === 'webhook' && (
              <>
                <strong>Works with any scheduler:</strong> Reuse any member-scoped MCP Bearer token to call{' '}
                <code className="font-mono text-slate-800">{templateConfig.autofeedUrl}</code> from curl, Cloud Scheduler, or PapiHost&apos;s Workspaces → Schedules tab.
              </>
            )}
          </p>
        </div>
      </section>
    </div>
  );
}
