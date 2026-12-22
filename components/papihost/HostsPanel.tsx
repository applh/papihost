'use client';

import React, { useState } from 'react';
import {
  Activity,
  ArrowUpCircle,
  FolderCode,
  Lock,
  Plug,
  Plus,
  RefreshCw,
  Server,
  Trash2,
  Unlock,
} from 'lucide-react';
import { deriveDirectMcpUrl } from '@/lib/papihostUrls';
import type { HostHealthData, HostItem, NavSection } from './types';
import { formatBytes, formatShortTime, generateRandomHex } from './types';

type AgentUpgradeStep = 'auto' | 'bootstrap' | 'full';

interface AgentUpgradeResult {
  hostId: string;
  hostName: string;
  ok: boolean;
  dryRun: boolean;
  step: AgentUpgradeStep;
  error?: string;
  data?: {
    up_to_date?: boolean;
    snapshot_id?: string;
    bootstrap_snapshot_id?: string;
    bootstrap_required?: boolean;
    bootstrap_only?: boolean;
    bootstrap_completed?: boolean;
    two_step_bootstrap?: boolean;
    legacy_rejected_path?: string;
    pending_full_file_count?: number;
    updated_count?: number;
    created_count?: number;
    to_update_count?: number;
    to_create_count?: number;
    unchanged_count?: number;
    updated_files?: string[];
    created_files?: string[];
    to_update?: string[];
    to_create?: string[];
    opcache_cleared?: boolean;
    config_preserved?: boolean;
  };
}

interface HostsPanelProps {
  token: string;
  hosts: HostItem[];
  onRefresh: () => Promise<void>;
  onSelectHostAndNavigate: (hostId: string, section: NavSection) => void;
}

export default function HostsPanel({
  token,
  hosts,
  onRefresh,
  onSelectHostAndNavigate,
}: HostsPanelProps) {
  const [showAddForm, setShowAddForm] = useState(false);
  const [name, setName] = useState('');
  const [endpointUrl, setEndpointUrl] = useState('');
  const [provider, setProvider] = useState('');
  const [environment, setEnvironment] = useState<'production' | 'staging' | 'development'>('production');
  const [apiKey, setApiKey] = useState('');
  const [hmacSecret, setHmacSecret] = useState('');
  const [readOnly, setReadOnly] = useState(false);

  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmDeleteHostId, setConfirmDeleteHostId] = useState<string | null>(null);
  const [testingHostId, setTestingHostId] = useState<string | null>(null);
  const [upgradingHostId, setUpgradingHostId] = useState<string | null>(null);
  const [agentUpgradeResult, setAgentUpgradeResult] = useState<AgentUpgradeResult | null>(null);
  const [healthResult, setHealthResult] = useState<{
    hostId: string;
    hostName: string;
    ok: boolean;
    latencyMs?: number;
    transport?: 'mcp' | 'api';
    error?: string;
    data?: HostHealthData;
  } | null>(null);

  function handleGenerateCredentials() {
    setApiKey(`pk_${generateRandomHex(12)}`);
    setHmacSecret(generateRandomHex(32));
  }

  async function handleCreateHost(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      const res = await fetch('/api/hosts', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name,
          endpointUrl,
          provider: provider || 'Shared Hosting',
          environment,
          apiKey,
          hmacSecret,
          readOnly,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setFormError(data.error || 'Could not save host.');
        return;
      }
      setName('');
      setEndpointUrl('');
      setProvider('');
      setApiKey('');
      setHmacSecret('');
      setReadOnly(false);
      setShowAddForm(false);
      await onRefresh();
    } catch {
      setFormError('Network error while saving host.');
    } finally {
      setSaving(false);
    }
  }

  async function handleTestHealth(host: HostItem) {
    setTestingHostId(host.id);
    setHealthResult(null);
    try {
      const res = await fetch(`/api/hosts/${encodeURIComponent(host.id)}/proxy`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ action: 'health', payload: {} }),
      });
      const data = await res.json();
      setHealthResult({
        hostId: host.id,
        hostName: host.name,
        ok: Boolean(data.ok),
        latencyMs: data.latencyMs,
        transport: data.transport === 'mcp' || data.transport === 'api' ? data.transport : undefined,
        error: data.error,
        data: data.data as HostHealthData | undefined,
      });
      await onRefresh();
    } catch {
      setHealthResult({
        hostId: host.id,
        hostName: host.name,
        ok: false,
        error: 'Failed to invoke health probe.',
      });
    } finally {
      setTestingHostId(null);
    }
  }

  async function handleUpgradeAgent(
    host: HostItem,
    dryRun: boolean,
    step: AgentUpgradeStep = 'auto'
  ) {
    setUpgradingHostId(host.id);
    try {
      const res = await fetch(`/api/hosts/${encodeURIComponent(host.id)}/upgrade-agent`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ dry_run: dryRun, clear_opcache: true, step }),
      });
      const data = await res.json();
      setAgentUpgradeResult({
        hostId: host.id,
        hostName: host.name,
        ok: Boolean(data.ok),
        dryRun,
        step,
        error: data.error,
        data: data.data as AgentUpgradeResult['data'],
      });
      await onRefresh();
    } catch {
      setAgentUpgradeResult({
        hostId: host.id,
        hostName: host.name,
        ok: false,
        dryRun,
        step,
        error: 'Network error while contacting PHP agent upgrade endpoint.',
      });
    } finally {
      setUpgradingHostId(null);
    }
  }

  async function handleToggleReadOnly(host: HostItem) {
    if (host.source === 'env') return;
    setActionError(null);
    try {
      const res = await fetch(`/api/hosts/${encodeURIComponent(host.id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ readOnly: !host.readOnly }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) {
        setActionError(data.error || `Failed to update host (${res.status}).`);
        return;
      }
      await onRefresh();
    } catch {
      setActionError('Network error while updating host permissions.');
    }
  }

  async function handleDeleteHost(host: HostItem) {
    if (host.source === 'env') return;
    setActionError(null);
    try {
      const res = await fetch(`/api/hosts/${encodeURIComponent(host.id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) {
        setActionError(data.error || `Failed to remove host (${res.status}).`);
        return;
      }
      setConfirmDeleteHostId(null);
      if (healthResult?.hostId === host.id) {
        setHealthResult(null);
      }
      if (agentUpgradeResult?.hostId === host.id) {
        setAgentUpgradeResult(null);
      }
      await onRefresh();
    } catch {
      setActionError('Network error while removing host.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-slate-900">PHP Shared Hosts</h1>
          <p className="mt-1 text-sm text-slate-600">
            Register shared hosting servers running the <span className="font-mono text-xs">php-src</span> agent. Regular host tools run over <span className="font-mono text-xs">/mcp</span> and agent self-upgrades run over signed <span className="font-mono text-xs">/api/agent.upgrade</span>.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowAddForm((v) => !v)}
          className="h-10 px-4 bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium rounded-lg transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0 self-start"
        >
          <Plus className="w-4 h-4" />
          <span>{showAddForm ? 'Close Form' : 'Register Host'}</span>
        </button>
      </div>

      {showAddForm && (
        <section className="bg-white border border-slate-200 rounded-xl p-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Add Shared Hosting Target
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Credentials are encrypted at rest with AES-256-GCM and never returned to the browser.
              </p>
            </div>
            <button
              type="button"
              onClick={handleGenerateCredentials}
              className="h-9 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 self-start"
            >
              Generate Fresh Key &amp; Secret
            </button>
          </div>

          <form onSubmit={handleCreateHost} className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">Host Label</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Production Blog (OVH)"
                className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                PHP Host Base URL (resolves <span className="font-mono">/mcp</span> &amp; <span className="font-mono">/api/&lt;action&gt;</span>)
              </label>
              <input
                type="url"
                required
                value={endpointUrl}
                onChange={(e) => setEndpointUrl(e.target.value)}
                placeholder="https://applh.com"
                className="w-full h-10 px-3 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Hosting Provider
              </label>
              <input
                type="text"
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
                placeholder="IONOS / cPanel / o2switch / Hostinger / OVH"
                className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">Environment</label>
              <select
                value={environment}
                onChange={(e) =>
                  setEnvironment(e.target.value as 'production' | 'staging' | 'development')
                }
                className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              >
                <option value="production">Production</option>
                <option value="staging">Staging</option>
                <option value="development">Development</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                API Key (<span className="font-mono">config/config.php &rarr; api_key</span>)
              </label>
              <input
                type="text"
                required
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="pk_..."
                className="w-full h-10 px-3 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                HMAC Secret (<span className="font-mono">config/config.php &rarr; hmac_secret</span>)
              </label>
              <input
                type="password"
                required
                value={hmacSecret}
                onChange={(e) => setHmacSecret(e.target.value)}
                placeholder="64-character hex secret"
                className="w-full h-10 px-3 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div className="md:col-span-2 flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-2">
              <label className="inline-flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={readOnly}
                  onChange={(e) => setReadOnly(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                />
                <span>Enforce read-only guard (blocks file writes, deletes, and deployments)</span>
              </label>

              <button
                type="submit"
                disabled={saving}
                className="h-10 px-5 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                {saving ? 'Saving...' : 'Save Host'}
              </button>
            </div>

            {formError && (
              <div className="md:col-span-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3.5 py-2.5">
                {formError}
              </div>
            )}
          </form>
        </section>
      )}

      {/* Hosts table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <h2 className="font-display text-sm font-semibold text-slate-900">
            Registered Targets ({hosts.length})
          </h2>
          <button
            type="button"
            onClick={() => void onRefresh()}
            className="text-xs font-medium text-slate-600 hover:text-slate-900 inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
        </div>

        {actionError && (
          <div className="mx-5 mt-4 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3.5 py-2.5">
            {actionError}
          </div>
        )}

        {hosts.length === 0 ? (
          <div className="p-10 text-center">
            <Server className="w-7 h-7 text-slate-400 mx-auto mb-3" />
            <p className="text-sm font-medium text-slate-800">No PHP hosts registered</p>
            <p className="mt-1 text-xs text-slate-500 max-w-md mx-auto">
              Register a remote shared hosting server here, or set{' '}
              <span className="font-mono">PAPIHOST_CONFIG</span> in your server secrets.
            </p>
            {!showAddForm && (
              <button
                type="button"
                onClick={() => setShowAddForm(true)}
                className="mt-4 h-9 px-3.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg transition-colors"
              >
                Register First Host
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500 bg-slate-50/70">
                  <th className="py-3 px-5 font-medium">Host &amp; Endpoint</th>
                  <th className="py-3 px-4 font-medium">Environment</th>
                  <th className="py-3 px-4 font-medium">Key / Access</th>
                  <th className="py-3 px-4 font-medium">Health</th>
                  <th className="py-3 px-5 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {hosts.map((host) => (
                  <tr key={host.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-3.5 px-5">
                      <div className="font-medium text-slate-900">{host.name}</div>
                      <div className="text-xs font-mono text-slate-500 truncate max-w-xs">
                        {host.endpointUrl}
                      </div>
                      <div className="text-xs font-mono text-blue-700/80 truncate max-w-xs mt-0.5">
                        MCP: {deriveDirectMcpUrl(host.endpointUrl)}
                      </div>
                      <div className="text-xs text-slate-400 mt-0.5">
                        ID: <span className="font-mono">{host.id}</span> · {host.provider}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-700 capitalize whitespace-nowrap">
                      {host.environment}
                      {host.source === 'env' ? ' · Env' : ''}
                    </td>
                    <td className="py-3.5 px-4 text-xs whitespace-nowrap">
                      <div className="font-mono text-slate-700">{host.apiKeyPreview}</div>
                      <div className={host.readOnly ? 'text-amber-700 mt-0.5' : 'text-slate-500 mt-0.5'}>
                        {host.readOnly ? 'Read-only guard' : 'Read & write'}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-xs whitespace-nowrap">
                      <div
                        className={
                          host.lastStatus === 'online'
                            ? 'text-green-700 font-medium'
                            : host.lastStatus === 'error'
                              ? 'text-red-700 font-medium'
                              : 'text-slate-500'
                        }
                      >
                        {host.lastStatus === 'online'
                          ? `Online · PHP ${host.lastPhpVersion || '8.x'}`
                          : host.lastStatus === 'error'
                            ? 'Error'
                            : 'Unverified'}
                      </div>
                      <div className="text-slate-400 font-mono tabular-nums mt-0.5">
                        {formatShortTime(host.lastCheckedAt)}
                      </div>
                    </td>
                    <td className="py-3.5 px-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          disabled={testingHostId === host.id}
                          onClick={() => void handleTestHealth(host)}
                          className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5"
                        >
                          <Activity className="w-3.5 h-3.5" />
                          <span>{testingHostId === host.id ? 'Probing...' : 'Test Health'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={host.readOnly || upgradingHostId === host.id}
                          title={
                            host.readOnly
                              ? 'Disable read-only guard to upgrade the PHP agent'
                              : 'Compare and upgrade php-src runtime files on this host'
                          }
                          onClick={() => void handleUpgradeAgent(host, true)}
                          className="h-8 px-3 bg-white hover:bg-slate-50 disabled:opacity-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5"
                        >
                          <ArrowUpCircle className="w-3.5 h-3.5" />
                          <span>{upgradingHostId === host.id ? 'Checking...' : 'Upgrade Agent'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onSelectHostAndNavigate(host.id, 'mcp')}
                          className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5"
                        >
                          <Plug className="w-3.5 h-3.5" />
                          <span>Test MCP</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onSelectHostAndNavigate(host.id, 'files')}
                          className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5"
                        >
                          <FolderCode className="w-3.5 h-3.5" />
                          <span>Manage</span>
                        </button>
                        {host.source !== 'env' && (
                          <>
                            <button
                              type="button"
                              title={host.readOnly ? 'Allow writes' : 'Switch to read-only'}
                              onClick={() => void handleToggleReadOnly(host)}
                              className="h-8 w-8 inline-flex items-center justify-center rounded-md border border-slate-200 text-slate-600 hover:bg-slate-100"
                            >
                              {host.readOnly ? (
                                <Lock className="w-3.5 h-3.5 text-amber-700" />
                              ) : (
                                <Unlock className="w-3.5 h-3.5" />
                              )}
                            </button>
                            {confirmDeleteHostId === host.id ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteHost(host)}
                                  className="h-8 px-2.5 bg-red-600 hover:bg-red-700 text-white text-xs font-medium rounded-md"
                                >
                                  Confirm
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteHostId(null)}
                                  className="h-8 px-2 text-xs text-slate-600 hover:text-slate-900"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                title="Remove host"
                                onClick={() => setConfirmDeleteHostId(host.id)}
                                className="h-8 w-8 inline-flex items-center justify-center rounded-md border border-slate-200 text-slate-500 hover:text-red-700 hover:bg-red-50"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Self-Upgrade PHP Agent Diagnostic Output */}
      {agentUpgradeResult && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">
                PHP Agent Self-Upgrade — {agentUpgradeResult.hostName}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {agentUpgradeResult.dryRun
                  ? 'Dry-run SHA-256 diff against bundled php-src runtime (config/config.php and storage/ are always preserved).'
                  : 'Remote php-src runtime upgrade result.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {(() => {
                const targetHost = hosts.find((h) => h.id === agentUpgradeResult.hostId);
                if (!targetHost || targetHost.readOnly) return null;

                // Legacy host dry-run detected: offer Step 1 (Deployer.php) or automatic 2-step upgrade
                if (
                  agentUpgradeResult.ok &&
                  agentUpgradeResult.dryRun &&
                  agentUpgradeResult.data?.bootstrap_required
                ) {
                  return (
                    <>
                      <button
                        type="button"
                        disabled={upgradingHostId === targetHost.id}
                        onClick={() => void handleUpgradeAgent(targetHost, false, 'bootstrap')}
                        className="h-8 px-3.5 bg-amber-600 hover:bg-amber-700 disabled:bg-slate-300 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <ArrowUpCircle className="w-3.5 h-3.5" />
                        <span>
                          {upgradingHostId === targetHost.id
                            ? 'Running Step 1...'
                            : 'Step 1: Upgrade Deployer.php'}
                        </span>
                      </button>
                      <button
                        type="button"
                        disabled={upgradingHostId === targetHost.id}
                        onClick={() => void handleUpgradeAgent(targetHost, false, 'auto')}
                        className="h-8 px-3.5 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <ArrowUpCircle className="w-3.5 h-3.5" />
                        <span>
                          {upgradingHostId === targetHost.id
                            ? 'Upgrading...'
                            : 'Run Both Steps (1 → 2)'}
                        </span>
                      </button>
                    </>
                  );
                }

                // Step 1 completed (explicitly or before Step 2 failed): offer Step 2 dry-run check & apply
                if (
                  !agentUpgradeResult.dryRun &&
                  (agentUpgradeResult.data?.bootstrap_only ||
                    agentUpgradeResult.data?.bootstrap_completed)
                ) {
                  return (
                    <>
                      <button
                        type="button"
                        disabled={upgradingHostId === targetHost.id}
                        onClick={() => void handleUpgradeAgent(targetHost, true, 'full')}
                        className="h-8 px-3 bg-white hover:bg-slate-50 disabled:opacity-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Step 2: Dry-Run Full Diff</span>
                      </button>
                      <button
                        type="button"
                        disabled={upgradingHostId === targetHost.id}
                        onClick={() => void handleUpgradeAgent(targetHost, false, 'full')}
                        className="h-8 px-3.5 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <ArrowUpCircle className="w-3.5 h-3.5" />
                        <span>
                          {upgradingHostId === targetHost.id
                            ? 'Running Step 2...'
                            : 'Step 2: Apply Full Upgrade'}
                        </span>
                      </button>
                    </>
                  );
                }

                // Standard dry-run ready to apply
                if (
                  agentUpgradeResult.ok &&
                  agentUpgradeResult.dryRun &&
                  !agentUpgradeResult.data?.up_to_date
                ) {
                  return (
                    <button
                      type="button"
                      disabled={upgradingHostId === targetHost.id}
                      onClick={() => void handleUpgradeAgent(targetHost, false, 'auto')}
                      className="h-8 px-3.5 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <ArrowUpCircle className="w-3.5 h-3.5" />
                      <span>
                        {upgradingHostId === targetHost.id
                          ? 'Upgrading...'
                          : 'Apply Agent Upgrade'}
                      </span>
                    </button>
                  );
                }

                return null;
              })()}
              <button
                type="button"
                onClick={() => setAgentUpgradeResult(null)}
                className="h-8 px-2.5 text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                Dismiss
              </button>
            </div>
          </div>

          {agentUpgradeResult.data?.bootstrap_required && agentUpgradeResult.ok && (
            <div className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 space-y-1">
              <div className="font-medium">Two-Step Self-Upgrade Required (Legacy Remote Deployer)</div>
              <p>
                The remote agent rejected{' '}
                <span className="font-mono">
                  {agentUpgradeResult.data.legacy_rejected_path || 'public/cache/public/.htaccess'}
                </span>{' '}
                because its older <span className="font-mono">src/Deployer.php</span> allowlist predates
                nested runtime paths. Run <strong>Step 1</strong> to upgrade{' '}
                <span className="font-mono">src/Deployer.php</span> first, then <strong>Step 2</strong> to
                deploy all {agentUpgradeResult.data.pending_full_file_count ?? 'remaining'} runtime files
                (or click <strong>Run Both Steps</strong>).
              </p>
            </div>
          )}

          {agentUpgradeResult.ok &&
            !agentUpgradeResult.dryRun &&
            agentUpgradeResult.data?.bootstrap_only && (
              <div className="text-xs text-green-900 bg-green-50 border border-green-200 rounded-lg px-4 py-3">
                <strong>Step 1 complete:</strong> <span className="font-mono">src/Deployer.php</span> has
                been upgraded and OPcache reset
                {agentUpgradeResult.data.snapshot_id
                  ? ` (snapshot ${agentUpgradeResult.data.snapshot_id})`
                  : ''}
                . Click <strong>Step 2: Dry-Run Full Diff</strong> or{' '}
                <strong>Step 2: Apply Full Upgrade</strong> above to finish upgrading the remaining runtime
                files.
              </div>
            )}

          {agentUpgradeResult.ok &&
            !agentUpgradeResult.dryRun &&
            agentUpgradeResult.data?.two_step_bootstrap && (
              <div className="text-xs text-green-900 bg-green-50 border border-green-200 rounded-lg px-4 py-3">
                <strong>Two-step upgrade complete:</strong> Step 1 bootstrapped{' '}
                <span className="font-mono">src/Deployer.php</span>
                {agentUpgradeResult.data.bootstrap_snapshot_id
                  ? ` (snapshot ${agentUpgradeResult.data.bootstrap_snapshot_id})`
                  : ''}{' '}
                and Step 2 applied the full runtime bundle.
              </div>
            )}

          {!agentUpgradeResult.ok ? (
            <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
              {agentUpgradeResult.error || 'Agent upgrade failed.'}
            </p>
          ) : agentUpgradeResult.data?.up_to_date ? (
            <p className="text-xs text-green-800 bg-green-50 border border-green-200 rounded-lg px-4 py-3">
              Remote PHP agent is already up to date ({agentUpgradeResult.data.unchanged_count ?? 0} runtime files match canonical SHA-256 digests).
            </p>
          ) : (
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <div className="text-[11px] text-slate-500">
                    {agentUpgradeResult.dryRun ? 'To Update' : 'Updated'}
                  </div>
                  <div className="mt-1 font-mono text-base font-semibold text-blue-700 tabular-nums">
                    {agentUpgradeResult.dryRun
                      ? agentUpgradeResult.data?.to_update_count ?? 0
                      : agentUpgradeResult.data?.updated_count ?? 0}
                  </div>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <div className="text-[11px] text-slate-500">
                    {agentUpgradeResult.dryRun ? 'To Create' : 'Created'}
                  </div>
                  <div className="mt-1 font-mono text-base font-semibold text-green-700 tabular-nums">
                    {agentUpgradeResult.dryRun
                      ? agentUpgradeResult.data?.to_create_count ?? 0
                      : agentUpgradeResult.data?.created_count ?? 0}
                  </div>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <div className="text-[11px] text-slate-500">Unchanged</div>
                  <div className="mt-1 font-mono text-base font-semibold text-slate-700 tabular-nums">
                    {agentUpgradeResult.data?.unchanged_count ?? 0}
                  </div>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <div className="text-[11px] text-slate-500">Rollback Snapshot</div>
                  <div className="mt-1 font-mono text-xs font-medium text-slate-900 truncate">
                    {agentUpgradeResult.data?.snapshot_id || 'Dry run'}
                  </div>
                </div>
              </div>

              {((agentUpgradeResult.dryRun
                ? agentUpgradeResult.data?.to_update
                : agentUpgradeResult.data?.updated_files) ||
                []).length > 0 && (
                <div className="font-mono text-[11px] text-slate-700 bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <div className="font-sans text-xs font-medium text-slate-800 mb-1">
                    {agentUpgradeResult.dryRun ? 'Files to update:' : 'Updated files:'}
                  </div>
                  {(
                    (agentUpgradeResult.dryRun
                      ? agentUpgradeResult.data?.to_update
                      : agentUpgradeResult.data?.updated_files) || []
                  ).join(', ')}
                </div>
              )}

              {((agentUpgradeResult.dryRun
                ? agentUpgradeResult.data?.to_create
                : agentUpgradeResult.data?.created_files) ||
                []).length > 0 && (
                <div className="font-mono text-[11px] text-green-800 bg-green-50 border border-green-200 rounded-lg p-3">
                  <div className="font-sans text-xs font-medium text-green-900 mb-1">
                    {agentUpgradeResult.dryRun ? 'New runtime files:' : 'Created runtime files:'}
                  </div>
                  {(
                    (agentUpgradeResult.dryRun
                      ? agentUpgradeResult.data?.to_create
                      : agentUpgradeResult.data?.created_files) || []
                  ).join(', ')}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Live Health Probe Diagnostic Output */}
      {healthResult && (
        <section className="bg-white border border-slate-200 rounded-xl p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-slate-200">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Health Diagnostics — {healthResult.hostName}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                {healthResult.ok
                  ? healthResult.transport === 'mcp'
                    ? 'Verified via PHP /mcp (Streamable HTTP)'
                    : 'Verified via signed /api/health (HMAC-SHA256)'
                  : 'Connection probe failed'}
                {healthResult.latencyMs !== undefined ? ` · ${healthResult.latencyMs} ms` : ''}
              </p>
            </div>
            <span
              className={`text-xs font-medium ${healthResult.ok ? 'text-green-700' : 'text-red-700'}`}
            >
              {healthResult.ok ? 'Reachable' : 'Unreachable'}
            </span>
          </div>

          {!healthResult.ok ? (
            <p className="mt-4 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
              {healthResult.error || 'Unable to reach remote PHP agent.'}
            </p>
          ) : (
            <div className="mt-5 grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
              <div>
                <div className="text-slate-500">PHP Runtime</div>
                <div className="mt-1 font-mono text-sm font-medium text-slate-900">
                  {healthResult.data?.php_version || '—'} ({healthResult.data?.sapi || '—'})
                </div>
              </div>
              <div>
                <div className="text-slate-500">Disk Free / Total</div>
                <div className="mt-1 font-mono tabular-nums text-sm font-medium text-slate-900">
                  {formatBytes(healthResult.data?.disk?.free_bytes)} /{' '}
                  {formatBytes(healthResult.data?.disk?.total_bytes)}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Memory &amp; Upload Limit</div>
                <div className="mt-1 font-mono text-sm font-medium text-slate-900">
                  {healthResult.data?.limits?.memory_limit || '—'} ·{' '}
                  {healthResult.data?.limits?.upload_max_filesize || '—'}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Writable &amp; OPcache</div>
                <div className="mt-1 font-mono text-sm font-medium text-slate-900">
                  {healthResult.data?.site_root_writable ? 'Writable' : 'Read-only'} ·{' '}
                  {healthResult.data?.opcache_enabled ? 'OPcache on' : 'OPcache off'}
                </div>
              </div>
              <div className="col-span-2 sm:col-span-4 pt-3 border-t border-slate-100">
                <div className="text-slate-500 mb-1">Key PHP Extensions</div>
                <div className="font-mono text-slate-800">
                  {(healthResult.data?.key_extensions || []).join(' · ') || 'None reported'}
                </div>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
