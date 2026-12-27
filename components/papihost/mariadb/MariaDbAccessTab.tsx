'use client';

import React, { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Database,
  Globe,
  Pause,
  Play,
  Plus,
  Search,
  Shield,
  Trash2,
  Users,
} from 'lucide-react';
import {
  MARIADB_DEFAULT_MAX_ROWS,
  MARIADB_MAX_ROWS_LIMIT,
  validateMariaDbGrantInput,
  type MariaDbAccessGrant,
  type MariaDbPermissionMode,
  type MariaDbPublicProfile,
  type MariaDbTargetType,
  type MariaDbUseCaseProject,
} from '@/lib/mariadbCatalog';
import type { HostItem } from '../types';

interface MariaDbAccessTabProps {
  profiles: MariaDbPublicProfile[];
  grants: MariaDbAccessGrant[];
  activeHost: HostItem | null;
  token: string;
  knownSites: string[];
  knownWorkspaces: Array<{ id: string; name: string }>;
  initialDatabaseFilter?: string;
  templateDraft: MariaDbUseCaseProject | null;
  onClearTemplateDraft: () => void;
  onRefresh: () => Promise<void>;
  onOpenDatabases: () => void;
}

export default function MariaDbAccessTab({
  profiles,
  grants,
  activeHost,
  token,
  knownSites,
  knownWorkspaces,
  initialDatabaseFilter = '',
  templateDraft,
  onClearTemplateDraft,
  onRefresh,
  onOpenDatabases,
}: MariaDbAccessTabProps) {
  const [databaseId, setDatabaseId] = useState<string>(
    initialDatabaseFilter || profiles[0]?.id || ''
  );
  const [targetType, setTargetType] = useState<MariaDbTargetType>(
    () => templateDraft?.templateGrant.targetType ?? 'site'
  );
  const [targetId, setTargetId] = useState(() => templateDraft?.templateGrant.targetId ?? '');
  const [permission, setPermission] = useState<MariaDbPermissionMode>(
    () => templateDraft?.templateGrant.permission ?? 'read_only'
  );
  const [allowDdl, setAllowDdl] = useState(() => Boolean(templateDraft?.templateGrant.allowDdl));
  const [tablePrefix, setTablePrefix] = useState(
    () => templateDraft?.templateGrant.tablePrefix ?? ''
  );
  const [maxRows, setMaxRows] = useState(String(MARIADB_DEFAULT_MAX_ROWS));
  const [enabled, setEnabled] = useState(true);
  const [notes, setNotes] = useState('');

  const [formErrors, setFormErrors] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Filters
  const [typeFilter, setTypeFilter] = useState<'all' | MariaDbTargetType>('all');
  const [dbFilter, setDbFilter] = useState<string>(initialDatabaseFilter || 'all');
  const [searchQuery, setSearchQuery] = useState('');

  // Row mutation states
  const [busyGrantId, setBusyGrantId] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);

  // Effective access preview
  const [previewKey, setPreviewKey] = useState<string>('');
  const [copiedSnippet, setCopiedSnippet] = useState(false);

  const effectiveDatabaseId =
    databaseId && profiles.some((p) => p.id === databaseId) ? databaseId : profiles[0]?.id || '';

  const profileMap = useMemo(() => {
    const map = new Map<string, MariaDbPublicProfile>();
    for (const p of profiles) map.set(p.id, p);
    return map;
  }, [profiles]);

  const filteredGrants = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return grants.filter((g) => {
      if (typeFilter !== 'all' && g.targetType !== typeFilter) return false;
      if (dbFilter !== 'all' && g.databaseId !== dbFilter) return false;
      if (q) {
        const hay = `${g.targetId} ${g.databaseAlias} ${g.tablePrefix} ${g.notes}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [grants, typeFilter, dbFilter, searchQuery]);

  const uniqueTargets = useMemo(() => {
    const seen = new Map<string, { targetType: MariaDbTargetType; targetId: string }>();
    for (const g of grants) {
      const key = `${g.targetType}:${g.targetId}`;
      if (!seen.has(key)) {
        seen.set(key, { targetType: g.targetType, targetId: g.targetId });
      }
    }
    return Array.from(seen.entries()).map(([key, val]) => ({ key, ...val }));
  }, [grants]);

  const activePreviewTarget = useMemo(() => {
    if (uniqueTargets.length === 0) return null;
    return uniqueTargets.find((t) => t.key === previewKey) ?? uniqueTargets[0];
  }, [uniqueTargets, previewKey]);

  const previewGrants = useMemo(() => {
    if (!activePreviewTarget) return [];
    return grants.filter(
      (g) =>
        g.targetType === activePreviewTarget.targetType &&
        g.targetId === activePreviewTarget.targetId &&
        g.enabled
    );
  }, [grants, activePreviewTarget]);

  const previewSnippet = useMemo(() => {
    if (!activePreviewTarget || previewGrants.length === 0) return '';
    const first = previewGrants[0];
    if (activePreviewTarget.targetType === 'site') {
      return `// Inside your site plugin (declare "storage_mariadb" in plugin.json capabilities)
$pdo = $ctx->getMariaDb('${first.databaseAlias}');
$grant = $ctx->getMariaDbGrant('${first.databaseAlias}');
$prefix = $grant['table_prefix'] ?? '';

$stmt = $pdo->prepare("SELECT * FROM {$prefix}items WHERE status = ? LIMIT 25");
$stmt->execute(['active']);
$rows = $stmt->fetchAll();`;
    }

    return JSON.stringify(
      {
        tool: 'papihost_workspace_mariadb_query',
        arguments: {
          alias: first.databaseAlias,
          sql: `SELECT * FROM ${first.tablePrefix || ''}records ORDER BY id DESC LIMIT 20`,
          params: [],
          max_rows: first.maxRows,
        },
      },
      null,
      2
    );
  }, [activePreviewTarget, previewGrants]);

  async function handleCreateGrant(e: React.FormEvent) {
    e.preventDefault();
    setBanner(null);

    const selectedProfile = profileMap.get(effectiveDatabaseId);
    const validation = validateMariaDbGrantInput({
      databaseId: effectiveDatabaseId,
      databaseAlias: selectedProfile?.alias,
      targetType,
      targetId,
      permission,
      allowDdl: permission === 'read_write' ? allowDdl : false,
      tablePrefix,
      maxRows: Number(maxRows || MARIADB_DEFAULT_MAX_ROWS),
      enabled,
      notes,
    });

    if (!validation.ok) {
      setFormErrors(validation.errors);
      return;
    }

    setFormErrors([]);
    setSubmitting(true);
    try {
      const res = await fetch(`/api/mariadb/${encodeURIComponent(effectiveDatabaseId)}/grants`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          ...validation.value,
          hostId: activeHost?.id,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setFormErrors(
          Array.isArray(data.errors) ? data.errors : [data.error || 'Could not save access grant.']
        );
        return;
      }

      if (templateDraft) onClearTemplateDraft();
      await onRefresh();
      setTargetId('');
      setTablePrefix('');
      setNotes('');
      setPreviewKey(`${validation.value.targetType}:${validation.value.targetId}`);
      const syncSuffix = activeHost
        ? data.syncedToHost
          ? ` Synced live to ${activeHost.name}.`
          : ` Saved locally (${data.syncWarning || `sync from MariaDB Databases to push to ${activeHost.name}`}).`
        : '';
      setBanner({
        kind: 'success',
        text: `Granted ${validation.value.targetType} "${validation.value.targetId}" ${
          validation.value.permission === 'read_write' ? 'Read & Write' : 'Read-Only'
        } access to "${selectedProfile?.alias || effectiveDatabaseId}".${syncSuffix}`,
      });
    } catch {
      setFormErrors(['Network error while saving access grant.']);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUpdateGrant(
    grant: MariaDbAccessGrant,
    patch: Partial<Pick<MariaDbAccessGrant, 'enabled' | 'permission' | 'allowDdl'>>
  ) {
    setBusyGrantId(grant.id);
    setBanner(null);
    try {
      const nextPermission = patch.permission ?? grant.permission;
      const res = await fetch(`/api/mariadb/${encodeURIComponent(grant.databaseId)}/grants`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          hostId: activeHost?.id,
          targetType: grant.targetType,
          targetId: grant.targetId,
          permission: nextPermission,
          allowDdl: nextPermission === 'read_write' ? (patch.allowDdl ?? grant.allowDdl) : false,
          tablePrefix: grant.tablePrefix,
          maxRows: grant.maxRows,
          enabled: patch.enabled ?? grant.enabled,
          notes: grant.notes,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setBanner({ kind: 'error', text: data.error || 'Could not update access grant.' });
        return;
      }
      await onRefresh();
      if (activeHost) {
        setBanner({
          kind: 'success',
          text: data.syncedToHost
            ? `Updated "${grant.targetId}" access to "${grant.databaseAlias}" and synced live to ${activeHost.name}.`
            : `Updated "${grant.targetId}" locally (${data.syncWarning || `sync to apply on ${activeHost.name}`}).`,
        });
      }
    } catch {
      setBanner({ kind: 'error', text: 'Network error while updating access grant.' });
    } finally {
      setBusyGrantId(null);
    }
  }

  async function handleRevokeGrant(grant: MariaDbAccessGrant) {
    setBusyGrantId(grant.id);
    setBanner(null);
    try {
      const query = new URLSearchParams({ grantId: grant.id });
      if (activeHost?.id) query.set('hostId', activeHost.id);
      const res = await fetch(
        `/api/mariadb/${encodeURIComponent(grant.databaseId)}/grants?${query.toString()}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setBanner({ kind: 'error', text: data.error || 'Could not revoke access grant.' });
        return;
      }
      setConfirmRevokeId(null);
      await onRefresh();
      const syncSuffix = activeHost
        ? data.syncedToHost
          ? ` Synced live to ${activeHost.name}.`
          : ` (${data.syncWarning || 'local revoke only'})`
        : '';
      setBanner({
        kind: 'success',
        text: `Revoked "${grant.targetId}" access to "${grant.databaseAlias}".${syncSuffix}`,
      });
    } catch {
      setBanner({ kind: 'error', text: 'Network error while revoking access grant.' });
    } finally {
      setBusyGrantId(null);
    }
  }

  async function handleCopyPreview() {
    if (!previewSnippet) return;
    try {
      await navigator.clipboard.writeText(previewSnippet);
      setCopiedSnippet(true);
      setTimeout(() => setCopiedSnippet(false), 1800);
    } catch {
      setCopiedSnippet(true);
      setTimeout(() => setCopiedSnippet(false), 1800);
    }
  }

  if (profiles.length === 0) {
    return (
      <section className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
        <Shield className="w-7 h-7 text-slate-400 mx-auto" />
        <div className="space-y-1">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Register a MariaDB database before assigning site or workspace access
          </h2>
          <p className="text-xs text-slate-600 max-w-md mx-auto">
            Once at least one MariaDB database profile is saved, you can bind domains and member
            workspaces here with least-privilege SQL guardrails.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenDatabases}
          className="h-9 px-4 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap"
        >
          Go to MariaDB Databases
        </button>
      </section>
    );
  }

  const targetSuggestions =
    targetType === 'site'
      ? knownSites.length > 0
        ? knownSites
        : ['shop.applh.com', 'formations.ai.studio', 'fraise.ai.studio', 'applh.com']
      : knownWorkspaces.length > 0
        ? knownWorkspaces.map((w) => w.id)
        : ['ada-dev', 'analytics-team', 'moderators'];

  return (
    <div className="space-y-6">
      {banner && (
        <div
          role="status"
          className={`text-xs rounded-lg px-4 py-3 border ${
            banner.kind === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* Assign Access Form */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Assign MariaDB Access to a Site or Workspace
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Sites access MariaDB through <span className="font-mono">$ctx-&gt;getMariaDb()</span>;
              workspaces query via scoped MCP tools. Neither ever sees raw passwords.
            </p>
          </div>
          {activeHost && (
            <span className="text-xs text-emerald-700 whitespace-nowrap shrink-0">
              Auto-syncs live to {activeHost.name}
            </span>
          )}
        </div>

        <form onSubmit={handleCreateGrant} noValidate className="p-5 space-y-4">
          {formErrors.length > 0 && (
            <div
              role="alert"
              className="bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-xs text-red-700 space-y-1"
            >
              {formErrors.map((err) => (
                <div key={err}>{err}</div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
            <div className="md:col-span-3">
              <span className="block text-xs font-medium text-slate-700 mb-1.5">Target Type</span>
              <div className="inline-flex w-full p-0.5 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => {
                    setTargetType('site');
                    setTargetId('');
                  }}
                  className={`flex-1 h-8 px-2.5 text-xs font-medium rounded-md transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap ${
                    targetType === 'site'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Globe className="w-3.5 h-3.5" />
                  <span>Site</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTargetType('workspace');
                    setTargetId('');
                  }}
                  className={`flex-1 h-8 px-2.5 text-xs font-medium rounded-md transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap ${
                    targetType === 'workspace'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Users className="w-3.5 h-3.5" />
                  <span>Workspace</span>
                </button>
              </div>
            </div>

            <div className="md:col-span-4">
              <label
                htmlFor="grant-target-id"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                {targetType === 'site' ? 'Site Domain Hostname *' : 'Member Workspace ID *'}
              </label>
              <input
                id="grant-target-id"
                list="mariadb-target-suggestions"
                type="text"
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
                placeholder={targetType === 'site' ? 'shop.applh.com' : 'ada-dev'}
                className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
              />
              <datalist id="mariadb-target-suggestions">
                {targetSuggestions.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </div>

            <div className="md:col-span-5">
              <label
                htmlFor="grant-database-select"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                MariaDB Database *
              </label>
              <select
                id="grant-database-select"
                value={effectiveDatabaseId}
                onChange={(e) => setDatabaseId(e.target.value)}
                className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
              >
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.alias} — {p.label} ({p.database})
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-3">
              <label
                htmlFor="grant-permission"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                SQL Permission
              </label>
              <select
                id="grant-permission"
                value={permission}
                onChange={(e) => {
                  const next = e.target.value as MariaDbPermissionMode;
                  setPermission(next);
                  if (next === 'read_only') setAllowDdl(false);
                }}
                className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
              >
                <option value="read_only">Read-Only (SELECT)</option>
                <option value="read_write">Read &amp; Write (CRUD)</option>
              </select>
            </div>

            <div className="md:col-span-3">
              <label
                htmlFor="grant-table-prefix"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Table Prefix (Optional)
              </label>
              <input
                id="grant-table-prefix"
                type="text"
                value={tablePrefix}
                onChange={(e) => setTablePrefix(e.target.value)}
                placeholder="shop_"
                className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
              />
            </div>

            <div className="md:col-span-2">
              <label
                htmlFor="grant-max-rows"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Max Rows / Query
              </label>
              <input
                id="grant-max-rows"
                type="number"
                min={1}
                max={MARIADB_MAX_ROWS_LIMIT}
                value={maxRows}
                onChange={(e) => setMaxRows(e.target.value)}
                title="Per-query API/MCP JSON response limit (1–50,000). Does not limit table storage or PHP PDO plugins."
                className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
              />
            </div>

            <div className="md:col-span-4 flex flex-wrap items-center gap-4 pb-1.5">
              <label
                className={`inline-flex items-center gap-2 text-xs select-none ${
                  permission === 'read_write'
                    ? 'text-slate-700 cursor-pointer'
                    : 'text-slate-400 cursor-not-allowed'
                }`}
              >
                <input
                  type="checkbox"
                  disabled={permission !== 'read_write'}
                  checked={permission === 'read_write' && allowDdl}
                  onChange={(e) => setAllowDdl(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                />
                <span>Allow DDL</span>
              </label>

              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                />
                <span>Active immediately</span>
              </label>
            </div>

            <div className="md:col-span-12 text-[11px] text-slate-500">
              <span className="font-medium text-slate-700">Max Rows / Query (1–50,000):</span> caps
              single HTTP API &amp; MCP JSON query responses to protect shared-hosting PHP memory. It
              does not limit total rows stored in MariaDB or native PHP{' '}
              <span className="font-mono">$ctx-&gt;getMariaDb()</span> PDO queries.
            </div>

            <div className="md:col-span-9">
              <label
                htmlFor="grant-notes"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Access Rationale (Optional)
              </label>
              <input
                id="grant-notes"
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g. Storefront checkout writes orders; DDL disabled in production"
                className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
              />
            </div>

            <div className="md:col-span-3 flex justify-end">
              <button
                type="submit"
                disabled={submitting}
                className="w-full md:w-auto h-9 px-4 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-medium rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{submitting ? 'Saving...' : 'Grant Access'}</span>
              </button>
            </div>
          </div>
        </form>
      </section>

      {/* Access Governance Matrix */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Site &amp; Workspace Access Matrix
            </h2>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              ({filteredGrants.length} / {grants.length})
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'site', label: 'Sites' },
                  { id: 'workspace', label: 'Workspaces' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTypeFilter(item.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    typeFilter === item.id
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <select
              aria-label="Filter grants by database"
              value={dbFilter}
              onChange={(e) => setDbFilter(e.target.value)}
              className="h-8 px-2.5 text-xs bg-white border border-slate-300 rounded-md text-slate-800 focus:outline-none focus:border-blue-600"
            >
              <option value="all">All Databases</option>
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.alias}
                </option>
              ))}
            </select>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                aria-label="Search access grants"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search target or alias..."
                className="h-8 pl-8 pr-2.5 w-52 text-xs bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-600"
              />
            </div>
          </div>
        </div>

        {filteredGrants.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            {grants.length === 0
              ? 'No sites or workspaces have MariaDB access yet. Use the form above to grant least-privilege access.'
              : 'No access grants match the active filters.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500">
                  <th className="py-2.5 px-5 font-medium">Target</th>
                  <th className="py-2.5 px-4 font-medium">Database</th>
                  <th className="py-2.5 px-4 font-medium">Guardrails</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-5 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredGrants.map((grant) => {
                  const profile = profileMap.get(grant.databaseId);
                  const isBusy = busyGrantId === grant.id;
                  return (
                    <tr key={grant.id} className="hover:bg-slate-50/60">
                      <td className="py-3 px-5">
                        <div className="font-mono font-medium text-slate-900">{grant.targetId}</div>
                        <div className="text-[11px] text-slate-500">
                          {grant.targetType === 'site' ? 'Site / Domain' : 'Member Workspace'}
                          {grant.notes ? ` · ${grant.notes}` : ''}
                        </div>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="font-mono font-semibold text-blue-700">
                          {grant.databaseAlias}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {profile ? profile.database : grant.databaseId}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="text-slate-800 font-medium">
                          {grant.permission === 'read_write' ? 'Read & Write' : 'Read-Only'}
                          <span className="text-slate-400 font-normal">
                            {' '}
                            · DDL {grant.allowDdl ? 'on' : 'off'}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                          {grant.tablePrefix ? `prefix ${grant.tablePrefix}` : 'no prefix'} · max{' '}
                          {grant.maxRows.toLocaleString('en-US')} rows/query
                        </div>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span
                          className={
                            grant.enabled
                              ? 'text-emerald-700 font-medium'
                              : 'text-amber-700 font-medium'
                          }
                        >
                          {grant.enabled ? 'Active' : 'Paused'}
                        </span>
                      </td>
                      <td className="py-3 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void handleUpdateGrant(grant, {
                                permission:
                                  grant.permission === 'read_write' ? 'read_only' : 'read_write',
                              })
                            }
                            className="h-7 px-2.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-[11px] font-medium rounded-md whitespace-nowrap"
                          >
                            {grant.permission === 'read_write' ? 'Set Read-Only' : 'Allow Writes'}
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void handleUpdateGrant(grant, { enabled: !grant.enabled })
                            }
                            className="h-7 px-2.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-[11px] font-medium rounded-md inline-flex items-center gap-1 whitespace-nowrap"
                          >
                            {grant.enabled ? (
                              <>
                                <Pause className="w-3 h-3" />
                                <span>Pause</span>
                              </>
                            ) : (
                              <>
                                <Play className="w-3 h-3" />
                                <span>Resume</span>
                              </>
                            )}
                          </button>

                          {confirmRevokeId === grant.id ? (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleRevokeGrant(grant)}
                                className="h-7 px-2.5 bg-red-600 hover:bg-red-700 text-white text-[11px] font-medium rounded-md whitespace-nowrap"
                              >
                                Confirm Revoke
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmRevokeId(null)}
                                className="h-7 px-2 bg-white border border-slate-300 text-slate-600 text-[11px] rounded-md"
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmRevokeId(grant.id)}
                              aria-label={`Revoke ${grant.targetId} access to ${grant.databaseAlias}`}
                              className="h-7 px-2 bg-white hover:bg-red-50 border border-slate-300 hover:border-red-200 text-slate-600 hover:text-red-700 text-[11px] font-medium rounded-md inline-flex items-center gap-1 whitespace-nowrap"
                            >
                              <Trash2 className="w-3 h-3" />
                              <span>Revoke</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Effective Access Preview & Integration Snippet */}
      {uniqueTargets.length > 0 && activePreviewTarget && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Effective Access Preview
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Inspect which MariaDB aliases a site or workspace can reach and copy the ready-to-use
                runtime call.
              </p>
            </div>
            <select
              aria-label="Inspect effective access for target"
              value={activePreviewTarget.key}
              onChange={(e) => setPreviewKey(e.target.value)}
              className="h-9 px-3 font-mono text-xs bg-slate-50 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
            >
              {uniqueTargets.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.targetType === 'site' ? 'Site' : 'Workspace'}: {t.targetId}
                </option>
              ))}
            </select>
          </div>

          <div className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <div className="lg:col-span-5 space-y-2.5">
              <div className="text-xs font-medium text-slate-700">
                Active MariaDB Aliases ({previewGrants.length})
              </div>
              {previewGrants.length === 0 ? (
                <p className="text-xs text-slate-500">
                  All grants for <span className="font-mono">{activePreviewTarget.targetId}</span>{' '}
                  are currently paused.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                  {previewGrants.map((g) => (
                    <div key={g.id} className="p-3 text-xs space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-blue-700 inline-flex items-center gap-1.5">
                          <Database className="w-3.5 h-3.5" />
                          <span>{g.databaseAlias}</span>
                        </span>
                        <span className="text-slate-700 font-medium">
                          {g.permission === 'read_write' ? 'Read & Write' : 'Read-Only'}
                        </span>
                      </div>
                      <div className="text-[11px] font-mono text-slate-500">
                        DDL {g.allowDdl ? 'allowed' : 'blocked'} ·{' '}
                        {g.tablePrefix ? `prefix ${g.tablePrefix}` : 'no prefix'} · max{' '}
                        {g.maxRows.toLocaleString('en-US')} rows/query
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="lg:col-span-7 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-700">
                  {activePreviewTarget.targetType === 'site'
                    ? 'PHP PluginContext Snippet (storage_mariadb)'
                    : 'Scoped Workspace MCP Tool Call'}
                </span>
                {previewSnippet && (
                  <button
                    type="button"
                    onClick={() => void handleCopyPreview()}
                    className="h-7 px-2.5 bg-slate-100 hover:bg-slate-200 text-slate-800 text-[11px] font-medium rounded-md inline-flex items-center gap-1"
                  >
                    {copiedSnippet ? (
                      <Check className="w-3 h-3 text-emerald-600" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    <span>{copiedSnippet ? 'Copied' : 'Copy'}</span>
                  </button>
                )}
              </div>
              <pre className="p-3.5 bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed rounded-lg overflow-x-auto">
                {previewSnippet || '// Enable at least one grant to generate a runtime snippet.'}
              </pre>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
