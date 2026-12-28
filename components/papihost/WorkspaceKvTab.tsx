'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { KeyRound, Plus, RefreshCw, Search, Trash2 } from 'lucide-react';
import type { HostProxyCall } from '@/hooks/use-host-proxy';
import type { WorkspaceKvEntry } from './types';
import { formatBytes, formatShortTime } from './types';

interface WorkspaceKvTabProps {
  memberId: string;
  proxyCall: HostProxyCall;
}

export default function WorkspaceKvTab({ memberId, proxyCall }: WorkspaceKvTabProps) {
  const [entries, setEntries] = useState<WorkspaceKvEntry[]>([]);
  const [prefix, setPrefix] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [newKey, setNewKey] = useState('');
  const [newValue, setNewValue] = useState('');
  const [newTtl, setNewTtl] = useState('');
  const [saving, setSaving] = useState(false);

  const loadEntries = useCallback(
    async (filterPrefix = '') => {
      if (!memberId) return;
      setLoading(true);
      setError(null);
      try {
        const res = await proxyCall<{ entries?: WorkspaceKvEntry[]; items?: WorkspaceKvEntry[] }>(
          'workspace.kv.list',
          {
            member_id: memberId,
            prefix: filterPrefix.trim(),
            limit: 100,
          }
        );
        if (!res.ok) {
          setError(res.error || 'Could not load KV entries.');
          return;
        }
        const list = Array.isArray(res.data?.entries)
          ? res.data.entries
          : Array.isArray(res.data?.items)
            ? res.data.items
            : [];
        setEntries(list);
      } finally {
        setLoading(false);
      }
    },
    [memberId, proxyCall]
  );

  useEffect(() => {
    if (!memberId) return;
    let cancelled = false;
    void proxyCall<{ entries?: WorkspaceKvEntry[]; items?: WorkspaceKvEntry[] }>(
      'workspace.kv.list',
      { member_id: memberId, prefix: '', limit: 100 }
    ).then((res) => {
      if (cancelled) return;
      if (!res.ok) {
        setError(res.error || 'Could not load KV entries.');
        return;
      }
      const list = Array.isArray(res.data?.entries)
        ? res.data.entries
        : Array.isArray(res.data?.items)
          ? res.data.items
          : [];
      setEntries(list);
    });
    return () => {
      cancelled = true;
    };
  }, [memberId, proxyCall]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    const key = newKey.trim();
    if (!key) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      let parsedValue: unknown = newValue;
      try {
        parsedValue = JSON.parse(newValue);
      } catch {
        parsedValue = newValue;
      }
      const payload: Record<string, unknown> = {
        member_id: memberId,
        key,
        value: parsedValue,
      };
      if (newTtl.trim()) {
        const ttlNum = Number(newTtl.trim());
        if (Number.isFinite(ttlNum) && ttlNum > 0) {
          payload.ttl_seconds = Math.round(ttlNum);
        }
      }
      const res = await proxyCall('workspace.kv.set', payload);
      if (!res.ok) {
        setError(res.error || 'Failed to save KV entry.');
        return;
      }
      setNotice(`Saved KV key "${key}".`);
      setNewKey('');
      setNewValue('');
      setNewTtl('');
      await loadEntries(prefix);
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(key: string) {
    setError(null);
    setNotice(null);
    const res = await proxyCall('workspace.kv.delete', { member_id: memberId, key });
    if (!res.ok) {
      setError(res.error || `Failed to delete key "${key}".`);
      return;
    }
    setNotice(`Deleted KV key "${key}".`);
    await loadEntries(prefix);
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2 pb-3 border-b border-slate-200">
          <KeyRound className="w-4 h-4 text-blue-600" />
          <h3 className="font-display text-sm font-semibold text-slate-900">
            Set KV Key ({memberId})
          </h3>
        </div>

        <form onSubmit={handleSave} className="space-y-3 text-xs">
          <div>
            <label className="block text-slate-600 font-medium mb-1">Key</label>
            <input
              type="text"
              required
              value={newKey}
              onChange={(e) => setNewKey(e.target.value)}
              placeholder="cache:homepage_banner"
              className="w-full h-9 px-3 font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
            />
          </div>
          <div>
            <label className="block text-slate-600 font-medium mb-1">Value (JSON or string)</label>
            <textarea
              rows={4}
              value={newValue}
              onChange={(e) => setNewValue(e.target.value)}
              placeholder='{"enabled": true}'
              className="w-full p-2.5 font-mono bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:bg-white focus:border-blue-600"
            />
          </div>
          <div>
            <label className="block text-slate-600 font-medium mb-1">
              TTL in seconds (optional)
            </label>
            <input
              type="number"
              min={1}
              value={newTtl}
              onChange={(e) => setNewTtl(e.target.value)}
              placeholder="3600"
              className="w-full h-9 px-3 font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
            />
          </div>
          <button
            type="submit"
            disabled={saving}
            className="h-9 px-4 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white font-medium rounded-lg inline-flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{saving ? 'Saving...' : 'Save Key'}</span>
          </button>
        </form>

        {error && (
          <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
            {error}
          </div>
        )}
        {notice && (
          <div className="text-xs text-green-800 bg-green-50 border border-green-200 rounded-lg px-3 py-2">
            {notice}
          </div>
        )}
      </section>

      <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-4 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-slate-400" />
            <input
              type="text"
              value={prefix}
              onChange={(e) => setPrefix(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void loadEntries(prefix);
              }}
              placeholder="Filter by key prefix..."
              className="flex-1 h-8 px-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-blue-600"
            />
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadEntries(prefix)}
            className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-medium rounded-md inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Reload</span>
          </button>
        </div>

        <div className="divide-y divide-slate-100 text-xs">
          {entries.length === 0 ? (
            <div className="py-10 text-center text-slate-500">
              {loading ? 'Loading KV entries...' : 'No KV entries found for this workspace.'}
            </div>
          ) : (
            entries.map((item) => (
              <div key={item.key} className="px-4 py-3 flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="font-mono font-medium text-slate-900 truncate">{item.key}</div>
                  <div className="mt-1 font-mono text-[11px] text-slate-600 break-all">
                    {item.value_preview ??
                      (typeof item.value === 'string'
                        ? item.value
                        : JSON.stringify(item.value ?? null))}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500 font-mono">
                    {typeof item.size_bytes === 'number' ? formatBytes(item.size_bytes) : ''}
                    {item.expires_at ? ` · expires ${formatShortTime(item.expires_at)}` : ' · no TTL'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleDelete(item.key)}
                  title="Delete key"
                  className="p-1.5 text-slate-400 hover:text-red-700 rounded shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
