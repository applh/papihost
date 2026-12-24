'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardList,
  Download,
  ExternalLink,
  Inbox,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import {
  FORM_TEMPLATES,
  buildSubmissionsExportFilename,
  serializeSubmissionsToCsv,
  serializeSubmissionsToJson,
  type DomainFormSpec,
  type DomainFormSubmission,
  type DomainFormSummary,
  type FormCapabilities,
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
  const [submissionsFilterFormId, setSubmissionsFilterFormId] = useState<string>('');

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

  const loadDomainForms = useCallback(
    async (host: string) => {
      if (!host) {
        setForms([]);
        setSubmissions([]);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const [listRes, subRes] = await Promise.all([
          proxyCall('domains.forms.list', { host }),
          proxyCall('domains.forms.submissions', { host, limit: 50 }),
        ]);

        if (listRes?.ok) {
          setForms((listRes.data?.forms as DomainFormSummary[]) || []);
        } else {
          setError(listRes?.error || 'Could not load domain forms.');
        }

        if (subRes?.ok) {
          setSubmissions((subRes.data?.submissions as DomainFormSubmission[]) || []);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Network error loading forms.');
      } finally {
        setLoading(false);
      }
    },
    [proxyCall]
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
      proxyCall('domains.forms.submissions', { host: selectedDomain, limit: 50 }),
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
          setSubmissions((subRes.data?.submissions as DomainFormSubmission[]) || []);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Network error loading forms.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [selectedDomain, proxyCall]);

  async function handleSyncForms() {
    if (!selectedDomain) return;
    setSyncing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await proxyCall('domains.forms.sync', { host: selectedDomain });
      if (res?.ok) {
        const count = Number(res.data?.synced_count ?? res.data?.forms?.length ?? 0);
        setNotice(`Synced forms for ${selectedDomain} (${count} discovered).`);
        await loadDomainForms(selectedDomain);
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
    if (res?.ok && res.data?.form) {
      setBuilderSpec(res.data.form as DomainFormSpec);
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
        form: spec,
      });
      if (res?.ok) {
        setNotice(`Saved form "${spec.id}" to ${selectedDomain}.`);
        await loadDomainForms(selectedDomain);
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
      await loadDomainForms(selectedDomain);
    } else {
      setError(res?.error || 'Could not remove form override.');
    }
  }

  const filteredSubmissions = submissionsFilterFormId
    ? submissions.filter((s) => s.form_id === submissionsFilterFormId)
    : submissions;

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
              Domain Forms & Builder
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
              onChange={(e) => setSelectedDomain(e.target.value)}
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
          <span>Submissions ({submissions.length})</span>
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
          <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70">
            <div className="text-xs font-medium text-slate-700">
              Stored in <code className="font-mono">storage/domains/{selectedDomain}/forms.sqlite</code>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter submissions by form"
                value={submissionsFilterFormId}
                onChange={(e) => setSubmissionsFilterFormId(e.target.value)}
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
                onClick={() => selectedDomain && loadDomainForms(selectedDomain)}
                className="h-8 px-2.5 text-xs font-medium bg-white hover:bg-slate-50 border border-slate-300 rounded-md text-slate-700"
              >
                Refresh
              </button>
            </div>
          </div>

          {filteredSubmissions.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              No submissions recorded yet for {selectedDomain}.
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {filteredSubmissions.map((sub) => (
                <div key={sub.id} className="p-4 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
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
                  <pre className="p-2.5 bg-slate-50 border border-slate-200 rounded-lg text-[11px] font-mono text-slate-800 overflow-x-auto">
                    {JSON.stringify(sub.payload, null, 2)}
                  </pre>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
