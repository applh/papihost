'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Database, FileText, Play, RefreshCw } from 'lucide-react';
import type { HostItem, NavSection } from './types';

interface DatabaseLogsPanelProps {
  token: string;
  activeHost: HostItem | null;
  onNavigate: (section: NavSection) => void;
}

export default function DatabaseLogsPanel({
  token,
  activeHost,
  onNavigate,
}: DatabaseLogsPanelProps) {
  const [subTab, setSubTab] = useState<'database' | 'logs'>('database');
  const [driver, setDriver] = useState<string>('');
  const [tables, setTables] = useState<Array<{ name: string; type: string }>>([]);
  const [sql, setSql] = useState('SELECT 1 AS status');
  const [paramsJson, setParamsJson] = useState('[]');
  const [queryResult, setQueryResult] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  // Logs state
  const [logSource, setLogSource] = useState<'php' | 'audit'>('php');
  const [logLines, setLogLines] = useState<string[]>([]);
  const [logMessage, setLogMessage] = useState<string | null>(null);
  const [loadingLogs, setLoadingLogs] = useState(false);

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

  const loadTables = useCallback(async () => {
    if (!activeHost) return;
    setError(null);
    const res = await proxyCall('db.tables', {});
    if (!res.ok) {
      setTables([]);
      setError(res.error || 'Could not load database tables.');
      return;
    }
    setDriver(String(res.data?.driver || 'pdo'));
    setTables((res.data?.tables as Array<{ name: string; type: string }>) || []);
  }, [activeHost, proxyCall]);

  const loadLogs = useCallback(
    async (source: 'php' | 'audit') => {
      if (!activeHost) return;
      setLoadingLogs(true);
      setError(null);
      try {
        const res = await proxyCall('logs.tail', { source, lines: 120 });
        if (!res.ok) {
          setLogLines([]);
          setError(res.error || 'Unable to read remote logs.');
          return;
        }
        setLogLines((res.data?.lines as string[]) || []);
        setLogMessage(res.data?.available ? null : String(res.data?.message || 'Log unavailable.'));
      } finally {
        setLoadingLogs(false);
      }
    },
    [activeHost, proxyCall]
  );

  const activeHostId = activeHost?.id || '';
  useEffect(() => {
    if (!activeHostId) return;
    let cancelled = false;
    const action = subTab === 'database' ? 'db.tables' : 'logs.tail';
    const payload = subTab === 'database' ? {} : { source: logSource, lines: 120 };

    fetch(`/api/hosts/${encodeURIComponent(activeHostId)}/proxy`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ action, payload }),
    })
      .then((res) => res.json())
      .then((res) => {
        if (cancelled) return;
        if (subTab === 'database') {
          if (!res.ok) {
            setTables([]);
            setError(res.error || 'Could not load database tables.');
            return;
          }
          setError(null);
          setDriver(String(res.data?.driver || 'pdo'));
          setTables((res.data?.tables as Array<{ name: string; type: string }>) || []);
        } else {
          if (!res.ok) {
            setLogLines([]);
            setError(res.error || 'Unable to read remote logs.');
            return;
          }
          setError(null);
          setLogLines((res.data?.lines as string[]) || []);
          setLogMessage(
            res.data?.available ? null : String(res.data?.message || 'Log unavailable.')
          );
        }
      })
      .catch(() => {
        if (!cancelled) setError('Network error while contacting PHP agent.');
      });

    return () => {
      cancelled = true;
    };
  }, [activeHostId, subTab, logSource, token]);

  async function handleRunQuery(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setRunning(true);
    try {
      let parsedParams: unknown[] = [];
      if (paramsJson.trim()) {
        const candidate = JSON.parse(paramsJson);
        if (!Array.isArray(candidate)) {
          setError('Bind parameters must be a JSON array (e.g. ["active", 10]).');
          return;
        }
        parsedParams = candidate;
      }

      const res = await proxyCall('db.query', {
        sql,
        params: parsedParams,
        max_rows: 100,
      });
      if (!res.ok) {
        setError(res.error || 'Query execution failed.');
        return;
      }
      setQueryResult(res.data as Record<string, unknown>);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid parameters JSON.');
    } finally {
      setRunning(false);
    }
  }

  async function handleInspectTable(tableName: string) {
    setError(null);
    const res = await proxyCall('db.describe', { table: tableName });
    if (!res.ok) {
      setError(res.error || 'Could not describe table.');
      return;
    }
    setSql(`SELECT * FROM ${tableName} LIMIT 50`);
    setQueryResult({
      type: 'schema',
      table: tableName,
      rows: res.data?.columns || [],
    });
  }

  if (!activeHost) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
        <Database className="w-7 h-7 text-slate-400 mx-auto mb-3" />
        <h2 className="font-display text-base font-semibold text-slate-900">
          Select or register a PHP host first
        </h2>
        <p className="mt-1 text-sm text-slate-600 max-w-md mx-auto">
          Connect a PHP shared hosting target to run parameterized PDO queries and tail PHP error
          and audit logs.
        </p>
        <button
          type="button"
          onClick={() => onNavigate('hosts')}
          className="mt-4 h-9 px-4 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap"
        >
          Go to Hosts
        </button>
      </div>
    );
  }

  const rows = Array.isArray(queryResult?.rows)
    ? (queryResult.rows as Array<Record<string, unknown>>)
    : [];
  const columns = rows.length > 0 ? Object.keys(rows[0]) : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-slate-900">Database &amp; Logs</h1>
          <p className="mt-1 text-sm text-slate-600">
            Parameterized PDO explorer and real-time log tailing for{' '}
            <span className="font-medium text-slate-900">{activeHost.name}</span>.
          </p>
        </div>

        <div className="inline-flex items-center p-1 bg-slate-200/70 rounded-lg self-start">
          <button
            type="button"
            onClick={() => setSubTab('database')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
              subTab === 'database'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Database className="w-3.5 h-3.5" />
            <span>PDO Database</span>
          </button>
          <button
            type="button"
            onClick={() => setSubTab('logs')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
              subTab === 'logs'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Server Logs</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
          {error}
        </div>
      )}

      {subTab === 'database' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <section className="lg:col-span-4 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <div className="text-xs font-semibold text-slate-900">
                Tables {driver ? `(${driver})` : ''}
              </div>
              <button
                type="button"
                onClick={() => void loadTables()}
                className="text-xs text-slate-600 hover:text-slate-900 inline-flex items-center gap-1"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Reload</span>
              </button>
            </div>
            <div className="divide-y divide-slate-100 max-h-[420px] overflow-y-auto">
              {tables.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  No tables reported. Configure <span className="font-mono">db.dsn</span> in{' '}
                  <span className="font-mono">config/config.php</span>.
                </div>
              ) : (
                tables.map((t) => (
                  <button
                    key={t.name}
                    type="button"
                    onClick={() => void handleInspectTable(t.name)}
                    className="w-full px-4 py-2.5 text-left hover:bg-slate-50 flex items-center justify-between text-xs"
                  >
                    <span className="font-mono text-slate-800">{t.name}</span>
                    <span className="text-slate-400">{t.type}</span>
                  </button>
                ))
              )}
            </div>
          </section>

          <section className="lg:col-span-8 space-y-5">
            <form
              onSubmit={handleRunQuery}
              className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
            >
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Parameterized SQL Query (prepared statement via PDO)
                </label>
                <textarea
                  value={sql}
                  onChange={(e) => setSql(e.target.value)}
                  rows={4}
                  spellCheck={false}
                  className="w-full p-3 font-mono text-xs bg-slate-50/50 border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
              </div>

              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                <div className="flex-1">
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Bind Parameters (JSON Array)
                  </label>
                  <input
                    type="text"
                    value={paramsJson}
                    onChange={(e) => setParamsJson(e.target.value)}
                    placeholder='["published", 25]'
                    className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                  />
                </div>
                <button
                  type="submit"
                  disabled={running}
                  className="h-9 px-4 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>{running ? 'Running...' : 'Execute Query'}</span>
                </button>
              </div>
            </form>

            {queryResult && (
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between text-xs text-slate-600">
                  <span>
                    Result type: <span className="font-mono text-slate-900">{String(queryResult.type)}</span>
                  </span>
                  <span className="font-mono tabular-nums">
                    {rows.length > 0
                      ? `${rows.length} row(s)`
                      : `Affected: ${String(queryResult.affected_rows ?? 0)}`}
                  </span>
                </div>
                {rows.length > 0 ? (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500">
                          {columns.map((col) => (
                            <th key={col} className="py-2 px-4 font-mono font-medium whitespace-nowrap">
                              {col}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 font-mono">
                        {rows.map((row, idx) => (
                          <tr key={idx} className="hover:bg-slate-50/60">
                            {columns.map((col) => (
                              <td
                                key={col}
                                className="py-2 px-4 text-slate-800 whitespace-nowrap max-w-xs truncate"
                              >
                                {row[col] === null ? 'NULL' : String(row[col])}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="p-6 text-xs font-mono text-slate-600">
                    {JSON.stringify(queryResult, null, 2)}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      ) : (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-md">
              <button
                type="button"
                onClick={() => setLogSource('php')}
                className={`px-3 py-1 text-xs font-medium rounded ${
                  logSource === 'php' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                PHP Error Log
              </button>
              <button
                type="button"
                onClick={() => setLogSource('audit')}
                className={`px-3 py-1 text-xs font-medium rounded ${
                  logSource === 'audit' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Agent Audit Log
              </button>
            </div>

            <button
              type="button"
              onClick={() => void loadLogs(logSource)}
              className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md inline-flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingLogs ? 'animate-spin' : ''}`} />
              <span>Refresh Logs</span>
            </button>
          </div>

          <div className="p-4 bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed min-h-[380px] max-h-[540px] overflow-auto">
            {logMessage ? (
              <div className="text-slate-400">{logMessage}</div>
            ) : logLines.length === 0 ? (
              <div className="text-slate-400">
                {loadingLogs ? 'Fetching trailing log lines...' : 'No log lines available.'}
              </div>
            ) : (
              logLines.map((line, i) => (
                <div key={i} className="whitespace-pre-wrap break-all py-0.5">
                  {line}
                </div>
              ))
            )}
          </div>
        </section>
      )}
    </div>
  );
}
