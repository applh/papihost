'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Hash, KeyRound, Plus, RefreshCw, Save, Trash2 } from 'lucide-react';
import type { HostProxyCall } from '@/hooks/use-host-proxy';
import type { WorkspaceKvEntry } from './types';
import { formatShortTime } from './types';

interface WorkspaceKvTabProps {
  memberId: string;
  proxyCall: HostProxyCall;
}

function formatEntryValue(entry: WorkspaceKvEntry): string {
  if (typeof entry.value_preview === 'string') return entry.value_preview;
  if (typeof entry.value === 'string') return entry.value;
  if (entry.value === undefined || entry.value === null) return '';
  try {
    return JSON.stringify(entry.value);
  } catch {
    return String(entry.value);
  }
}

export default function WorkspaceKvTab({ memberId, proxyCall }: WorkspaceKvTabProps) {
  const [entries, setEntries] = useState<WorkspaceKvEntry[]>([]);
  const [prefix, setPrefix] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Set key form
  const [keyName, setKeyName] = useState('');
  const [valueMode, setValueMode] = useState<'string' | 'json'>('string');
  const [valueInput, setValueInput] = useState('');
  const [ttlSeconds, setTtlSeconds] = useState('');
  const [saving, setSaving] = useState(false);

  // Atomic counter increment form
  const [counterKey, setCounterKey] = useState('rate:api:hits');
  const [counterBy, setCounterBy] = useState('1');
  const [counterTtl, setCounterTtl] = useState('60');
  const [counterTtlMode, setCounterTtlMode] = useState<'fixed' | 'sliding'>('fixed');
  const [incrementing, setIncrementing] = useState(false);

  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);

  const loadKeys = useCallback(
    async (filterPrefix: string) => {
      if (!memberId) return;
      setLoading(true);
      setError(null);
      try {
        const res = await proxyCall('workspace.kv.list', {
          member_id: memberId,
          prefix: filterPrefix.trim() || undefined,
          limit: 200,
        });
        if (!res.ok) {
          setError(res.error || 'Failed to load KV store entries.');
          setEntries([]);
          return;
        }
        const list = Array.isArray(res.data?.keys)
          ? (res.data.keys as WorkspaceKvEntry[])
          : Array.isArray(res.data?.entries)
            ? (res.data.entries as WorkspaceKvEntry[])
            : [];
        setEntries(list);
      } finally {
        setLoading(false);
      }
    },
    [memberId, proxyCall]
  );

  useEffect(() => {
    void loadKeys('');
  }, [loadKeys]);

  async function handleInspectKey(targetKey: string) {
    setError(null);
    const res = await proxyCall('workspace.kv.get', {
      member_id: memberId,
      key: targetKey,
    });
    if (!res.ok) {
      setError(res.error || `Failed to read key "${targetKey}".`);
      return;
    }
    setKeyName(targetKey);
    const val = res.data?.value;
    if (typeof val === 'string') {
      setValueMode('string');
      setValueInput(val);
    } else {
      setValueMode('json');
      setValueInput(JSON.stringify(val ?? null, null, 2));
    }
    const rem = res.data?.ttl_remaining_seconds;
    setTtlSeconds(typeof rem === 'number' && rem > 0 ? String(Math.ceil(rem)) : '');
  }

  async function handleSetKey(e: React.FormEvent) {
    e.preventDefault();
    const cleanKey = keyName.trim();
    if (!cleanKey) return;
    setError(null);
    setNotice(null);

    let parsedValue: unknown = valueInput;
    if (valueMode === 'json') {
      try {
        parsedValue = JSON.parse(valueInput);
      } catch {
        setError('Value must be valid JSON when JSON mode is selected.');
        return;
      }
    }

    const ttlNum = ttlSeconds.trim() ? Number(ttlSeconds.trim()) : undefined;
    if (ttlNum !== undefined && (!Number.isFinite(ttlNum) || ttlNum <= 0)) {
      setError('TTL must be a positive number of seconds.');
      return;
    }

    setSaving(true);
    try {
      const res = await proxyCall('workspace.kv.set', {
        member_id: memberId,
        key: cleanKey,
        value: parsedValue,
        ...(ttlNum ? { ttl_seconds: Math.round(ttlNum) } : {}),
      });
      if (!res.ok) {
        setError(res.error || 'Failed to save KV key.');
        return;
      }
      setNotice(`Saved key "${cleanKey}"${ttlNum ? ` (TTL ${Math.round(ttlNum)}s)` : ''}.`);
      await loadKeys(prefix);
    } finally {
      setSaving(false);
    }
  }

  async function handleIncrementCounter(e: React.FormEvent) {
    e.preventDefault();
    const cleanKey = counterKey.trim();
    if (!cleanKey) return;
    const byNum = Number(counterBy);
    if (!Number.isFinite(byNum) || !Number.isInteger(byNum)) {
      setError('Increment step must be an integer.');
      return;
    }
    const ttlNum = counterTtl.trim() ? Number(counterTtl.trim()) : undefined;
    if (ttlNum !== undefined && (!Number.isFinite(ttlNum) || ttlNum <= 0)) {
      setError('Counter TTL must be a positive number of seconds.');
      return;
    }

    setError(null);
    setNotice(null);
    setIncrementing(true);
    try {
      const res = await proxyCall('workspace.kv.incr', {
        member_id: memberId,
        key: cleanKey,
        by: byNum,
        ttl_mode: counterTtlMode,
        ...(ttlNum ? { ttl_seconds: Math.round(ttlNum) } : {}),
      });
      if (!res.ok) {
        setError(res.error || 'Failed to increment counter.');
        return;
      }
      setNotice(`Counter "${cleanKey}" updated to ${String(res.data?.value ?? 'ok')}.`);
      await loadKeys(prefix);
    } finally {
      setIncrementing(false);
    }
  }

  async function handleDeleteKey(targetKey: string) {
    setError(null);
    setNotice(null);
    const res = await proxyCall('workspace.kv.delete', {
      member_id: memberId,
      key: targetKey,
    });
    if (!res.ok) {
      setError(res.error || `Failed to delete key "${targetKey}".`);
      return;
    }
    setConfirmDeleteKey(null);
    if (keyName === targetKey) {
      setKeyName('');
      setValueInput('');
    }
    setNotice(`Deleted key "${targetKey}".`);
    await loadKeys(prefix);
  }

  return (
    <div className="space-y-4">
      {error && (
        <div role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
          {error}
        </div>
      )}
      {notice && (
        <div className="text-xs text-green-800 bg-green-50 border border-green-200 rounded-lg px-4 py-3">
          {notice}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Key Browser */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <KeyRound className="w-3.5 h-3.5 text-blue-600 shrink-0" />
              <span className="text-xs font-semibold text-slate-900 font-mono tabular-nums truncate">
                kv_store.sqlite ({entries.length} keys)
              </span>
            </div>
            <button
              type="button"
              onClick={() => void loadKeys(prefix)}
              className="text-xs text-slate-600 hover:text-slate-900 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
              <span>Reload</span>
            </button>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void loadKeys(prefix);
            }}
            className="p-3 border-b border-slate-200 flex items-center gap-2"
          >
            <input
              type="text"
              aria-label="Filter KV keys by prefix"
              value={prefix}
              onChange={(e) => setPrefix(e.target.value)}
              placeholder="Filter by prefix (e.g. cache: or rate:)"
              className="flex-1 h-8 px-2.5 text-xs font-mono bg-slate-50 border border-slate-300 rounded-md focus:outline-none focus:bg-white focus:border-blue-600"
            />
            <button
              type="submit"
              className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md whitespace-nowrap"
            >
              Filter
            </button>
          </form>

          <div className="divide-y divide-slate-100 max-h-[440px] overflow-y-auto">
            {entries.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                {loading
                  ? 'Loading workspace KV store...'
                  : 'No active KV keys found. Set a string/JSON key or increment an atomic counter on the right.'}
              </div>
            ) : (
              entries.map((entry) => (
                <div
                  key={entry.key}
                  className={`px-4 py-2.5 flex items-center justify-between gap-2 text-xs ${
                    keyName === entry.key ? 'bg-blue-50 text-blue-900' : 'hover:bg-slate-50 text-slate-800'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => void handleInspectKey(entry.key)}
                    className="flex-1 text-left min-w-0"
                  >
                    <div className="font-mono font-medium truncate">{entry.key}</div>
                    <div className="font-mono text-[11px] text-slate-500 truncate mt-0.5">
                      {formatEntryValue(entry) || '(click to inspect)'}
                    </div>
                    <div className="font-mono tabular-nums text-[10px] text-slate-400 mt-0.5">
                      {entry.expires_at
                        ? `Expires ${formatShortTime(entry.expires_at)}`
                        : 'No expiry'}
                      {typeof entry.ttl_remaining_seconds === 'number'
                        ? ` · ${Math.max(0, Math.round(entry.ttl_remaining_seconds))}s left`
                        : ''}
                    </div>
                  </button>

                  {confirmDeleteKey === entry.key ? (
                    <div className="inline-flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleDeleteKey(entry.key)}
                        className="h-6 px-2 bg-red-600 hover:bg-red-700 text-white text-[11px] font-medium rounded"
                      >
                        Delete
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteKey(null)}
                        className="h-6 px-1.5 text-[11px] text-slate-500 hover:text-slate-900"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteKey(entry.key)}
                      aria-label={`Delete KV key ${entry.key}`}
                      title={`Delete ${entry.key}`}
                      className="p-1 text-slate-400 hover:text-red-700 rounded shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </section>

        {/* Set Key + Atomic Counter */}
        <div className="lg:col-span-7 space-y-5">
          <form
            onSubmit={handleSetKey}
            className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200">
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Set KV Key &amp; Optional TTL
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Stores ephemeral cache values, session flags, or JSON configs in <span className="font-mono">kv_store.sqlite</span>.
                </p>
              </div>
              <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-md">
                <button
                  type="button"
                  onClick={() => setValueMode('string')}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded ${
                    valueMode === 'string' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  String
                </button>
                <button
                  type="button"
                  onClick={() => setValueMode('json')}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded ${
                    valueMode === 'json' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  JSON
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <div className="sm:col-span-8">
                <label htmlFor="kv-key-name" className="block text-xs font-medium text-slate-700 mb-1">
                  Key
                </label>
                <input
                  id="kv-key-name"
                  type="text"
                  required
                  value={keyName}
                  onChange={(e) => setKeyName(e.target.value)}
                  placeholder="cache:homepage:banner"
                  className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
              </div>
              <div className="sm:col-span-4">
                <label htmlFor="kv-ttl-seconds" className="block text-xs font-medium text-slate-700 mb-1">
                  TTL (seconds, optional)
                </label>
                <input
                  id="kv-ttl-seconds"
                  type="number"
                  min={1}
                  value={ttlSeconds}
                  onChange={(e) => setTtlSeconds(e.target.value)}
                  placeholder="3600"
                  className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
              </div>
            </div>

            <div>
              <label htmlFor="kv-value-input" className="block text-xs font-medium text-slate-700 mb-1">
                Value ({valueMode === 'json' ? 'Valid JSON' : 'UTF-8 String'})
              </label>
              <textarea
                id="kv-value-input"
                rows={4}
                spellCheck={false}
                value={valueInput}
                onChange={(e) => setValueInput(e.target.value)}
                placeholder={valueMode === 'json' ? '{"enabled": true, "theme": "minimal"}' : 'hello world'}
                className="w-full p-3 font-mono text-xs bg-slate-50/50 border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
              />
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="h-9 px-4 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{saving ? 'Saving...' : 'Save Key'}</span>
              </button>
            </div>
          </form>

          {/* Atomic Counter Increment */}
          <form
            onSubmit={handleIncrementCounter}
            className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
          >
            <div className="flex items-center gap-2 pb-3 border-b border-slate-200">
              <Hash className="w-4 h-4 text-blue-600 shrink-0" />
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Atomic Counter Increment (<span className="font-mono text-xs">workspace.kv.incr</span>)
                </h2>
                <p className="text-xs text-slate-500">
                  Race-free integer counter for rate-limiting windows and usage quotas with fixed or sliding TTL.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
              <div className="sm:col-span-5">
                <label htmlFor="kv-counter-key" className="block text-xs font-medium text-slate-700 mb-1">
                  Counter Key
                </label>
                <input
                  id="kv-counter-key"
                  type="text"
                  required
                  value={counterKey}
                  onChange={(e) => setCounterKey(e.target.value)}
                  placeholder="rate:api:hits"
                  className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="kv-counter-by" className="block text-xs font-medium text-slate-700 mb-1">
                  Delta
                </label>
                <input
                  id="kv-counter-by"
                  type="number"
                  value={counterBy}
                  onChange={(e) => setCounterBy(e.target.value)}
                  className="w-full h-9 px-2.5 font-mono text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="kv-counter-ttl" className="block text-xs font-medium text-slate-700 mb-1">
                  TTL (s)
                </label>
                <input
                  id="kv-counter-ttl"
                  type="number"
                  min={1}
                  value={counterTtl}
                  onChange={(e) => setCounterTtl(e.target.value)}
                  className="w-full h-9 px-2.5 font-mono text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
              </div>
              <div className="sm:col-span-3">
                <label htmlFor="kv-counter-mode" className="block text-xs font-medium text-slate-700 mb-1">
                  TTL Window
                </label>
                <select
                  id="kv-counter-mode"
                  value={counterTtlMode}
                  onChange={(e) => setCounterTtlMode(e.target.value as 'fixed' | 'sliding')}
                  className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                >
                  <option value="fixed">Fixed window</option>
                  <option value="sliding">Sliding window</option>
                </select>
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={incrementing}
                className="h-9 px-4 bg-slate-900 hover:bg-slate-800 disabled:bg-slate-400 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{incrementing ? 'Incrementing...' : 'Increment Counter'}</span>
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
