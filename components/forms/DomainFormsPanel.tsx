'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ClipboardList,
  Database,
  Download,
  ExternalLink,
  Inbox,
  Mail,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  Webhook,
  X,
  XCircle,
} from 'lucide-react';
import {
  FORM_TEMPLATES,
  buildSubmissionsExportFilename,
  getSubmissionActionResults,
  matchesSubmissionSearch,
  normalizeSubmissionRecord,
  serializeSubmissionsToCsv,
  serializeSubmissionsToJson,
  type DomainFormSpec,
  type DomainFormSubmission,
  type DomainFormSummary,
  type FormCapabilities,
  type SubmissionActionResult,
} from '@/lib/formSchema';
import type { HostItem, ManagedDomainRecord, NavSection } from '@/components/papihost/types';
import { formatShortTime } from '@/components/papihost/types';
import FormBuilderStudio from './FormBuilderStudio';

interface DomainFormsPanelProps {
  token: string;
  activeHost: HostItem | null;
  initialDomain?: string;
  onNavigate: (section: NavSection) => void;
}

type FormsSubView = 'forms' | 'builder' | 'submissions';

const SUBMISSIONS_PAGE_SIZE = 25;

function getActionBadgeTone(status: string): {
  chipClass: string;
  statusLabel: string;
  Icon: typeof CheckCircle2;
} {
  const normalized = status.toLowerCase();
  if (normalized === 'ok' || normalized === 'sent' || normalized === 'delivered') {
    return {
      chipClass: 'bg-emerald-50 border-emerald-200 text-emerald-800',
      statusLabel: normalized,
      Icon: CheckCircle2,
    };
  }
  if (normalized === 'blocked') {
    return {
      chipClass: 'bg-amber-50 border-amber-200 text-amber-800',
      statusLabel: 'blocked',
      Icon: ShieldAlert,
    };
  }
  if (normalized === 'skipped') {
    return {
      chipClass: 'bg-slate-100 border-slate-200 text-slate-700',
      statusLabel: 'skipped',
      Icon: AlertCircle,
    };
  }
  return {
    chipClass: 'bg-rose-50 border-rose-200 text-rose-800',
    statusLabel: normalized || 'failed',
    Icon: XCircle,
  };
}

function renderActionIcon(type: string) {
  if (type === 'save_db') return <Database className="w-3 h-3 shrink-0" />;
  if (type === 'send_email') return <Mail className="w-3 h-3 shrink-0" />;
  if (type === 'webhook') return <Webhook className="w-3 h-3 shrink-0" />;
  return <ClipboardList className="w-3 h-3 shrink-0" />;
}

function formatActionBadgeLabel(
  action: SubmissionActionResult,
  fallbackCollection: string
): string {
  if (action.type === 'save_db') {
    const col = action.collection || fallbackCollection;
    return col ? `save_db (${col})` : 'save_db';
  }
  if (action.type === 'send_email') {
    return action.to_alias ? `send_email -> ${action.to_alias}` : 'send_email';
  }
  if (action.type === 'webhook') {
    const target = action.webhook_alias ? `webhook -> ${action.webhook_alias}` : 'webhook';
    return action.http_status ? `${target} · HTTP ${action.http_status}` : target;
  }
  return action.type;
}

export default function DomainFormsPanel({
  token,
  activeHost,
  initialDomain,
  onNavigate,
}: DomainFormsPanelProps) {
  const [domains, setDomains] = useState<ManagedDomainRecord[]>([]);
  const [selectedDomain, setSelectedDomain] = useState<string>(initialDomain || '');
  const [capabilities, setCapabilities] = useState<FormCapabilities | null>(null);
  const [forms, setForms] = useState<DomainFormSummary[]>([]);

  const [submissions, setSubmissions] = useState<DomainFormSubmission[]>([]);
  const [submissionsTotal, setSubmissionsTotal] = useState<number>(0);
  const [submissionsFilterFormId, setSubmissionsFilterFormId] = useState<string>('');
  const [submissionsSearch, setSubmissionsSearch] = useState<string>('');
  const [loadingSubmissions, setLoadingSubmissions] = useState(false);
  const [loadingMoreSubmissions, setLoadingMoreSubmissions] = useState(false);

  const [subView, setSubView] = useState<FormsSubView>('forms');
  const [builderSpec, setBuilderSpec] = useState<DomainFormSpec | undefined>(undefined);
  const [builderKey, setBuilderKey] = useState<number>(1);

  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const proxyCall = useCallback(
    async (action: string, payload: Record<string, unknown> = {}) => {
      if (!activeHost) return { ok: false, error: 'No active PHP host selected.' };
      const res = await fetch(`/api/hosts/${encodeURIComponent(activeHost.id)}/proxy`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ action, payload }),
      });
      return res.json();
    },
    [activeHost, token]
  );

  const fetchSubmissionsPage = useCallback(
    async (
      host: string,
      options: { formId?: string; offset?: number; append?: boolean } = {}
    ) => {
      if (!host) {
        setSubmissions([]);
        setSubmissionsTotal(0);
        return;
      }

      const { formId = '', offset = 0, append = false } = options;
      if (append) {
        setLoadingMoreSubmissions(true);
      } else {
        setLoadingSubmissions(true);
      }

      try {
        const payload: Record<string, unknown> = {
          host,
          limit: SUBMISSIONS_PAGE_SIZE,
          offset,
        };
        if (formId) {
          payload.form_id = formId;
        }

        const subRes = await proxyCall('domains.forms.submissions', payload);
        if (subRes?.ok) {
          const rawList = Array.isArray(subRes.data?.submissions)
            ? (subRes.data.submissions as unknown[])
            : [];
          const normalized = rawList
            .map((item) => normalizeSubmissionRecord(item))
            .filter((item): item is DomainFormSubmission => item !== null);
          const serverTotal =
            typeof subRes.data?.total === 'number' && Number.isFinite(subRes.data.total)
              ? subRes.data.total
              : offset + normalized.length;

          if (append) {
            setSubmissions((prev) => {
              const seen = new Set(prev.map((item) => String(item.id)));
              const next = [...prev];
              for (const row of normalized) {
                const key = String(row.id);
                if (!seen.has(key)) {
                  seen.add(key);
                  next.push(row);
                }
              }
              return next;
            });
            setSubmissionsTotal((prevTotal) => Math.max(serverTotal, prevTotal));
          } else {
            setSubmissions(normalized);
            setSubmissionsTotal(Math.max(serverTotal, normalized.length));
          }
        } else {
          setError(subRes?.error || 'Could not load form submissions.');
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Network error loading submissions.');
      } finally {
        if (append) {
          setLoadingMoreSubmissions(false);
        } else {
          setLoadingSubmissions(false);
        }
      }
    },
    [proxyCall]
  );

  const loadDomainForms = useCallback(
    async (host: string, formFilterId = '') => {
      if (!host) {
        setForms([]);
        setSubmissions([]);
        setSubmissionsTotal(0);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const listRes = await proxyCall('domains.forms.list', { host });
        if (listRes?.ok) {
          setForms((listRes.data?.forms as DomainFormSummary[]) || []);
        } else {
          setError(listRes?.error || 'Could not load domain forms.');
        }

        await fetchSubmissionsPage(host, {
          formId: formFilterId,
          offset: 0,
          append: false,
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Network error loading forms.');
      } finally {
        setLoading(false);
      }
    },
    [proxyCall, fetchSubmissionsPage]
  );

  useEffect(() => {
    if (!activeHost) return;
    let cancelled = false;

    Promise.all([
      proxyCall('domains.list'),
      proxyCall('domains.forms.capabilities'),
    ])
      .then(([domRes, capRes]) => {
        if (cancelled) return;
        if (domRes?.ok) {
          const items = (domRes.data?.domains as ManagedDomainRecord[]) || [];
          setDomains(items);
          setError(null);
          const firstHost = items[0]?.host || '';
          setSelectedDomain((prev) =>
            prev && items.some((d) => d.host === prev) ? prev : firstHost
          );
        } else {
          setError(domRes?.error || 'Failed to list managed domains.');
        }

        if (capRes?.ok && capRes.data) {
          setCapabilities(capRes.data as FormCapabilities);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to connect to PHP host.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeHost, proxyCall]);

  useEffect(() => {
    if (!selectedDomain) return;
    let cancelled = false;

    Promise.all([
      proxyCall('domains.forms.list', { host: selectedDomain }),
      proxyCall('domains.forms.submissions', {
        host: selectedDomain,
        limit: SUBMISSIONS_PAGE_SIZE,
        offset: 0,
      }),
    ])
      .then(([listRes, subRes]) => {
        if (cancelled) return;
        if (listRes?.ok) {
          setForms((listRes.data?.forms as DomainFormSummary[]) || []);
          setError(null);
        } else {
          setError(listRes?.error || 'Could not load domain forms.');
        }
        if (subRes?.ok) {
          const rawList = Array.isArray(subRes.data?.submissions)
            ? (subRes.data.submissions as unknown[])
            : [];
          const normalized = rawList
            .map((item) => normalizeSubmissionRecord(item))
            .filter((item): item is DomainFormSubmission => item !== null);
          const serverTotal =
            typeof subRes.data?.total === 'number' && Number.isFinite(subRes.data.total)
              ? subRes.data.total
              : normalized.length;
          setSubmissions(normalized);
          setSubmissionsTotal(Math.max(serverTotal, normalized.length));
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Network error loading forms.');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
          setLoadingSubmissions(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [selectedDomain, proxyCall]);

  function handleSelectDomain(nextHost: string) {
    setSelectedDomain(nextHost);
    setSubmissionsFilterFormId('');
    setSubmissionsSearch('');
    setLoading(true);
    setLoadingSubmissions(true);
  }

  async function handleFilterSubmissionsByForm(nextFormId: string) {
    setSubmissionsFilterFormId(nextFormId);
    if (!selectedDomain) return;
    setError(null);
    await fetchSubmissionsPage(selectedDomain, {
      formId: nextFormId,
      offset: 0,
      append: false,
    });
  }

  async function handleLoadMoreSubmissions() {
    if (!selectedDomain || loadingMoreSubmissions) return;
    setError(null);
    await fetchSubmissionsPage(selectedDomain, {
      formId: submissionsFilterFormId,
      offset: submissions.length,
      append: true,
    });
  }

  async function handleSyncForms() {
    if (!selectedDomain) return;
    setSyncing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await proxyCall('domains.forms.sync', { host: selectedDomain });
      if (res?.ok) {
        const count = Number(
          res.data?.synced_count ??
            res.data?.discovered?.length ??
            res.data?.synced?.length ??
            res.data?.forms?.length ??
            0
        );
        setNotice(`Synced forms for ${selectedDomain} (${count} discovered).`);
        await loadDomainForms(selectedDomain, submissionsFilterFormId);
      } else {
        setError(res?.error || 'Form sync failed.');
      }
    } finally {
      setSyncing(false);
    }
  }

  async function handleEditForm(formId: string) {
    if (!selectedDomain) return;
    setError(null);
    const res = await proxyCall('domains.forms.get', {
      host: selectedDomain,
      form_id: formId,
    });
    const loadedSpec = (res?.data?.spec || res?.data?.form) as DomainFormSpec | undefined;
    if (res?.ok && loadedSpec) {
      setBuilderSpec(loadedSpec);
      setBuilderKey((k) => k + 1);
      setSubView('builder');
    } else {
      setError(res?.error || `Could not load form "${formId}".`);
    }
  }

  function handleCreateNewForm() {
    setBuilderSpec(FORM_TEMPLATES[0].spec);
    setBuilderKey((k) => k + 1);
    setSubView('builder');
  }

  async function handleSaveToDomain(spec: DomainFormSpec) {
    if (!selectedDomain) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await proxyCall('domains.forms.upsert', {
        host: selectedDomain,
        spec,
      });
      if (res?.ok) {
        setNotice(`Saved form "${spec.id}" to ${selectedDomain}.`);
        await loadDomainForms(selectedDomain, submissionsFilterFormId);
        setSubView('forms');
      } else {
        setError(res?.error || 'Failed to save form.');
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteOverride(formId: string) {
    if (!selectedDomain) return;
    setError(null);
    setNotice(null);
    const res = await proxyCall('domains.forms.delete', {
      host: selectedDomain,
      form_id: formId,
    });
    if (res?.ok) {
      setNotice(`Removed override for "${formId}" on ${selectedDomain}.`);
      await loadDomainForms(selectedDomain, submissionsFilterFormId);
    } else {
      setError(res?.error || 'Could not remove form override.');
    }
  }

  const filteredSubmissions = useMemo(() => {
    return submissions.filter((sub) => {
      if (submissionsFilterFormId && sub.form_id !== submissionsFilterFormId) {
        return false;
      }
      return matchesSubmissionSearch(sub, submissionsSearch);
    });
  }, [submissions, submissionsFilterFormId, submissionsSearch]);

  const remainingSubmissionsCount = Math.max(0, submissionsTotal - submissions.length);
  const hasMoreSubmissions = remainingSubmissionsCount > 0;
  const hasSearchQuery = submissionsSearch.trim().length > 0;

  function handleExportSubmissions(format: 'csv' | 'json') {
    if (!selectedDomain || filteredSubmissions.length === 0) return;
    const content =
      format === 'csv'
        ? `\uFEFF${serializeSubmissionsToCsv(filteredSubmissions)}`
        : serializeSubmissionsToJson(filteredSubmissions, {
            host: selectedDomain,
            formId: submissionsFilterFormId || undefined,
          });
    const mimeType =
      format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
    const filename = buildSubmissionsExportFilename(
      selectedDomain,
      submissionsFilterFormId || undefined,
      format
    );

    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);

    setNotice(
      `Exported ${filteredSubmissions.length} submission${filteredSubmissions.length === 1 ? '' : 's'} as ${format.toUpperCase()} (${filename}).`
    );
  }

  if (!activeHost) {
    return (
      <div className="space-y-5">
        <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="font-display text-lg font-semibold text-slate-900">
              Domain Forms &amp; Builder
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              Connect a PHP host to sync forms and read submissions, or design portable JSON forms
              offline right below.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('hosts')}
            className="h-9 px-3.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg whitespace-nowrap"
          >
            Configure PHP Host
          </button>
        </div>

        <FormBuilderStudio />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Page header & domain switcher */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold tracking-tight text-slate-900">
            Domain Forms
          </h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Define portable JSON forms for ZIP archives and proxy sites, sync definitions, and
            inspect submissions.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {domains.length > 0 && (
            <select
              aria-label="Select managed domain"
              value={selectedDomain}
              onChange={(e) => handleSelectDomain(e.target.value)}
              className="h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
            >
              {domains.map((d) => (
                <option key={d.host} value={d.host}>
                  {d.host} ({d.mode})
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={handleSyncForms}
            disabled={!selectedDomain || syncing}
            className="h-9 px-3 bg-white hover:bg-slate-50 disabled:opacity-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
            <span>{syncing ? 'Syncing...' : 'Sync from Source'}</span>
          </button>

          <button
            type="button"
            onClick={handleCreateNewForm}
            className="h-9 px-3.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Form</span>
          </button>

          <Link
            href="/forms-builder"
            className="h-9 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>Standalone URL</span>
          </Link>
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="flex items-center gap-1 border-b border-slate-200">
        <button
          type="button"
          onClick={() => setSubView('forms')}
          className={`px-3.5 py-2 text-xs font-medium border-b-2 transition-colors inline-flex items-center gap-1.5 ${
            subView === 'forms'
              ? 'border-blue-600 text-blue-700'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <ClipboardList className="w-3.5 h-3.5" />
          <span>Active Forms ({forms.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setSubView('builder')}
          className={`px-3.5 py-2 text-xs font-medium border-b-2 transition-colors inline-flex items-center gap-1.5 ${
            subView === 'builder'
              ? 'border-blue-600 text-blue-700'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <Pencil className="w-3.5 h-3.5" />
          <span>Visual Builder</span>
        </button>
        <button
          type="button"
          onClick={() => setSubView('submissions')}
          className={`px-3.5 py-2 text-xs font-medium border-b-2 transition-colors inline-flex items-center gap-1.5 ${
            subView === 'submissions'
              ? 'border-blue-600 text-blue-700'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <Inbox className="w-3.5 h-3.5" />
          <span>Submissions ({submissionsTotal || submissions.length})</span>
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="p-3 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-800 flex items-center gap-2"
        >
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-800 flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* View 1: Domain Forms Inventory */}
      {subView === 'forms' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {domains.length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <p className="text-sm font-medium text-slate-900">No managed domains yet</p>
              <p className="text-xs text-slate-500">
                Add a ZIP site, proxy site, or single HTML domain first, or switch to the Visual
                Builder tab to craft a standalone form JSON.
              </p>
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => onNavigate('domains')}
                  className="h-9 px-3.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg"
                >
                  Open Domains
                </button>
              </div>
            </div>
          ) : loading ? (
            <div className="p-8 text-center text-xs text-slate-500">
              Loading forms for {selectedDomain}...
            </div>
          ) : forms.length === 0 ? (
            <div className="p-8 text-center space-y-2.5">
              <p className="text-sm font-medium text-slate-900">
                No forms active on <span className="font-mono">{selectedDomain}</span>
              </p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Include <code className="font-mono">.papihost/forms/&lt;id&gt;.json</code> in your
                ZIP archive or proxy source site and click <strong>Sync from Source</strong>, or
                create a PapiHost override with the Visual Builder.
              </p>
              <div className="pt-1">
                <button
                  type="button"
                  onClick={handleCreateNewForm}
                  className="h-9 px-3.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Create Form in Builder</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <th className="py-2.5 px-4">Form</th>
                    <th className="py-2.5 px-4">Source</th>
                    <th className="py-2.5 px-4">Fields</th>
                    <th className="py-2.5 px-4">Backend Actions</th>
                    <th className="py-2.5 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs">
                  {forms.map((form) => (
                    <tr key={form.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900">{form.title}</div>
                        <div className="font-mono text-[11px] text-slate-500">{form.id}</div>
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-700">{form.source}</td>
                      <td className="py-3 px-4 tabular-nums text-slate-700">{form.fields_count}</td>
                      <td className="py-3 px-4 font-mono text-slate-600">
                        {form.actions.join(', ') || '—'}
                      </td>
                      <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleEditForm(form.id)}
                          className="text-blue-600 hover:text-blue-700 font-medium inline-flex items-center gap-1"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          <span>Edit</span>
                        </button>
                        {form.source === 'override' && (
                          <button
                            type="button"
                            onClick={() => handleDeleteOverride(form.id)}
                            className="text-rose-600 hover:text-rose-700 font-medium inline-flex items-center gap-1 ml-2"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Remove override</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* View 2: Visual Form Builder */}
      {subView === 'builder' && (
        <FormBuilderStudio
          key={builderKey}
          initialSpec={builderSpec}
          targetHost={selectedDomain || undefined}
          emailAliases={capabilities?.email_aliases || []}
          webhookAliases={capabilities?.webhook_aliases || []}
          saving={saving}
          onSaveToDomain={selectedDomain ? handleSaveToDomain : undefined}
        />
      )}

      {/* View 3: Submissions Inbox */}
      {subView === 'submissions' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 space-y-2.5 bg-slate-50/70">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-medium text-slate-700">
                Stored in{' '}
                <code className="font-mono">
                  storage/domains/{selectedDomain}/forms.sqlite
                </code>
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500">
                {hasSearchQuery
                  ? `${filteredSubmissions.length} matching · ${submissions.length} of ${submissionsTotal} loaded`
                  : `${submissions.length} of ${submissionsTotal} loaded`}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  aria-label="Search submissions by keyword"
                  value={submissionsSearch}
                  onChange={(e) => setSubmissionsSearch(e.target.value)}
                  placeholder="Search payloads, IDs, aliases, or status (e.g. failed, webhook)..."
                  className="w-full h-8 pl-8 pr-7 text-xs bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-600"
                />
                {hasSearchQuery && (
                  <button
                    type="button"
                    aria-label="Clear search query"
                    onClick={() => setSubmissionsSearch('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <select
                aria-label="Filter submissions by form"
                value={submissionsFilterFormId}
                onChange={(e) => void handleFilterSubmissionsByForm(e.target.value)}
                className="h-8 px-2 text-xs font-mono bg-white border border-slate-300 rounded-md"
              >
                <option value="">All forms</option>
                {forms.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.id}
                  </option>
                ))}
              </select>

              <button
                type="button"
                disabled={filteredSubmissions.length === 0}
                onClick={() => handleExportSubmissions('csv')}
                className="h-8 px-2.5 text-xs font-medium bg-white hover:bg-slate-50 disabled:opacity-50 border border-slate-300 rounded-md text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 text-slate-500" />
                <span>Export CSV</span>
              </button>

              <button
                type="button"
                disabled={filteredSubmissions.length === 0}
                onClick={() => handleExportSubmissions('json')}
                className="h-8 px-2.5 text-xs font-medium bg-white hover:bg-slate-50 disabled:opacity-50 border border-slate-300 rounded-md text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 text-slate-500" />
                <span>Export JSON</span>
              </button>

              <button
                type="button"
                disabled={!selectedDomain || loadingSubmissions}
                onClick={() =>
                  selectedDomain &&
                  void fetchSubmissionsPage(selectedDomain, {
                    formId: submissionsFilterFormId,
                    offset: 0,
                    append: false,
                  })
                }
                className="h-8 px-2.5 text-xs font-medium bg-white hover:bg-slate-50 disabled:opacity-50 border border-slate-300 rounded-md text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 text-slate-500 ${loadingSubmissions ? 'animate-spin' : ''}`}
                />
                <span>Refresh</span>
              </button>
            </div>
          </div>

          {loadingSubmissions && submissions.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              Loading submissions for {selectedDomain}...
            </div>
          ) : filteredSubmissions.length === 0 ? (
            <div className="p-8 text-center space-y-2.5 text-xs text-slate-500">
              {hasSearchQuery ? (
                <>
                  <p className="font-medium text-slate-800">
                    No loaded submissions match &ldquo;{submissionsSearch.trim()}&rdquo;
                  </p>
                  <p>
                    {hasMoreSubmissions
                      ? `Searched ${submissions.length} of ${submissionsTotal} submissions. Load more pages to search older entries.`
                      : `Searched all ${submissions.length} submissions.`}
                  </p>
                  <div className="flex items-center justify-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setSubmissionsSearch('')}
                      className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md"
                    >
                      Clear Search
                    </button>
                    {hasMoreSubmissions && (
                      <button
                        type="button"
                        disabled={loadingMoreSubmissions}
                        onClick={() => void handleLoadMoreSubmissions()}
                        className="h-8 px-3 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5"
                      >
                        <ChevronDown className="w-3.5 h-3.5" />
                        <span>
                          {loadingMoreSubmissions
                            ? 'Loading...'
                            : `Load More (${remainingSubmissionsCount} remaining)`}
                        </span>
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <p>No submissions recorded yet for {selectedDomain}.</p>
              )}
            </div>
          ) : (
            <>
              <div className="divide-y divide-slate-200">
                {filteredSubmissions.map((sub) => {
                  const actionResults = getSubmissionActionResults(sub);
                  const actionErrors = actionResults.filter((act) => Boolean(act.error));

                  return (
                    <div key={String(sub.id)} className="p-4 space-y-2.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-semibold text-slate-900">
                            #{sub.id} · {sub.form_id}
                          </span>
                          <span className="font-mono text-slate-500">
                            collection: {sub.collection}
                          </span>
                        </div>
                        <span className="text-slate-500 tabular-nums">
                          {formatShortTime(sub.created_at)}
                        </span>
                      </div>

                      {actionResults.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {actionResults.map((action, idx) => {
                              const { chipClass, statusLabel, Icon } = getActionBadgeTone(
                                action.status
                              );
                              const label = formatActionBadgeLabel(action, sub.collection);
                              const tooltip = [
                                `${label}: ${statusLabel}`,
                                action.mail_id ? `mail_id=${action.mail_id}` : '',
                                action.submission_id ? `submission_id=${action.submission_id}` : '',
                                action.error ? `error=${action.error}` : '',
                              ]
                                .filter(Boolean)
                                .join(' · ');

                              return (
                                <span
                                  key={`${String(sub.id)}-act-${idx}-${action.type}`}
                                  title={tooltip}
                                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[11px] font-mono ${chipClass}`}
                                >
                                  {renderActionIcon(action.type)}
                                  <span className="font-medium">{label}</span>
                                  <span className="opacity-50" aria-hidden="true">
                                    ·
                                  </span>
                                  <Icon className="w-3 h-3 shrink-0" />
                                  <span>{statusLabel}</span>
                                </span>
                              );
                            })}
                          </div>

                          {actionErrors.length > 0 && (
                            <div className="space-y-0.5">
                              {actionErrors.map((act, idx) => (
                                <p
                                  key={`${String(sub.id)}-err-${idx}`}
                                  className={`text-[11px] font-mono ${
                                    act.status === 'blocked' || act.status === 'skipped'
                                      ? 'text-amber-700'
                                      : 'text-rose-700'
                                  }`}
                                >
                                  {act.type}
                                  {act.to_alias
                                    ? ` (${act.to_alias})`
                                    : act.webhook_alias
                                      ? ` (${act.webhook_alias})`
                                      : ''}
                                  : {act.error}
                                </p>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      <pre className="p-2.5 bg-slate-50 border border-slate-200 rounded-lg text-[11px] font-mono text-slate-800 overflow-x-auto">
                        {JSON.stringify(sub.payload, null, 2)}
                      </pre>
                    </div>
                  );
                })}
              </div>

              {(hasMoreSubmissions || submissionsTotal > SUBMISSIONS_PAGE_SIZE) && (
                <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-slate-600 font-mono tabular-nums">
                    Showing {filteredSubmissions.length}
                    {hasSearchQuery ? ' matching' : ''} · {submissions.length} of {submissionsTotal}{' '}
                    submissions loaded
                  </span>

                  {hasMoreSubmissions ? (
                    <button
                      type="button"
                      disabled={loadingMoreSubmissions}
                      onClick={() => void handleLoadMoreSubmissions()}
                      className="h-8 px-3 bg-white hover:bg-slate-100 disabled:opacity-50 border border-slate-300 text-slate-800 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      {loadingMoreSubmissions ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin text-slate-500" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
                      )}
                      <span>
                        {loadingMoreSubmissions
                          ? 'Loading more...'
                          : `Load More (${remainingSubmissionsCount} remaining)`}
                      </span>
                    </button>
                  ) : (
                    <span className="text-xs text-slate-500">All submissions loaded</span>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
