'use client';

import React, { useState } from 'react';
import {
  Activity,
  FolderCode,
  Lock,
  Plus,
  RefreshCw,
  Server,
  Trash2,
  Unlock,
} from 'lucide-react';
import type { HostHealthData, HostItem, NavSection } from './types';
import { formatBytes, formatShortTime, generateRandomHex } from './types';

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
  const [showAddForm, setShowAddForm] = useState(hosts.length === 0);
  const [name, setName] = useState('');
  const [endpointUrl, setEndpointUrl] = useState('');
  const [provider, setProvider] = useState('');
  const [environment, setEnvironment] = useState<'production' | 'staging' | 'development'>('production');
  const [apiKey, setApiKey] = useState('');
  const [hmacSecret, setHmacSecret] = useState('');
  const [readOnly, setReadOnly] = useState(false);

  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [testingHostId, setTestingHostId] = useState<string | null>(null);
  const [healthResult, setHealthResult] = useState<{
    hostId: string;
    hostName: string;
    ok: boolean;
    latencyMs?: number;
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

  async function handleToggleReadOnly(host: HostItem) {
    if (host.source === 'env') return;
    await fetch(`/api/hosts/${encodeURIComponent(host.id)}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ readOnly: !host.readOnly }),
    });
    await onRefresh();
  }

  async function handleDeleteHost(host: HostItem) {
    if (host.source === 'env') return;
    await fetch(`/api/hosts/${encodeURIComponent(host.id)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (healthResult?.hostId === host.id) {
      setHealthResult(null);
    }
    await onRefresh();
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-slate-900">PHP Shared Hosts</h1>
          <p className="mt-1 text-sm text-slate-600">
            Register shared hosting servers running the <span className="font-mono text-xs">php-src</span> agent and verify signed HTTPS connectivity.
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
                PHP Agent Endpoint URL
              </label>
              <input
                type="url"
                required
                value={endpointUrl}
                onChange={(e) => setEndpointUrl(e.target.value)}
                placeholder="https://agent.example.com/api.php"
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
                placeholder="cPanel / o2switch / Hostinger / OVH"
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

        {hosts.length === 0 ? (
          <div className="p-10 text-center">
            <Server className="w-7 h-7 text-slate-400 mx-auto mb-3" />
            <p className="text-sm font-medium text-slate-800">No PHP hosts registered</p>
            <p className="mt-1 text-xs text-slate-500 max-w-md mx-auto">
              Use the form above to add a remote shared hosting server, or set{' '}
              <span className="font-mono">PAPIHOST_DEFAULT_HOST_URL</span> in your server secrets.
            </p>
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
                            <button
                              type="button"
                              title="Remove host"
                              onClick={() => void handleDeleteHost(host)}
                              className="h-8 w-8 inline-flex items-center justify-center rounded-md border border-slate-200 text-slate-500 hover:text-red-700 hover:bg-red-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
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

      {/* Live Health Probe Diagnostic Output */}
      {healthResult && (
        <section className="bg-white border border-slate-200 rounded-xl p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-slate-200">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Health Diagnostics — {healthResult.hostName}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                {healthResult.ok ? 'Verified HMAC-SHA256 handshake' : 'Connection probe failed'}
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
