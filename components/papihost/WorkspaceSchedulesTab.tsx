'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Clock, History, Play, Plus, RefreshCw, Send, Trash2 } from 'lucide-react';
import type { HostProxyCall } from '@/hooks/use-host-proxy';
import type { WorkspaceScheduleRecord, WorkspaceScheduleRun } from './types';
import { formatShortTime } from './types';

interface WorkspaceSchedulesTabProps {
  memberId: string;
  proxyCall: HostProxyCall;
}

function formatScheduleCadence(schedule: WorkspaceScheduleRecord): string {
  const cronExpr = (schedule.cron || schedule.cron_expr || '').trim();
  if (cronExpr) return cronExpr;
  if (typeof schedule.interval_seconds === 'number' && schedule.interval_seconds > 0) {
    return `every ${schedule.interval_seconds}s`;
  }
  return 'recurring';
}

export default function WorkspaceSchedulesTab({
  memberId,
  proxyCall,
}: WorkspaceSchedulesTabProps) {
  const [schedules, setSchedules] = useState<WorkspaceScheduleRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create schedule form
  const [name, setName] = useState('Hourly Sync');
  const [url, setUrl] = useState('https://example.com/webhooks/sync');
  const [cadenceMode, setCadenceMode] = useState<'cron' | 'interval'>('cron');
  const [cronExpr, setCronExpr] = useState('0 * * * *');
  const [intervalSeconds, setIntervalSeconds] = useState('300');
  const [signingSecret, setSigningSecret] = useState('');
  const [payloadJson, setPayloadJson] = useState('{"event":"hourly_sync"}');
  const [creating, setCreating] = useState(false);

  // Run now / history
  const [runningId, setRunningId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [selectedScheduleId, setSelectedScheduleId] = useState<string | null>(null);
  const [runs, setRuns] = useState<WorkspaceScheduleRun[]>([]);
  const [loadingRuns, setLoadingRuns] = useState(false);

  // One-off signed webhook tester
  const [testWebhookUrl, setTestWebhookUrl] = useState('https://example.com/webhooks/test');
  const [testWebhookSecret, setTestWebhookSecret] = useState('');
  const [testWebhookPayload, setTestWebhookPayload] = useState('{"ping":true}');
  const [sendingWebhook, setSendingWebhook] = useState(false);

  const loadSchedules = useCallback(async () => {
    if (!memberId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await proxyCall('workspace.schedule.list', { member_id: memberId });
      if (!res.ok) {
        setError(res.error || 'Failed to load scheduled webhooks.');
        setSchedules([]);
        return;
      }
      const list = Array.isArray(res.data?.schedules)
        ? (res.data.schedules as WorkspaceScheduleRecord[])
        : [];
      setSchedules(list);
    } finally {
      setLoading(false);
    }
  }, [memberId, proxyCall]);

  useEffect(() => {
    void loadSchedules();
  }, [loadSchedules]);

  async function handleCreateSchedule(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);

    let parsedPayload: unknown = {};
    if (payloadJson.trim()) {
      try {
        parsedPayload = JSON.parse(payloadJson);
      } catch {
        setError('Schedule payload must be valid JSON.');
        return;
      }
    }

    const params: Record<string, unknown> = {
      member_id: memberId,
      name: name.trim() || undefined,
      url: url.trim(),
      payload: parsedPayload,
    };

    if (cadenceMode === 'cron') {
      if (!cronExpr.trim()) {
        setError('Enter a 5-field cron expression (e.g. "0 * * * *").');
        return;
      }
      params.cron = cronExpr.trim();
    } else {
      const interval = Number(intervalSeconds);
      if (!Number.isFinite(interval) || interval < 60) {
        setError('Interval must be at least 60 seconds.');
        return;
      }
      params.interval_seconds = Math.round(interval);
    }

    if (signingSecret.trim()) {
      params.signing_secret = signingSecret.trim();
    }

    setCreating(true);
    try {
      const res = await proxyCall('workspace.schedule.create', params);
      if (!res.ok) {
        setError(res.error || 'Failed to create scheduled webhook.');
        return;
      }
      setNotice(`Scheduled webhook "${name.trim() || url.trim()}" created.`);
      setSigningSecret('');
      await loadSchedules();
    } finally {
      setCreating(false);
    }
  }

  async function handleRunNow(scheduleId: string) {
    setError(null);
    setNotice(null);
    setRunningId(scheduleId);
    try {
      const res = await proxyCall('workspace.schedule.run_now', {
        member_id: memberId,
        schedule_id: scheduleId,
      });
      if (!res.ok) {
        setError(res.error || 'Failed to trigger scheduled webhook.');
        return;
      }
      const httpStatus = res.data?.http_status ?? res.data?.status ?? 'completed';
      setNotice(`Triggered schedule ${scheduleId} immediately (result: ${String(httpStatus)}).`);
      await loadSchedules();
      if (selectedScheduleId === scheduleId) {
        await handleLoadRuns(scheduleId);
      }
    } finally {
      setRunningId(null);
    }
  }

  async function handleLoadRuns(scheduleId: string) {
    setSelectedScheduleId(scheduleId);
    setLoadingRuns(true);
    setError(null);
    try {
      const res = await proxyCall('workspace.schedule.runs', {
        member_id: memberId,
        schedule_id: scheduleId,
        limit: 20,
      });
      if (!res.ok) {
        setError(res.error || 'Failed to load run history.');
        setRuns([]);
        return;
      }
      const list = Array.isArray(res.data?.runs)
        ? (res.data.runs as WorkspaceScheduleRun[])
        : [];
      setRuns(list);
    } finally {
      setLoadingRuns(false);
    }
  }

  async function handleDeleteSchedule(scheduleId: string) {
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
    setConfirmDeleteId(null);
    if (selectedScheduleId === scheduleId) {
      setSelectedScheduleId(null);
      setRuns([]);
    }
    setNotice(`Deleted schedule ${scheduleId}.`);
    await loadSchedules();
  }

  async function handleSendOneOffWebhook(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    let parsedPayload: unknown = {};
    if (testWebhookPayload.trim()) {
      try {
        parsedPayload = JSON.parse(testWebhookPayload);
      } catch {
        setError('Webhook payload must be valid JSON.');
        return;
      }
    }

    setSendingWebhook(true);
    try {
      const res = await proxyCall('workspace.webhook.send', {
        member_id: memberId,
        url: testWebhookUrl.trim(),
        payload: parsedPayload,
        ...(testWebhookSecret.trim() ? { signing_secret: testWebhookSecret.trim() } : {}),
      });
      if (!res.ok) {
        setError(res.error || 'One-off signed webhook failed.');
        return;
      }
      setNotice(
        `Delivered signed webhook to ${testWebhookUrl.trim()} (HTTP ${String(res.data?.http_status ?? 200)}).`
      );
    } finally {
      setSendingWebhook(false);
    }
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
        {/* Scheduled Webhooks List + Run History */}
        <div className="lg:col-span-6 space-y-5">
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Clock className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                <span className="text-xs font-semibold text-slate-900 font-mono tabular-nums truncate">
                  Scheduled Webhooks ({schedules.length})
                </span>
              </div>
              <button
                type="button"
                onClick={() => void loadSchedules()}
                className="text-xs text-slate-600 hover:text-slate-900 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
                <span>Reload</span>
              </button>
            </div>

            <div className="divide-y divide-slate-100 max-h-[380px] overflow-y-auto">
              {schedules.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  {loading
                    ? 'Loading schedules...'
                    : 'No recurring webhooks yet. Create a cron or interval schedule on the right.'}
                </div>
              ) : (
                schedules.map((s) => (
                  <div
                    key={s.id}
                    className={`px-4 py-3 space-y-2 text-xs ${
                      selectedScheduleId === s.id ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-medium text-slate-900 truncate">
                          {s.name || s.id}
                        </div>
                        <div className="font-mono text-[11px] text-slate-600 truncate">
                          {s.url}
                        </div>
                        <div className="font-mono tabular-nums text-[11px] text-slate-500 mt-0.5">
                          {formatScheduleCadence(s)}
                          {s.has_signing_secret ? ' · HMAC signed' : ''}
                          {s.next_run_at ? ` · Next ${formatShortTime(s.next_run_at)}` : ''}
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={runningId === s.id}
                          onClick={() => void handleRunNow(s.id)}
                          aria-label={`Run ${s.name || s.id} now`}
                          className="h-7 px-2 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-[11px] font-medium rounded inline-flex items-center gap-1 whitespace-nowrap"
                        >
                          <Play className="w-3 h-3" />
                          <span>{runningId === s.id ? 'Running...' : 'Run Now'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleLoadRuns(s.id)}
                          aria-label={`View runs for ${s.name || s.id}`}
                          className="h-7 px-2 bg-slate-100 hover:bg-slate-200 text-slate-800 text-[11px] font-medium rounded inline-flex items-center gap-1 whitespace-nowrap"
                        >
                          <History className="w-3 h-3" />
                          <span>Runs</span>
                        </button>
                        {confirmDeleteId === s.id ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void handleDeleteSchedule(s.id)}
                              className="h-7 px-2 bg-red-600 hover:bg-red-700 text-white text-[11px] font-medium rounded"
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="h-7 px-1.5 text-[11px] text-slate-500 hover:text-slate-900"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(s.id)}
                            aria-label={`Delete schedule ${s.name || s.id}`}
                            title="Delete schedule"
                            className="p-1 text-slate-400 hover:text-red-700 rounded"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>

          {/* Delivery Run History */}
          {selectedScheduleId && (
            <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-900 font-mono">
                  Run History · {selectedScheduleId}
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedScheduleId(null)}
                  className="text-slate-500 hover:text-slate-900"
                >
                  Close
                </button>
              </div>
              <div className="divide-y divide-slate-100 max-h-[260px] overflow-y-auto text-xs">
                {loadingRuns ? (
                  <div className="p-5 text-center text-slate-500">Loading execution logs...</div>
                ) : runs.length === 0 ? (
                  <div className="p-5 text-center text-slate-500">
                    No runs recorded yet. Click &ldquo;Run Now&rdquo; to execute this webhook immediately.
                  </div>
                ) : (
                  runs.map((r, idx) => (
                    <div key={String(r.id ?? idx)} className="px-4 py-2.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="font-mono text-slate-800">
                          HTTP {r.http_status ?? '—'} · {r.status || 'completed'}
                          {typeof r.duration_ms === 'number' ? ` · ${r.duration_ms} ms` : ''}
                        </div>
                        {r.error && <div className="text-red-700 text-[11px] truncate">{r.error}</div>}
                      </div>
                      <span className="font-mono text-[11px] text-slate-400 whitespace-nowrap">
                        {formatShortTime(r.started_at || r.created_at)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </section>
          )}
        </div>

        {/* Create Schedule + One-Off Signed Webhook */}
        <div className="lg:col-span-6 space-y-5">
          <form
            onSubmit={handleCreateSchedule}
            className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200">
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Create Recurring HTTPS Webhook
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Executed by <span className="font-mono">bin/schedules_tick.php</span>, HTTP cron tick, or Run Now.
                </p>
              </div>
              <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-md">
                <button
                  type="button"
                  onClick={() => setCadenceMode('cron')}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded ${
                    cadenceMode === 'cron' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  Cron
                </button>
                <button
                  type="button"
                  onClick={() => setCadenceMode('interval')}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded ${
                    cadenceMode === 'interval' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  Interval
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="sched-name" className="block text-xs font-medium text-slate-700 mb-1">
                  Schedule Name
                </label>
                <input
                  id="sched-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Hourly Sync"
                  className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
              </div>
              <div>
                {cadenceMode === 'cron' ? (
                  <>
                    <label htmlFor="sched-cron" className="block text-xs font-medium text-slate-700 mb-1">
                      5-Field Cron Expression
                    </label>
                    <input
                      id="sched-cron"
                      type="text"
                      required
                      value={cronExpr}
                      onChange={(e) => setCronExpr(e.target.value)}
                      placeholder="0 * * * *"
                      className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                    />
                  </>
                ) : (
                  <>
                    <label htmlFor="sched-interval" className="block text-xs font-medium text-slate-700 mb-1">
                      Interval (seconds, min 60)
                    </label>
                    <input
                      id="sched-interval"
                      type="number"
                      min={60}
                      required
                      value={intervalSeconds}
                      onChange={(e) => setIntervalSeconds(e.target.value)}
                      className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                    />
                  </>
                )}
              </div>
            </div>

            <div>
              <label htmlFor="sched-url" className="block text-xs font-medium text-slate-700 mb-1">
                Target HTTPS URL (SSRF-filtered)
              </label>
              <input
                id="sched-url"
                type="url"
                required
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://example.com/webhooks/sync"
                className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
              />
            </div>

            <div>
              <label htmlFor="sched-secret" className="block text-xs font-medium text-slate-700 mb-1">
                HMAC-SHA256 Signing Secret (optional)
              </label>
              <input
                id="sched-secret"
                type="password"
                value={signingSecret}
                onChange={(e) => setSigningSecret(e.target.value)}
                placeholder="whsec_..."
                className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
              />
            </div>

            <div>
              <label htmlFor="sched-payload" className="block text-xs font-medium text-slate-700 mb-1">
                JSON Payload
              </label>
              <textarea
                id="sched-payload"
                rows={3}
                spellCheck={false}
                value={payloadJson}
                onChange={(e) => setPayloadJson(e.target.value)}
                className="w-full p-2.5 font-mono text-xs bg-slate-50/50 border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
              />
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={creating}
                className="h-9 px-4 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{creating ? 'Creating...' : 'Create Schedule'}</span>
              </button>
            </div>
          </form>

          {/* One-off signed webhook tester */}
          <form
            onSubmit={handleSendOneOffWebhook}
            className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
          >
            <div className="flex items-center gap-2 pb-2.5 border-b border-slate-200">
              <Send className="w-4 h-4 text-blue-600 shrink-0" />
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  One-Off Signed Webhook (<span className="font-mono text-xs">workspace.webhook.send</span>)
                </h2>
                <p className="text-xs text-slate-500">
                  Send an immediate HTTPS POST with optional <span className="font-mono">X-PapiHost-Signature</span>.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="wh-url" className="block text-xs font-medium text-slate-700 mb-1">
                  Endpoint URL
                </label>
                <input
                  id="wh-url"
                  type="url"
                  required
                  value={testWebhookUrl}
                  onChange={(e) => setTestWebhookUrl(e.target.value)}
                  className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
              </div>
              <div>
                <label htmlFor="wh-secret" className="block text-xs font-medium text-slate-700 mb-1">
                  Signing Secret (optional)
                </label>
                <input
                  id="wh-secret"
                  type="password"
                  value={testWebhookSecret}
                  onChange={(e) => setTestWebhookSecret(e.target.value)}
                  placeholder="whsec_..."
                  className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
              </div>
            </div>

            <div>
              <label htmlFor="wh-payload" className="block text-xs font-medium text-slate-700 mb-1">
                JSON Payload
              </label>
              <input
                id="wh-payload"
                type="text"
                value={testWebhookPayload}
                onChange={(e) => setTestWebhookPayload(e.target.value)}
                className="w-full h-9 px-3 font-mono text-xs bg-slate-50/50 border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
              />
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={sendingWebhook}
                className="h-9 px-4 bg-slate-900 hover:bg-slate-800 disabled:bg-slate-400 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{sendingWebhook ? 'Sending...' : 'Send Signed Webhook'}</span>
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
