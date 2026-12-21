'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Mail, RefreshCw, Send } from 'lucide-react';
import type { HostItem, MailLogEntry, MailPolicy, NavSection } from './types';
import { formatShortTime } from './types';

interface EmailsPanelProps {
  token: string;
  activeHost: HostItem | null;
  onNavigate: (section: NavSection) => void;
}

export default function EmailsPanel({ token, activeHost, onNavigate }: EmailsPanelProps) {
  const [policy, setPolicy] = useState<MailPolicy | null>(null);
  const [logs, setLogs] = useState<MailLogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Composer state
  const [to, setTo] = useState('');
  const [cc, setCc] = useState('');
  const [replyTo, setReplyTo] = useState('');
  const [fromName, setFromName] = useState('');
  const [subject, setSubject] = useState('');
  const [bodyMode, setBodyMode] = useState<'text' | 'html'>('text');
  const [textBody, setTextBody] = useState('');
  const [htmlBody, setHtmlBody] = useState('');
  const [sending, setSending] = useState(false);
  const [sendSuccess, setSendSuccess] = useState<string | null>(null);

  const proxyCall = useCallback(
    async (action: string, payload: Record<string, unknown> = {}) => {
      if (!activeHost) return { ok: false, error: 'No active host selected.' };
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

  const loadLogs = useCallback(async () => {
    if (!activeHost) return;
    setLoading(true);
    setError(null);
    try {
      const res = await proxyCall('email.logs', { limit: 60 });
      if (!res.ok) {
        setError(res.error || 'Could not fetch email delivery policy or logs from PHP host.');
        return;
      }
      setPolicy((res.data?.policy as MailPolicy) || null);
      setLogs((res.data?.logs as MailLogEntry[]) || []);
    } catch {
      setError('Network error while contacting PHP agent.');
    } finally {
      setLoading(false);
    }
  }, [activeHost, proxyCall]);

  useEffect(() => {
    if (!activeHost?.id) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await proxyCall('email.logs', { limit: 60 });
        if (cancelled) return;
        if (!res.ok) {
          setError(res.error || 'Could not fetch email delivery policy or logs from PHP host.');
          return;
        }
        setError(null);
        setPolicy((res.data?.policy as MailPolicy) || null);
        setLogs((res.data?.logs as MailLogEntry[]) || []);
      } catch {
        if (!cancelled) {
          setError('Network error while contacting PHP agent.');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeHost?.id, proxyCall]);

  async function handleSendEmail(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSendSuccess(null);
    setSending(true);

    try {
      const payload: Record<string, unknown> = {
        to: to
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        subject: subject.trim(),
        actor: 'console-admin',
      };
      if (cc.trim()) {
        payload.cc = cc
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      }
      if (replyTo.trim()) payload.reply_to = replyTo.trim();
      if (fromName.trim()) payload.from_name = fromName.trim();
      if (bodyMode === 'text') {
        payload.text = textBody;
      } else {
        payload.html = htmlBody;
        if (textBody.trim()) payload.text = textBody;
      }

      const res = await proxyCall('email.send', payload);
      if (!res.ok) {
        setError(res.error || 'Email delivery failed.');
        return;
      }

      setSendSuccess(
        `Sent via ${String(res.data?.transport || 'mail')} (${String(res.data?.message_id || res.data?.id || 'ok')}).`
      );
      setSubject('');
      setTextBody('');
      setHtmlBody('');
      await loadLogs();
    } catch {
      setError('Network error while sending email.');
    } finally {
      setSending(false);
    }
  }

  if (!activeHost) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
        <Mail className="w-7 h-7 text-slate-400 mx-auto mb-3" />
        <h2 className="font-display text-base font-semibold text-slate-900">
          Select or register a PHP host first
        </h2>
        <p className="mt-1 text-sm text-slate-600 max-w-md mx-auto">
          Connect a PHP shared hosting agent to send guarded outbound emails via PHP mail() or SMTP
          and inspect MCP delivery logs.
        </p>
        <button
          type="button"
          onClick={() => onNavigate('hosts')}
          className="mt-4 h-9 px-4 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap"
        >
          Go to PHP Hosts
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-slate-900">Outbound Emails</h1>
          <p className="mt-1 text-sm text-slate-600">
            Send emails through <span className="font-medium text-slate-900">{activeHost.name}</span>{' '}
            and audit deliveries triggered by the console or <span className="font-mono text-xs">papihost_send_email</span>.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadLogs()}
          disabled={loading}
          className="h-9 px-3.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 self-start"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh Policy &amp; Logs</span>
        </button>
      </div>

      {/* Policy & Rate Limit Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">Transport</div>
          <div className="mt-1.5 font-mono text-base font-semibold text-slate-900">
            {policy ? (policy.transport === 'smtp' ? 'SMTP Relay' : 'PHP mail()') : '—'}
          </div>
          <div className="mt-1 text-xs text-slate-500 truncate">
            {policy?.smtp_host
              ? `${policy.smtp_host}:${policy.smtp_port} · ${policy.smtp_encryption}`
              : 'Local shared-host MTA'}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">Sender Identity</div>
          <div className="mt-1.5 font-mono text-sm font-semibold text-slate-900 truncate">
            {policy?.from || '—'}
          </div>
          <div className="mt-1 text-xs text-slate-500 truncate">
            {policy?.from_name || 'Configured in config.php'}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">Hourly Rate Limit</div>
          <div className="mt-1.5 font-mono tabular-nums text-base font-semibold text-slate-900">
            {policy ? `${policy.sent_last_hour} / ${policy.rate_limit_per_hour}` : '—'}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            {policy ? `${policy.remaining_this_hour} remaining this hour` : 'Rolling 60-min window'}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">Domain Allowlist</div>
          <div className="mt-1.5 font-mono text-sm font-semibold text-slate-900 truncate">
            {policy
              ? policy.allowed_domains.length > 0
                ? `${policy.allowed_domains.length} domain(s)`
                : 'Open (any valid)'
              : '—'}
          </div>
          <div className="mt-1 text-xs text-slate-500 truncate">
            {policy?.allowed_domains.length
              ? policy.allowed_domains.join(', ')
              : 'Set mail.allowed_domains to restrict'}
          </div>
        </div>
      </section>

      {error && (
        <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
          {error}
        </div>
      )}

      {sendSuccess && (
        <div className="text-xs text-green-800 bg-green-50 border border-green-200 rounded-lg px-4 py-3">
          {sendSuccess}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Email Composer */}
        <section className="xl:col-span-5 bg-white border border-slate-200 rounded-xl p-5">
          <div className="pb-3.5 mb-4 border-b border-slate-200 flex items-center justify-between gap-2">
            <h2 className="font-display text-sm font-semibold text-slate-900">Compose Email</h2>
            <span className="text-xs text-slate-500 font-mono">email.send</span>
          </div>

          <form onSubmit={handleSendEmail} className="space-y-4">
            <div>
              <label htmlFor="mail-to" className="block text-xs font-medium text-slate-700 mb-1">
                To (comma-separated for multiple)
              </label>
              <input
                id="mail-to"
                type="text"
                required
                value={to}
                onChange={(e) => setTo(e.target.value)}
                placeholder="member@example.com"
                className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="mail-cc" className="block text-xs font-medium text-slate-700 mb-1">
                  CC (optional)
                </label>
                <input
                  id="mail-cc"
                  type="text"
                  value={cc}
                  onChange={(e) => setCc(e.target.value)}
                  placeholder="team@example.com"
                  className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
              </div>
              <div>
                <label htmlFor="mail-reply-to" className="block text-xs font-medium text-slate-700 mb-1">
                  Reply-To (optional)
                </label>
                <input
                  id="mail-reply-to"
                  type="email"
                  value={replyTo}
                  onChange={(e) => setReplyTo(e.target.value)}
                  placeholder="support@applh.com"
                  className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="mail-subject" className="block text-xs font-medium text-slate-700 mb-1">
                  Subject
                </label>
                <input
                  id="mail-subject"
                  type="text"
                  required
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="Welcome to your workspace"
                  className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
              </div>
              <div>
                <label htmlFor="mail-from-name" className="block text-xs font-medium text-slate-700 mb-1">
                  Sender Name (optional)
                </label>
                <input
                  id="mail-from-name"
                  type="text"
                  value={fromName}
                  onChange={(e) => setFromName(e.target.value)}
                  placeholder={policy?.from_name || 'PapiHost'}
                  className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-medium text-slate-700">Message Body</span>
                <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-md">
                  <button
                    type="button"
                    onClick={() => setBodyMode('text')}
                    className={`px-2.5 py-1 text-xs font-medium rounded whitespace-nowrap ${
                      bodyMode === 'text' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                    }`}
                  >
                    Plain Text
                  </button>
                  <button
                    type="button"
                    onClick={() => setBodyMode('html')}
                    className={`px-2.5 py-1 text-xs font-medium rounded whitespace-nowrap ${
                      bodyMode === 'html' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                    }`}
                  >
                    HTML
                  </button>
                </div>
              </div>

              {bodyMode === 'text' ? (
                <textarea
                  required
                  value={textBody}
                  onChange={(e) => setTextBody(e.target.value)}
                  rows={6}
                  placeholder="Write your plain-text message..."
                  className="w-full p-3 text-xs bg-slate-50/50 border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
              ) : (
                <textarea
                  required
                  value={htmlBody}
                  onChange={(e) => setHtmlBody(e.target.value)}
                  rows={6}
                  spellCheck={false}
                  placeholder="<p>Hello! Your virtual workspace is ready.</p>"
                  className="w-full p-3 font-mono text-xs bg-slate-50/50 border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
              )}
            </div>

            <button
              type="submit"
              disabled={sending}
              className="w-full h-9 px-4 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-medium rounded-lg inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{sending ? 'Sending...' : 'Send Email'}</span>
            </button>
          </form>
        </section>

        {/* Delivery Audit Log */}
        <section className="xl:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Delivery Audit Log
              </h2>
              <p className="text-xs text-slate-500">
                Stored in <span className="font-mono">storage/data/mail_log.jsonl</span> outside public/.
              </p>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {logs.length} record(s)
            </span>
          </div>

          {loading && logs.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">Loading delivery logs...</div>
          ) : logs.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              No outbound emails logged yet on this host. Send a test email on the left or call{' '}
              <span className="font-mono">papihost_send_email</span> via MCP.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500">
                    <th className="py-2.5 px-4 font-medium">Recipient &amp; Subject</th>
                    <th className="py-2.5 px-3 font-medium">Status</th>
                    <th className="py-2.5 px-3 font-medium">Actor</th>
                    <th className="py-2.5 px-4 font-medium text-right">Sent</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {logs.map((entry) => (
                    <tr key={entry.id} className="hover:bg-slate-50/60">
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-slate-900 truncate max-w-[260px]">
                          {entry.subject}
                        </div>
                        <div className="font-mono text-slate-500 truncate max-w-[260px]">
                          {Array.isArray(entry.to) ? entry.to.join(', ') : String(entry.to)} · {entry.transport}
                        </div>
                        {entry.error && (
                          <div className="text-red-700 mt-0.5 truncate max-w-[260px]">
                            {entry.error}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={
                            entry.status === 'sent'
                              ? 'text-green-700 font-medium'
                              : 'text-red-700 font-medium'
                          }
                        >
                          {entry.status === 'sent' ? 'Sent' : 'Failed'}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-mono text-slate-600 whitespace-nowrap">
                        {entry.actor || 'mcp'}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
                        {formatShortTime(entry.ts)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
