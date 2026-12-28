'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Clock, Play, Plus, RefreshCw, Trash2 } from 'lucide-react';
import type { HostProxyCall } from '@/hooks/use-host-proxy';
import type { WorkspaceScheduleRecord } from './types';
import { formatShortTime } from './types';

interface WorkspaceSchedulesTabProps {
  memberId: string;
  proxyCall: HostProxyCall;
}

export default function WorkspaceSchedulesTab({
  memberId,
  proxyCall,
}: WorkspaceSchedulesTabProps) {
  const [schedules, setSchedules] = useState<WorkspaceScheduleRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [intervalSeconds, setIntervalSeconds] = useState('300');
  const [saving, setSaving] = useState(false);

  const loadSchedules = useCallback(async () => {
    if (!memberId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await proxyCall<{ schedules?: WorkspaceScheduleRecord[] }>(
        'workspace.schedule.list',
        { member_id: memberId }
      );
      if (!res.ok) {
        setError(res.error || 'Could not load workspace schedules.');
        return;
      }
      setSchedules(Array.isArray(res.data?.schedules) ? res.data.schedules : []);
    } finally {
      setLoading(false);
    }
  }, [memberId, proxyCall]);

  useEffect(() => {
    if (!memberId) return;
    let cancelled = false;
    void proxyCall<{ schedules?: WorkspaceScheduleRecord[] }>('workspace.schedule.list', {
      member_id: memberId,
    }).then((res) => {
      if (cancelled) return;
      if (!res.ok) {
        setError(res.error || 'Could not load workspace schedules.');
        return;
      }
      setSchedules(Array.isArray(res.data?.schedules) ? res.data.schedules : []);
    });
    return () => {
      cancelled = true;
    };
  }, [memberId, proxyCall]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!url.trim()) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const intervalNum = Number(intervalSeconds.trim());
      const res = await proxyCall('workspace.schedule.create', {
        member_id: memberId,
        name: name.trim() || 'Scheduled Webhook',
        url: url.trim(),
        method: 'POST',
        interval_seconds: Number.isFinite(intervalNum) && intervalNum >= 60 ? Math.round(intervalNum) : 300,
      });
      if (!res.ok) {
        setError(res.error || 'Failed to create scheduled webhook.');
        return;
      }
      setNotice('Scheduled webhook created.');
      setName('');
      setUrl('');
      await loadSchedules();
    } finally {
      setSaving(false);
    }
  }

  async function handleRunNow(scheduleId: string) {
    setError(null);
    setNotice(null);
    const res = await proxyCall('workspace.schedule.run_now', {
      member_id: memberId,
      schedule_id: scheduleId,
    });
    if (!res.ok) {
      setError(res.error || 'Failed to execute schedule.');
      return;
    }
    setNotice(`Triggered schedule ${scheduleId}.`);
    await loadSchedules();
  }

  async function handleDelete(scheduleId: string) {
    setError(null);
    setNotice(null);
    const res = await proxyCall('workspace.schedule.delete', {
      member_id: memberId,
      schedule_id: scheduleId,
    });
    if (!res.ok) {
      setError(res.error || 'Failed to delete schedule.');
      return;
    }
    setNotice(`Deleted schedule ${scheduleId}.`);
    await loadSchedules();
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2 pb-3 border-b border-slate-200">
          <Clock className="w-4 h-4 text-blue-600" />
          <h3 className="font-display text-sm font-semibold text-slate-900">
            Create Scheduled Webhook ({memberId})
          </h3>
        </div>

        <form onSubmit={handleCreate} className="space-y-3 text-xs">
          <div>
            <label className="block text-slate-600 font-medium mb-1">Schedule Name</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Hourly sync webhook"
              className="w-full h-9 px-3 bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
            />
          </div>
          <div>
            <label className="block text-slate-600 font-medium mb-1">Target Webhook URL</label>
            <input
              type="url"
              required
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com/webhooks/sync"
              className="w-full h-9 px-3 font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
            />
          </div>
          <div>
            <label className="block text-slate-600 font-medium mb-1">
              Interval (seconds, min 60)
            </label>
            <input
              type="number"
              min={60}
              value={intervalSeconds}
              onChange={(e) => setIntervalSeconds(e.target.value)}
              className="w-full h-9 px-3 font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
            />
          </div>
          <button
            type="submit"
            disabled={saving}
            className="h-9 px-4 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white font-medium rounded-lg inline-flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{saving ? 'Creating...' : 'Create Schedule'}</span>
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
        <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-900">
            Workspace Schedules ({schedules.length})
          </span>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadSchedules()}
            className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-medium rounded-md inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Reload</span>
          </button>
        </div>

        <div className="divide-y divide-slate-100 text-xs">
          {schedules.length === 0 ? (
            <div className="py-10 text-center text-slate-500">
              {loading ? 'Loading schedules...' : 'No scheduled webhooks configured.'}
            </div>
          ) : (
            schedules.map((s) => (
              <div key={s.id} className="px-4 py-3 flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="font-medium text-slate-900 truncate">{s.name || s.id}</div>
                  <div className="font-mono text-[11px] text-slate-600 truncate">{s.url}</div>
                  <div className="mt-1 font-mono text-[11px] text-slate-500">
                    {s.cron || (s.interval_seconds ? `every ${s.interval_seconds}s` : 'manual')}
                    {s.next_run_at ? ` · next ${formatShortTime(s.next_run_at)}` : ''}
                    {typeof s.run_count === 'number' ? ` · ${s.run_count} runs` : ''}
                  </div>
                </div>
                <div className="inline-flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleRunNow(s.id)}
                    title="Run now"
                    className="p-1.5 text-slate-500 hover:text-blue-700 rounded"
                  >
                    <Play className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(s.id)}
                    title="Delete schedule"
                    className="p-1.5 text-slate-400 hover:text-red-700 rounded"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
