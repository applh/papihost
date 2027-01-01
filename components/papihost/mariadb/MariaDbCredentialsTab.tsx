'use client';

import React, { useMemo, useRef, useState } from 'react';
import {
  Check,
  ClipboardPaste,
  Code2,
  Copy,
  Database,
  Eye,
  EyeOff,
  Pencil,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { callHostProxy } from '@/lib/client/hostProxy';
import {
  HOSTING_PROVIDER_PRESETS,
  buildMariaDbDsnPreview,
  evaluateMariaDbSecurityPosture,
  generateMariaDbConfigPhpSnippet,
  mergeMariaDbAccessGrants,
  normalizeMariaDbAlias,
  parseMariaDbCredentialsSnippet,
  validateMariaDbProfileInput,
  type HostingProviderPresetId,
  type MariaDbAccessGrant,
  type MariaDbCharset,
  type MariaDbPublicProfile,
  type MariaDbTlsMode,
  type MariaDbUseCaseProject,
  type RemoteMariaDbGrantRecord,
  type RemoteMariaDbHostRecord,
} from '@/lib/mariadbCatalog';
import type { HostItem, NavSection } from '../types';

interface MariaDbCredentialsTabProps {
  profiles: MariaDbPublicProfile[];
  remoteProfiles: RemoteMariaDbHostRecord[];
  grants: MariaDbAccessGrant[];
  remoteGrants: RemoteMariaDbGrantRecord[];
  loading: boolean;
  activeHost: HostItem | null;
  token: string;
  templateDraft: MariaDbUseCaseProject | null;
  onClearTemplateDraft: () => void;
  onRefresh: () => Promise<void>;
  onRefreshRemote: () => Promise<void>;
  onOpenAccessForDatabase: (databaseIdOrAlias: string) => void;
  onOpenExplorerForAlias: (alias: string) => void;
  onOpenGuide: () => void;
  onNavigate: (section: NavSection) => void;
}

interface ProfileFormState {
  presetId: HostingProviderPresetId;
  provider: string;
  alias: string;
  label: string;
  host: string;
  port: string;
  socket: string;
  database: string;
  username: string;
  password: string;
  charset: MariaDbCharset;
  tlsMode: MariaDbTlsMode;
  maxConnections: string;
  allowWrites: boolean;
  notes: string;
}

function createDefaultForm(presetId: HostingProviderPresetId = 'ionos'): ProfileFormState {
  const preset =
    HOSTING_PROVIDER_PRESETS.find((p) => p.id === presetId) ?? HOSTING_PROVIDER_PRESETS[0];
  return {
    presetId: preset.id,
    provider: preset.label,
    alias: '',
    label: '',
    host: preset.defaultHost,
    port: String(preset.defaultPort),
    socket: '',
    database: '',
    username: '',
    password: '',
    charset: 'utf8mb4',
    tlsMode: preset.tlsRecommendation,
    maxConnections: '15',
    allowWrites: true,
    notes: '',
  };
}

export default function MariaDbCredentialsTab({
  profiles,
  remoteProfiles,
  grants,
  remoteGrants,
  loading,
  activeHost,
  token,
  templateDraft,
  onClearTemplateDraft,
  onRefresh,
  onRefreshRemote,
  onOpenAccessForDatabase,
  onOpenExplorerForAlias,
  onOpenGuide,
  onNavigate,
}: MariaDbCredentialsTabProps) {
  const [formOpen, setFormOpen] = useState(() => Boolean(templateDraft));
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<ProfileFormState>(() => {
    const base = createDefaultForm('ionos');
    if (!templateDraft) return base;
    return {
      ...base,
      alias: templateDraft.templateProfile.alias,
      label: templateDraft.templateProfile.label,
      database: templateDraft.templateProfile.database,
      allowWrites: templateDraft.templateProfile.allowWrites,
      notes: templateDraft.templateProfile.notes,
    };
  });
  const [showPassword, setShowPassword] = useState(false);
  const [formErrors, setFormErrors] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(() =>
    templateDraft
      ? {
          kind: 'success',
          text: `Loaded "${templateDraft.title}" template. Enter your hosting MariaDB host, username, and password to save.`,
        }
      : null
  );

  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [syncAfterSave, setSyncAfterSave] = useState<boolean>(true);
  const [testingRemoteAlias, setTestingRemoteAlias] = useState<string | null>(null);
  const [remoteTestResults, setRemoteTestResults] = useState<
    Record<string, { ok: boolean; message: string }>
  >({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [showConfigSnippet, setShowConfigSnippet] = useState(false);
  const [copiedSnippet, setCopiedSnippet] = useState(false);

  // Quick-paste hosting snippet state (client-side only, cleared on close/submit)
  const [quickPasteOpen, setQuickPasteOpen] = useState(true);
  const [quickPasteText, setQuickPasteText] = useState('');
  const [quickPasteFeedback, setQuickPasteFeedback] = useState<{
    kind: 'success' | 'warn' | 'error';
    text: string;
  } | null>(null);
  const passwordInputRef = useRef<HTMLInputElement | null>(null);

  const selectedPreset = useMemo(
    () =>
      HOSTING_PROVIDER_PRESETS.find((p) => p.id === form.presetId) ?? HOSTING_PROVIDER_PRESETS[0],
    [form.presetId]
  );

  const remoteOnlyProfiles = useMemo(() => {
    const localAliases = new Set(profiles.map((p) => p.alias.toLowerCase()));
    return remoteProfiles.filter((r) => !localAliases.has(r.alias.toLowerCase()));
  }, [profiles, remoteProfiles]);

  const hasPasswordEdgeSpaces =
    form.password.length > 0 && form.password !== form.password.trim();

  const mergedGrants = useMemo(
    () => mergeMariaDbAccessGrants(grants, remoteGrants),
    [grants, remoteGrants]
  );

  const kpiStats = useMemo(() => {
    const siteGrants = mergedGrants.filter((g) => g.targetType === 'site' && g.enabled).length;
    const workspaceGrants = mergedGrants.filter(
      (g) => g.targetType === 'workspace' && g.enabled
    ).length;
    let totalChecks = 0;
    let passingChecks = 0;
    for (const p of profiles) {
      const checks = evaluateMariaDbSecurityPosture(p);
      totalChecks += checks.length;
      passingChecks += checks.filter((c) => c.status === 'pass').length;
    }
    return {
      dbCount: profiles.length + remoteOnlyProfiles.length,
      remoteOnlyCount: remoteOnlyProfiles.length,
      siteGrants,
      workspaceGrants,
      totalChecks,
      passingChecks,
    };
  }, [profiles, remoteOnlyProfiles.length, mergedGrants]);

  const configSnippet = useMemo(
    () => generateMariaDbConfigPhpSnippet(profiles, grants),
    [profiles, grants]
  );

  function handleApplyPreset(presetId: HostingProviderPresetId) {
    const preset =
      HOSTING_PROVIDER_PRESETS.find((p) => p.id === presetId) ?? HOSTING_PROVIDER_PRESETS[0];
    setForm((prev) => ({
      ...prev,
      presetId: preset.id,
      provider: preset.label,
      host: preset.defaultHost,
      port: String(preset.defaultPort),
      tlsMode: preset.tlsRecommendation,
    }));
  }

  function openCreateForm() {
    setEditingId(null);
    setForm(createDefaultForm('ionos'));
    setShowPassword(false);
    setFormErrors([]);
    setBanner(null);
    setQuickPasteOpen(true);
    setQuickPasteText('');
    setQuickPasteFeedback(null);
    setFormOpen(true);
  }

  function openEditForm(profile: MariaDbPublicProfile) {
    const matchedPreset =
      HOSTING_PROVIDER_PRESETS.find(
        (p) => p.label.toLowerCase() === profile.provider.toLowerCase()
      )?.id ?? 'custom';
    setEditingId(profile.id);
    setForm({
      presetId: matchedPreset,
      provider: profile.provider,
      alias: profile.alias,
      label: profile.label,
      host: profile.host,
      port: String(profile.port),
      socket: profile.socket,
      database: profile.database,
      username: profile.username,
      password: '',
      charset: profile.charset,
      tlsMode: profile.tlsMode,
      maxConnections: String(profile.maxConnections),
      allowWrites: profile.allowWrites,
      notes: profile.notes,
    });
    setShowPassword(false);
    setFormErrors([]);
    setBanner(null);
    setQuickPasteOpen(false);
    setQuickPasteText('');
    setQuickPasteFeedback(null);
    setFormOpen(true);
  }

  function openRotateFromRemote(remote: RemoteMariaDbHostRecord) {
    const lowerHost = (remote.host || '').toLowerCase();
    const matchedPreset: HostingProviderPresetId =
      HOSTING_PROVIDER_PRESETS.find(
        (p) => p.label.toLowerCase() === (remote.provider || '').toLowerCase()
      )?.id ??
      (lowerHost.includes('hosting-data.io') || lowerHost.includes('1and1.')
        ? 'ionos'
        : lowerHost.endsWith('.mysql.db') || lowerHost.includes('.ovh.')
          ? 'ovh'
          : 'custom');

    setEditingId(null);
    setForm({
      presetId: matchedPreset,
      provider: remote.provider || 'Shared Hosting',
      alias: remote.alias,
      label: remote.label || remote.alias,
      host: remote.host || 'localhost',
      port: String(remote.port || 3306),
      socket: remote.socket || '',
      database: remote.database || '',
      username: remote.username || '',
      password: '',
      charset: remote.charset || 'utf8mb4',
      tlsMode: remote.tls_mode || 'preferred',
      maxConnections: String(remote.max_connections || 15),
      allowWrites: Boolean(remote.allow_writes),
      notes: remote.notes || '',
    });
    setShowPassword(false);
    setFormErrors([]);
    setQuickPasteOpen(false);
    setQuickPasteText('');
    setQuickPasteFeedback(null);
    setSyncAfterSave(true);
    setFormOpen(true);
    setBanner({
      kind: 'success',
      text: `Loaded "${remote.alias}" from ${activeHost?.name || 'PHP host'}. Enter the MariaDB password below and save to sync & verify.`,
    });
    setTimeout(() => {
      passwordInputRef.current?.focus();
    }, 50);
  }

  function closeForm() {
    setFormOpen(false);
    setEditingId(null);
    setFormErrors([]);
    setBanner(null);
    setQuickPasteText('');
    setQuickPasteFeedback(null);
    if (templateDraft) onClearTemplateDraft();
  }

  function applyQuickPasteSnippet(rawText: string) {
    const parsed = parseMariaDbCredentialsSnippet(rawText);
    if (parsed.matchedFields.length === 0) {
      setQuickPasteFeedback({
        kind: 'error',
        text: 'No MariaDB credentials detected. Paste an IONOS PHP define(...) block, PHP variables, .env lines, or a mysql:// connection URL.',
      });
      return;
    }

    const detectedPreset = parsed.presetId
      ? HOSTING_PROVIDER_PRESETS.find((p) => p.id === parsed.presetId)
      : undefined;

    setForm((prev) => {
      const nextHost = parsed.host ?? prev.host;
      const nextDatabase = parsed.database ?? prev.database;
      const nextPresetId = detectedPreset?.id ?? prev.presetId;
      const nextProvider = detectedPreset?.label ?? prev.provider;
      const isLoopback =
        nextHost.toLowerCase() === 'localhost' || nextHost === '127.0.0.1' || Boolean(parsed.socket);
      const nextTlsMode = detectedPreset
        ? detectedPreset.tlsRecommendation
        : isLoopback
          ? 'disabled'
          : prev.tlsMode;

      const suggestedAlias =
        !prev.alias.trim() && nextDatabase ? normalizeMariaDbAlias(nextDatabase) : prev.alias;
      const suggestedLabel =
        !prev.label.trim() && nextDatabase
          ? `${detectedPreset ? detectedPreset.label.split(' ')[0] : 'MariaDB'} (${nextDatabase})`
          : prev.label;

      return {
        ...prev,
        presetId: nextPresetId,
        provider: nextProvider,
        alias: suggestedAlias,
        label: suggestedLabel,
        host: nextHost,
        port: parsed.port !== undefined ? String(parsed.port) : prev.port,
        socket: parsed.socket ?? prev.socket,
        database: nextDatabase,
        username: parsed.username ?? prev.username,
        password: parsed.password ?? prev.password,
        charset: parsed.charset ?? prev.charset,
        tlsMode: nextTlsMode,
      };
    });

    setFormErrors([]);
    const providerNote = detectedPreset ? ` · detected ${detectedPreset.label}` : '';
    if (parsed.passwordPlaceholderDetected) {
      setQuickPasteFeedback({
        kind: 'warn',
        text: `Filled ${parsed.matchedFields.join(', ')}${providerNote}. Password placeholder skipped — enter your real MariaDB password below.`,
      });
      setTimeout(() => {
        passwordInputRef.current?.focus();
      }, 40);
    } else {
      setQuickPasteFeedback({
        kind: 'success',
        text: `Filled ${parsed.matchedFields.join(', ')}${providerNote}. Review alias & label, then save.`,
      });
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBanner(null);

    const payload = {
      alias: form.alias.trim().toLowerCase(),
      label: form.label.trim(),
      hostId: activeHost?.id,
      provider: form.provider.trim() || selectedPreset.label,
      host: form.host.trim(),
      port: Number(form.port || 3306),
      socket: form.socket.trim(),
      database: form.database.trim(),
      username: form.username.trim(),
      password: form.password,
      charset: form.charset,
      tlsMode: form.tlsMode,
      maxConnections: Number(form.maxConnections || 15),
      allowWrites: form.allowWrites,
      notes: form.notes.trim(),
    };

    const validation = validateMariaDbProfileInput(payload, {
      requirePassword: editingId === null,
    });
    if (!validation.ok) {
      setFormErrors(validation.errors);
      return;
    }

    setFormErrors([]);
    setSubmitting(true);
    try {
      const url = editingId ? `/api/mariadb/${encodeURIComponent(editingId)}` : '/api/mariadb';
      const method = editingId ? 'PATCH' : 'POST';
      const res = await fetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(validation.value),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setFormErrors(
          Array.isArray(data.errors)
            ? data.errors
            : [data.error || 'Could not save MariaDB profile.']
        );
        return;
      }

      const savedId: string | undefined =
        typeof data.database?.id === 'string' ? data.database.id : editingId || undefined;
      const wasEditing = Boolean(editingId);

      if (activeHost && syncAfterSave && savedId) {
        const syncRes = await fetch(`/api/mariadb/${encodeURIComponent(savedId)}/sync`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            hostId: activeHost.id,
            mode: 'sync_and_test',
          }),
        });
        const syncData = await syncRes.json();
        await Promise.all([onRefresh(), onRefreshRemote()]);
        if (templateDraft) onClearTemplateDraft();
        setFormOpen(false);
        setEditingId(null);
        setQuickPasteText('');
        setQuickPasteFeedback(null);

        if (!syncRes.ok || !syncData.ok) {
          setBanner({
            kind: 'error',
            text: `Saved "${validation.value.alias}", but live connection test on ${activeHost.name} failed: ${syncData.error || syncData.testResult?.message || 'Check host, username, and password.'}`,
          });
          return;
        }

        const testOk = Boolean(syncData.testResult?.connected ?? syncData.testResult?.ok);
        const version = syncData.testResult?.server_version
          ? ` (${syncData.testResult.server_version}${typeof syncData.testResult?.latency_ms === 'number' ? `, ${syncData.testResult.latency_ms} ms` : ''})`
          : '';
        setBanner({
          kind: testOk ? 'success' : 'error',
          text: testOk
            ? `${wasEditing ? 'Updated' : 'Saved'}, synced, and verified "${validation.value.alias}" on ${activeHost.name}${version}.`
            : `Saved & synced "${validation.value.alias}" to ${activeHost.name}, but connection test failed: ${syncData.testResult?.message || 'Check credentials.'}`,
        });
        return;
      }

      await onRefresh();
      if (templateDraft) onClearTemplateDraft();
      setFormOpen(false);
      setEditingId(null);
      setQuickPasteText('');
      setQuickPasteFeedback(null);
      setBanner({
        kind: 'success',
        text: wasEditing
          ? `Updated MariaDB profile "${validation.value.alias}" locally. Click Sync & Test to push changes to your PHP host.`
          : `Saved MariaDB profile "${validation.value.alias}" (password encrypted at rest with AES-256-GCM).`,
      });
    } catch {
      setFormErrors(['Network error while saving MariaDB credentials.']);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(profile: MariaDbPublicProfile) {
    setDeletingId(profile.id);
    setBanner(null);
    try {
      const res = await fetch(`/api/mariadb/${encodeURIComponent(profile.id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setBanner({ kind: 'error', text: data.error || 'Could not delete MariaDB profile.' });
        return;
      }
      setConfirmDeleteId(null);
      await onRefresh();
      setBanner({
        kind: 'success',
        text: `Removed MariaDB profile "${profile.alias}" and its associated access grants.`,
      });
    } catch {
      setBanner({ kind: 'error', text: 'Network error while deleting MariaDB profile.' });
    } finally {
      setDeletingId(null);
    }
  }

  async function handleSyncAndTest(profile: MariaDbPublicProfile) {
    if (!activeHost) return;
    setSyncingId(profile.id);
    setBanner(null);
    try {
      const res = await fetch(`/api/mariadb/${encodeURIComponent(profile.id)}/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          hostId: activeHost.id,
          mode: 'sync_and_test',
        }),
      });
      const data = await res.json();
      await Promise.all([onRefresh(), onRefreshRemote()]);
      if (!res.ok || !data.ok) {
        setBanner({
          kind: 'error',
          text:
            data.error ||
            data.testResult?.message ||
            `Could not sync or connect "${profile.alias}" on ${activeHost.name}.`,
        });
        return;
      }

      const testOk = Boolean(data.testResult?.connected ?? data.testResult?.ok);
      const grantsCount = data.syncedGrants ?? data.grantsSynced ?? 0;
      const version = data.testResult?.server_version
        ? ` (${data.testResult.server_version}${typeof data.testResult?.latency_ms === 'number' ? `, ${data.testResult.latency_ms} ms` : ''})`
        : '';
      setBanner({
        kind: testOk ? 'success' : 'error',
        text: testOk
          ? `Synced "${profile.alias}" (${grantsCount} grant${grantsCount === 1 ? '' : 's'}) and verified live MariaDB connection on ${activeHost.name}${version}.`
          : `Synced "${profile.alias}" to ${activeHost.name}, but live DB connection test failed: ${data.testResult?.message || 'Check host/credentials.'}`,
      });
    } catch {
      setBanner({ kind: 'error', text: 'Network error while syncing MariaDB profile to host.' });
    } finally {
      setSyncingId(null);
    }
  }

  async function handleTestRemoteAlias(remote: RemoteMariaDbHostRecord) {
    if (!activeHost) return;
    setTestingRemoteAlias(remote.alias);
    setBanner(null);
    try {
      const res = await callHostProxy({
        hostId: activeHost.id,
        token,
        action: 'db.mariadb.test',
        payload: { alias: remote.alias },
      });
      if (!res.ok) {
        const msg = res.error || `Connection test failed for "${remote.alias}".`;
        setRemoteTestResults((prev) => ({
          ...prev,
          [remote.alias]: { ok: false, message: msg },
        }));
        setBanner({
          kind: 'error',
          text: `Live connection test for "${remote.alias}" on ${activeHost.name} failed: ${msg}`,
        });
        return;
      }
      const connected = Boolean(res.data?.connected ?? true);
      const version =
        typeof res.data?.server_version === 'string' ? res.data.server_version : 'MariaDB';
      const latency =
        typeof res.data?.latency_ms === 'number' ? `, ${res.data.latency_ms} ms` : '';
      const okMsg = `Connected (${version}${latency})`;
      setRemoteTestResults((prev) => ({
        ...prev,
        [remote.alias]: { ok: connected, message: okMsg },
      }));
      setBanner({
        kind: connected ? 'success' : 'error',
        text: connected
          ? `Verified live MariaDB connection for "${remote.alias}" on ${activeHost.name} (${version}${latency}).`
          : `MariaDB test for "${remote.alias}" did not report connected status.`,
      });
    } catch {
      setBanner({ kind: 'error', text: 'Network error while testing remote MariaDB alias.' });
    } finally {
      setTestingRemoteAlias(null);
    }
  }

  async function handleCopySnippet() {
    try {
      await navigator.clipboard.writeText(configSnippet);
      setCopiedSnippet(true);
      setTimeout(() => setCopiedSnippet(false), 1800);
    } catch {
      setCopiedSnippet(true);
      setTimeout(() => setCopiedSnippet(false), 1800);
    }
  }

  return (
    <div className="space-y-5">
      {/* 4-Column Flat KPI Strip */}
      <section
        aria-label="MariaDB registry summary"
        className="bg-white border border-slate-200 rounded-xl grid grid-cols-2 lg:grid-cols-4"
      >
        <div className="p-4 border-b border-r border-slate-200 lg:border-b-0">
          <div className="text-xs text-slate-500">MariaDB Databases</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900">
            {kpiStats.dbCount}
          </div>
          <div className="mt-0.5 text-xs text-slate-500">
            {kpiStats.remoteOnlyCount > 0
              ? `${kpiStats.remoteOnlyCount} synced on PHP host`
              : 'AES-256-GCM vault'}
          </div>
        </div>
        <div className="p-4 border-b border-slate-200 lg:border-b-0 lg:border-r">
          <div className="text-xs text-slate-500">Active Site Grants</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-blue-700">
            {kpiStats.siteGrants}
          </div>
          <div className="mt-0.5 text-xs text-slate-500">Domain &amp; plugin bindings</div>
        </div>
        <div className="p-4 border-r border-slate-200">
          <div className="text-xs text-slate-500">Active Workspace Grants</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900">
            {kpiStats.workspaceGrants}
          </div>
          <div className="mt-0.5 text-xs text-slate-500">Member &amp; MCP bindings</div>
        </div>
        <div className="p-4">
          <div className="text-xs text-slate-500">Security Posture</div>
          <div
            className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
              kpiStats.totalChecks === 0
                ? 'text-slate-400'
                : kpiStats.passingChecks === kpiStats.totalChecks
                  ? 'text-emerald-700'
                  : 'text-amber-700'
            }`}
          >
            {kpiStats.totalChecks === 0
              ? '—'
              : `${kpiStats.passingChecks}/${kpiStats.totalChecks}`}
          </div>
          <div className="mt-0.5 text-xs text-slate-500">utf8mb4 · scoped user · TLS</div>
        </div>
      </section>

      {/* Subtle Host Status Notice */}
      {!activeHost && (
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-600">
          <div>
            Credentials are stored encrypted in the PapiHost Control Plane. Connect a shared PHP
            host whenever you are ready to sync and test connections live.
          </div>
          <button
            type="button"
            onClick={() => onNavigate('hosts')}
            className="text-blue-700 hover:text-blue-800 font-medium whitespace-nowrap shrink-0 text-left sm:text-right"
          >
            Connect PHP Host &rarr;
          </button>
        </div>
      )}

      {/* Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-slate-600">
          Store shared-hosting MariaDB credentials once, then grant scoped access per site or
          workspace.
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowConfigSnippet((v) => !v)}
            className="h-9 px-3.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>{showConfigSnippet ? 'Hide config.php' : 'Export config.php'}</span>
          </button>
          <button
            type="button"
            onClick={() => (formOpen && !editingId ? closeForm() : openCreateForm())}
            className="h-9 px-3.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add MariaDB Database</span>
          </button>
        </div>
      </div>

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

      {/* Export config.php Drawer */}
      {showConfigSnippet && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Safe php-src/config/config.php Export
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Passwords are referenced via <span className="font-mono">getenv()</span> so raw
                secrets are never written to exported files.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleCopySnippet()}
              className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              {copiedSnippet ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedSnippet ? 'Copied' : 'Copy Snippet'}</span>
            </button>
          </div>
          <pre className="p-4 bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed overflow-x-auto max-h-80">
            {configSnippet}
          </pre>
        </section>
      )}

      {/* Add / Edit MariaDB Form */}
      {formOpen && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">
                {editingId ? `Edit MariaDB Database (${form.alias})` : 'Register MariaDB Database'}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Credentials are validated and encrypted with AES-256-GCM before being saved.
              </p>
            </div>
            <button
              type="button"
              onClick={closeForm}
              aria-label="Close MariaDB form"
              className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <form onSubmit={handleSubmit} noValidate className="p-5 space-y-5">
            {formErrors.length > 0 && (
              <div
                role="alert"
                className="bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-xs text-red-700 space-y-1"
              >
                <div className="font-semibold">Please fix the following before saving:</div>
                <ul className="list-disc pl-4 space-y-0.5">
                  {formErrors.map((err) => (
                    <li key={err}>{err}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Quick Paste Hosting Snippet Importer (IONOS PHP define / .env / DSN) */}
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <ClipboardPaste className="w-4 h-4 text-blue-600 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900">
                      Quick Fill: Paste IONOS / Hosting PHP Block
                    </div>
                    <p className="text-[11px] text-slate-500">
                      Paste a PHP <span className="font-mono">define(&apos;DB_NAME&apos;, ...)</span>{' '}
                      block, PHP variables, <span className="font-mono">.env</span> lines, or{' '}
                      <span className="font-mono">mysql://</span> URL to auto-fill fields instantly.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setQuickPasteOpen((v) => !v)}
                  className="h-7 px-2.5 bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 text-[11px] font-medium rounded-md whitespace-nowrap shrink-0"
                >
                  {quickPasteOpen ? 'Hide Importer' : 'Paste Code Block'}
                </button>
              </div>

              {quickPasteOpen && (
                <div className="space-y-2.5">
                  <textarea
                    id="mariadb-quick-paste"
                    rows={4}
                    spellCheck={false}
                    value={quickPasteText}
                    onChange={(e) => {
                      setQuickPasteText(e.target.value);
                      if (quickPasteFeedback) setQuickPasteFeedback(null);
                    }}
                    onPaste={(e) => {
                      const pasted = e.clipboardData?.getData('text');
                      if (pasted && pasted.trim().length > 10) {
                        setTimeout(() => applyQuickPasteSnippet(pasted), 0);
                      }
                    }}
                    placeholder={`define( 'DB_NAME', 'dbs12345678' );\ndefine( 'DB_USER', 'dbu1234567' );\ndefine( 'DB_PASSWORD', '<Veuillez saisir ici votre mot de passe.>' );\ndefine( 'DB_HOST', 'db5000000000.hosting-data.io' );`}
                    className="w-full p-2.5 font-mono text-xs bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
                  />

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={!quickPasteText.trim()}
                        onClick={() => applyQuickPasteSnippet(quickPasteText)}
                        className="h-8 px-3 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>Parse &amp; Fill Fields</span>
                      </button>
                      {quickPasteText && (
                        <button
                          type="button"
                          onClick={() => {
                            setQuickPasteText('');
                            setQuickPasteFeedback(null);
                          }}
                          className="h-8 px-2.5 bg-white hover:bg-slate-100 border border-slate-300 text-slate-600 text-xs font-medium rounded-md whitespace-nowrap"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    <span className="text-[11px] text-slate-500">
                      Parsed locally in your browser · placeholder passwords are skipped automatically.
                    </span>
                  </div>

                  {quickPasteFeedback && (
                    <div
                      role="status"
                      className={`px-3 py-2 rounded-md border text-xs ${
                        quickPasteFeedback.kind === 'success'
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                          : quickPasteFeedback.kind === 'warn'
                            ? 'bg-amber-50 border-amber-200 text-amber-800'
                            : 'bg-red-50 border-red-200 text-red-700'
                      }`}
                    >
                      {quickPasteFeedback.text}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Hosting Provider Preset Selector */}
            <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
              <div className="md:col-span-5">
                <label
                  htmlFor="mariadb-provider-preset"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Shared Hosting Provider Preset
                </label>
                <select
                  id="mariadb-provider-preset"
                  value={form.presetId}
                  onChange={(e) => handleApplyPreset(e.target.value as HostingProviderPresetId)}
                  className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                >
                  {HOSTING_PROVIDER_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="md:col-span-7 text-xs text-slate-500 leading-relaxed">
                <span className="font-medium text-slate-700">Provider note:</span>{' '}
                {selectedPreset.maxConnectionsNote}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
              <div className="md:col-span-4">
                <label
                  htmlFor="mariadb-alias"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Database Alias *
                </label>
                <input
                  id="mariadb-alias"
                  type="text"
                  autoComplete="off"
                  data-lpignore="true"
                  value={form.alias}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, alias: e.target.value }))
                  }
                  onBlur={() =>
                    setForm((prev) => ({
                      ...prev,
                      alias: prev.alias ? normalizeMariaDbAlias(prev.alias) : '',
                    }))
                  }
                  placeholder="shop_prod"
                  className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                />
              </div>

              <div className="md:col-span-8">
                <label
                  htmlFor="mariadb-label"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Display Label *
                </label>
                <input
                  id="mariadb-label"
                  type="text"
                  autoComplete="off"
                  value={form.label}
                  onChange={(e) => setForm((prev) => ({ ...prev, label: e.target.value }))}
                  placeholder="Production Storefront & Orders"
                  className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                />
              </div>

              <div className="md:col-span-6">
                <label
                  htmlFor="mariadb-host"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  MariaDB Hostname *
                </label>
                <input
                  id="mariadb-host"
                  type="text"
                  autoComplete="off"
                  data-lpignore="true"
                  value={form.host}
                  onChange={(e) => setForm((prev) => ({ ...prev, host: e.target.value }))}
                  placeholder={selectedPreset.defaultHost}
                  className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                />
                <p className="mt-1 text-[11px] text-slate-500">{selectedPreset.hostHint}</p>
              </div>

              <div className="md:col-span-2">
                <label
                  htmlFor="mariadb-port"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Port *
                </label>
                <input
                  id="mariadb-port"
                  type="number"
                  min={1}
                  max={65535}
                  value={form.port}
                  onChange={(e) => setForm((prev) => ({ ...prev, port: e.target.value }))}
                  className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                />
              </div>

              <div className="md:col-span-4">
                <label
                  htmlFor="mariadb-database"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Database Name *
                </label>
                <input
                  id="mariadb-database"
                  type="text"
                  autoComplete="off"
                  data-lpignore="true"
                  value={form.database}
                  onChange={(e) => setForm((prev) => ({ ...prev, database: e.target.value }))}
                  placeholder={selectedPreset.dbNameHint}
                  className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                />
              </div>

              <div className="md:col-span-4">
                <label
                  htmlFor="mariadb-username"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Username *
                </label>
                <input
                  id="mariadb-username"
                  type="text"
                  autoComplete="off"
                  data-lpignore="true"
                  value={form.username}
                  onChange={(e) => setForm((prev) => ({ ...prev, username: e.target.value }))}
                  placeholder={selectedPreset.userHint}
                  className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                />
              </div>

              <div className="md:col-span-5">
                <label
                  htmlFor="mariadb-password"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Password {editingId ? '(leave blank to keep existing)' : '*'}
                </label>
                <div className="relative">
                  <input
                    ref={passwordInputRef}
                    id="mariadb-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    data-lpignore="true"
                    value={form.password}
                    onChange={(e) => setForm((prev) => ({ ...prev, password: e.target.value }))}
                    placeholder={
                      editingId
                        ? 'Stored encrypted — enter new value to rotate'
                        : 'Enter hosting MariaDB password'
                    }
                    className="w-full h-9 pl-3 pr-9 font-mono text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  >
                    {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
                {hasPasswordEdgeSpaces && (
                  <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1">
                    <span>Leading/trailing spaces detected (can cause 1045 Access denied).</span>
                    <button
                      type="button"
                      onClick={() =>
                        setForm((prev) => ({ ...prev, password: prev.password.trim() }))
                      }
                      className="font-semibold underline hover:text-amber-950 whitespace-nowrap shrink-0"
                    >
                      Trim spaces
                    </button>
                  </div>
                )}
              </div>

              <div className="md:col-span-3">
                <label
                  htmlFor="mariadb-socket"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Unix Socket (Optional)
                </label>
                <input
                  id="mariadb-socket"
                  type="text"
                  autoComplete="off"
                  data-lpignore="true"
                  value={form.socket}
                  onChange={(e) => setForm((prev) => ({ ...prev, socket: e.target.value }))}
                  placeholder="/run/mysqld/mysqld.sock"
                  className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                />
              </div>

              <div className="md:col-span-3">
                <label
                  htmlFor="mariadb-charset"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Charset
                </label>
                <select
                  id="mariadb-charset"
                  value={form.charset}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, charset: e.target.value as MariaDbCharset }))
                  }
                  className="w-full h-9 px-2.5 font-mono text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                >
                  <option value="utf8mb4">utf8mb4 (Recommended)</option>
                  <option value="utf8mb3">utf8mb3 (Legacy)</option>
                  <option value="latin1">latin1 (Legacy)</option>
                </select>
              </div>

              <div className="md:col-span-3">
                <label
                  htmlFor="mariadb-tls"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  TLS Mode
                </label>
                <select
                  id="mariadb-tls"
                  value={form.tlsMode}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, tlsMode: e.target.value as MariaDbTlsMode }))
                  }
                  className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                >
                  <option value="preferred">Preferred</option>
                  <option value="required">Required (Strict TLS)</option>
                  <option value="disabled">Disabled (Loopback/Local)</option>
                </select>
              </div>

              <div className="md:col-span-2">
                <label
                  htmlFor="mariadb-max-conn"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Max Connections
                </label>
                <input
                  id="mariadb-max-conn"
                  type="number"
                  min={1}
                  max={500}
                  value={form.maxConnections}
                  onChange={(e) => setForm((prev) => ({ ...prev, maxConnections: e.target.value }))}
                  className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                />
              </div>

              <div className="md:col-span-4 flex items-end pb-1">
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={form.allowWrites}
                    onChange={(e) => setForm((prev) => ({ ...prev, allowWrites: e.target.checked }))}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                  />
                  <span>Allow writes (uncheck to lock DB globally read-only)</span>
                </label>
              </div>

              <div className="md:col-span-12">
                <label
                  htmlFor="mariadb-notes"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Operational Notes (Optional)
                </label>
                <input
                  id="mariadb-notes"
                  type="text"
                  value={form.notes}
                  onChange={(e) => setForm((prev) => ({ ...prev, notes: e.target.value }))}
                  placeholder="e.g. IONOS plan 2 GB InnoDB database for shop.applh.com orders"
                  className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                />
              </div>
            </div>

            <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
              {activeHost ? (
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                  <input
                    id="mariadb-sync-after-save"
                    type="checkbox"
                    checked={syncAfterSave}
                    onChange={(e) => setSyncAfterSave(e.target.checked)}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                  />
                  <span>
                    Sync &amp; test on <span className="font-medium text-slate-900">{activeHost.name}</span> immediately after saving
                  </span>
                </label>
              ) : (
                <span className="text-xs text-slate-500">
                  Connect a PHP host to sync and verify credentials live.
                </span>
              )}

              <div className="flex items-center gap-2.5 ml-auto">
                <button
                  type="button"
                  onClick={closeForm}
                  className="h-9 px-4 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg transition-colors whitespace-nowrap"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="h-9 px-4 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap"
                >
                  {submitting
                    ? activeHost && syncAfterSave
                      ? 'Saving & Testing...'
                      : 'Encrypting & Saving...'
                    : editingId
                      ? activeHost && syncAfterSave
                        ? 'Save & Sync Changes'
                        : 'Save Changes'
                      : activeHost && syncAfterSave
                        ? 'Save, Sync & Test'
                        : 'Save MariaDB Credentials'}
                </button>
              </div>
            </div>
          </form>
        </section>
      )}

      {/* Registered MariaDB Profiles */}
      {loading ? (
        <section className="bg-white border border-slate-200 rounded-xl p-10 text-center text-xs text-slate-500">
          Loading encrypted MariaDB registry...
        </section>
      ) : profiles.length === 0 && remoteOnlyProfiles.length === 0 ? (
        <section className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
          <Database className="w-7 h-7 text-slate-400 mx-auto" />
          <div className="space-y-1">
            <h2 className="font-display text-base font-semibold text-slate-900">
              No MariaDB databases registered yet
            </h2>
            <p className="text-xs text-slate-600 max-w-md mx-auto leading-relaxed">
              Add credentials for MariaDB databases created in IONOS, cPanel, OVH, Hostinger, or
              Plesk, then assign granular site and workspace access grants.
            </p>
          </div>
          <div className="pt-1 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={openCreateForm}
              className="h-9 px-4 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add First MariaDB Database</span>
            </button>
            <button
              type="button"
              onClick={onOpenGuide}
              className="h-9 px-4 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg transition-colors whitespace-nowrap"
            >
              Browse Use-Case Templates
            </button>
          </div>
        </section>
      ) : profiles.length === 0 ? null : (
        <section className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-200">
          {profiles.map((profile) => {
            const dbGrants = grants.filter((g) => g.databaseId === profile.id);
            const activeSites = dbGrants.filter((g) => g.targetType === 'site' && g.enabled).length;
            const activeWorkspaces = dbGrants.filter(
              (g) => g.targetType === 'workspace' && g.enabled
            ).length;
            const posture = evaluateMariaDbSecurityPosture(profile);
            const warnings = posture.filter((c) => c.status === 'warn');
            const dsnPreview = buildMariaDbDsnPreview(profile);

            return (
              <article key={profile.id} className="p-5 space-y-3.5">
                <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span className="font-mono font-semibold text-blue-700">
                        {profile.alias}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{profile.provider}</span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          profile.allowWrites
                            ? 'text-slate-700 font-medium'
                            : 'text-amber-700 font-medium'
                        }
                      >
                        {profile.allowWrites ? 'Read & Write' : 'Global Read-Only'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        {activeSites} site{activeSites === 1 ? '' : 's'} · {activeWorkspaces}{' '}
                        workspace{activeWorkspaces === 1 ? '' : 's'}
                      </span>
                    </div>

                    <h3 className="font-display text-base font-semibold text-slate-900">
                      {profile.label}
                    </h3>

                    <div className="font-mono text-xs text-slate-600 break-all">{dsnPreview}</div>
                  </div>

                  {/* Row Actions */}
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {activeHost && (
                      <button
                        type="button"
                        disabled={syncingId === profile.id}
                        onClick={() => void handleSyncAndTest(profile)}
                        className="h-8 px-3 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${syncingId === profile.id ? 'animate-spin' : ''}`}
                        />
                        <span>{syncingId === profile.id ? 'Syncing...' : 'Sync & Test'}</span>
                      </button>
                    )}

                    {activeHost && (
                      <button
                        type="button"
                        onClick={() => onOpenExplorerForAlias(profile.alias)}
                        className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Terminal className="w-3.5 h-3.5" />
                        <span>SQL Explorer</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onOpenAccessForDatabase(profile.id)}
                      className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Users className="w-3.5 h-3.5" />
                      <span>Manage Access</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => openEditForm(profile)}
                      className="h-8 px-2.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-md inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      <span>Edit</span>
                    </button>

                    {confirmDeleteId === profile.id ? (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={deletingId === profile.id}
                          onClick={() => void handleDelete(profile)}
                          className="h-8 px-2.5 bg-red-600 hover:bg-red-700 text-white text-xs font-medium rounded-md whitespace-nowrap"
                        >
                          {deletingId === profile.id ? 'Deleting...' : 'Confirm Delete'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="h-8 px-2.5 bg-white border border-slate-300 text-slate-600 text-xs font-medium rounded-md whitespace-nowrap"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(profile.id)}
                        aria-label={`Delete ${profile.alias}`}
                        className="h-8 px-2.5 bg-white hover:bg-red-50 border border-slate-300 hover:border-red-200 text-slate-600 hover:text-red-700 text-xs font-medium rounded-md inline-flex items-center gap-1 whitespace-nowrap"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Metadata & Security Posture Strip */}
                <div className="pt-3 border-t border-slate-100 grid grid-cols-1 md:grid-cols-12 gap-3 text-xs items-center">
                  <div className="md:col-span-6 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-slate-600">
                    <span className="whitespace-nowrap">
                      User: <span className="font-mono text-slate-900">{profile.username}</span>
                    </span>
                    <span className="text-slate-300" aria-hidden="true">·</span>
                    <span className="whitespace-nowrap">
                      Secret:{' '}
                      <span className="font-mono text-slate-700">
                        {profile.passwordPreview || 'encrypted'}
                      </span>
                    </span>
                    <span className="text-slate-300" aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums whitespace-nowrap">
                      TLS {profile.tlsMode} · max {profile.maxConnections} conn
                    </span>
                  </div>

                  <div className="md:col-span-3 flex items-center gap-1.5">
                    {warnings.length === 0 ? (
                      <span className="inline-flex items-center gap-1.5 text-emerald-700 font-medium whitespace-nowrap">
                        <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                        <span>All {posture.length} security checks passing</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-amber-700 font-medium">
                        <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {warnings.length} advisory: {warnings.map((w) => w.label).join(', ')}
                        </span>
                      </span>
                    )}
                  </div>

                  <div className="md:col-span-3 md:text-right text-slate-500 font-mono tabular-nums whitespace-nowrap">
                    {profile.lastTestStatus === 'ok' ? (
                      <span className="text-emerald-700">
                        Tested OK{profile.lastServerVersion ? ` · ${profile.lastServerVersion}` : ''}
                      </span>
                    ) : profile.lastTestStatus === 'error' ? (
                      <span className="text-red-700" title={profile.lastTestMessage}>
                        Test failed
                      </span>
                    ) : (
                      <span>Not tested on PHP host</span>
                    )}
                  </div>
                </div>

                {profile.notes && (
                  <p className="text-xs text-slate-500 leading-relaxed">{profile.notes}</p>
                )}
              </article>
            );
          })}
        </section>
      )}

      {/* Synced on PHP Host Vault (live discovery from storage/data/mariadb.sqlite or config.php) */}
      {activeHost && remoteOnlyProfiles.length > 0 && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Synced on {activeHost.name} (PHP Host Vault)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Already stored encrypted on the remote PHP host. Query directly in SQL Explorer,
                test connectivity, or re-enter the password to rotate credentials.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void onRefreshRemote()}
              className="h-8 px-3 bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh Host Vault</span>
            </button>
          </div>

          <div className="divide-y divide-slate-200">
            {remoteOnlyProfiles.map((remote) => {
              const dsnPreview = buildMariaDbDsnPreview({
                host: remote.host,
                port: remote.port,
                socket: remote.socket,
                database: remote.database,
                charset: remote.charset,
              });
              const testStatus = remoteTestResults[remote.alias];
              return (
                <article key={remote.alias} className="p-5 space-y-3">
                  <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span className="font-mono font-semibold text-blue-700">
                          {remote.alias}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{remote.provider || 'Shared Hosting'}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono text-slate-700">
                          {remote.source === 'config' ? 'config.php' : 'mariadb.sqlite'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span
                          className={
                            remote.allow_writes
                              ? 'text-slate-700 font-medium'
                              : 'text-amber-700 font-medium'
                          }
                        >
                          {remote.allow_writes ? 'Read & Write' : 'Global Read-Only'}
                        </span>
                      </div>

                      <h3 className="font-display text-base font-semibold text-slate-900">
                        {remote.label || remote.alias}
                      </h3>

                      <div className="font-mono text-xs text-slate-600 break-all">{dsnPreview}</div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={testingRemoteAlias === remote.alias}
                        onClick={() => void handleTestRemoteAlias(remote)}
                        className="h-8 px-3 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${testingRemoteAlias === remote.alias ? 'animate-spin' : ''}`}
                        />
                        <span>
                          {testingRemoteAlias === remote.alias ? 'Testing...' : 'Test Connection'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onOpenAccessForDatabase(remote.alias)}
                        className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Users className="w-3.5 h-3.5" />
                        <span>
                          Manage Access (
                          {
                            mergedGrants.filter(
                              (g) =>
                                g.databaseAlias === remote.alias.toLowerCase() && g.enabled
                            ).length
                          }
                          )
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onOpenExplorerForAlias(remote.alias)}
                        className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Terminal className="w-3.5 h-3.5" />
                        <span>SQL Explorer</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => openRotateFromRemote(remote)}
                        className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>Edit / Rotate Password</span>
                      </button>
                    </div>
                  </div>

                  <div className="pt-2.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                      <span>
                        User: <span className="font-mono text-slate-900">{remote.username}</span>
                      </span>
                      <span className="text-slate-300" aria-hidden="true">·</span>
                      <span>
                        Secret:{' '}
                        <span className="font-mono text-slate-700">
                          {remote.password_preview || 'encrypted'}
                        </span>
                      </span>
                      <span className="text-slate-300" aria-hidden="true">·</span>
                      <span className="font-mono">TLS {remote.tls_mode}</span>
                    </div>

                    {testStatus && (
                      <span
                        className={`font-mono text-xs ${
                          testStatus.ok ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        {testStatus.message}
                      </span>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
