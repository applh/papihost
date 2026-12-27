'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Database,
  ExternalLink,
  Play,
  RefreshCw,
  Shield,
  Terminal,
} from 'lucide-react';
import type { MariaDbAccessGrant } from '@/lib/mariadbCatalog';
import type { HostItem, NavSection } from './types';

export interface WorkspaceMariaDbGrant {
  alias: string;
  label: string;
  database: string;
  charset: string;
  permission: 'read_only' | 'read_write';
  allow_ddl: boolean;
  table_prefix: string;
  max_rows: number;
}

interface ProxyResponse {
  ok: boolean;
  data?: Record<string, unknown>;
  error?: string;
}

interface WorkspaceMariaDbTabProps {
  token: string;
  activeHost: HostItem;
  memberId: string;
  liveGrants: WorkspaceMariaDbGrant[];
  localGrants: MariaDbAccessGrant[];
  loadingGrants: boolean;
  loadError: string | null;
  proxyCall: (action: string, payload?: Record<string, unknown>) => Promise<ProxyResponse>;
  onReloadGrants: () => Promise<void>;
  onNavigate: (section: NavSection) => void;
}

export default function WorkspaceMariaDbTab({
  token,
  activeHost,
  memberId,
  liveGrants,
  localGrants,
  loadingGrants,
  loadError,
  proxyCall,
  onReloadGrants,
  onNavigate,
}: WorkspaceMariaDbTabProps) {
  const [selectedAlias, setSelectedAlias] = useState<string>('');
  const [tables, setTables] = useState<Array<{ name: string; engine?: string; rows?: number }>>([]);
  const [loadingTables, setLoadingTables] = useState(false);
  const [sql, setSql] = useState('SHOW TABLES');
  const [paramsJson, setParamsJson] = useState('[]');
  const [maxRowsInput, setMaxRowsInput] = useState('200');
  const [runningSql, setRunningSql] = useState(false);
  const [queryResult, setQueryResult] = useState<Record<string, unknown> | null>(null);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [syncingDbId, setSyncingDbId] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const effectiveAlias = useMemo(() => {
    if (selectedAlias && liveGrants.some((g) => g.alias === selectedAlias)) {
      return selectedAlias;
    }
    return liveGrants[0]?.alias || '';
  }, [liveGrants, selectedAlias]);

  const activeGrant = useMemo(
    () => liveGrants.find((g) => g.alias === effectiveAlias) ?? null,
    [liveGrants, effectiveAlias]
  );

  const liveAliasSet = useMemo(
    () => new Set(liveGrants.map((g) => g.alias.toLowerCase())),
    [liveGrants]
  );

  // Local control-plane grants that are paused or not yet synced to the PHP host
  const pendingLocalGrants = useMemo(
    () =>
      localGrants.filter(
        (g) => !g.enabled || !liveAliasSet.has(g.databaseAlias.toLowerCase())
      ),
    [localGrants, liveAliasSet]
  );

  const loadTablesForAlias = useCallback(
    async (alias: string) => {
      if (!memberId || !alias) return;
      setLoadingTables(true);
      setQueryError(null);
      try {
        const res = await proxyCall('workspace.mariadb.query', {
          member_id: memberId,
          alias,
          mode: 'tables',
        });
        if (!res.ok) {
          setTables([]);
          setQueryError(res.error || `Could not list tables in "${alias}".`);
          return;
        }
        const rawTables = Array.isArray(res.data?.tables) ? res.data.tables : [];
        const normalized = rawTables.map((t: unknown) => {
          if (typeof t === 'string') return { name: t };
          const obj = t as Record<string, unknown>;
          return {
            name: String(obj.name ?? obj.table_name ?? obj.TABLE_NAME ?? ''),
            engine: obj.engine ? String(obj.engine) : undefined,
            rows: typeof obj.rows === 'number' ? obj.rows : undefined,
          };
        }).filter((t) => t.name.length > 0);
        setTables(normalized);
      } finally {
        setLoadingTables(false);
      }
    },
    [memberId, proxyCall]
  );

  useEffect(() => {
    if (!effectiveAlias || !memberId) return;
    let cancelled = false;
    (async () => {
      const res = await proxyCall('workspace.mariadb.query', {
        member_id: memberId,
        alias: effectiveAlias,
        mode: 'tables',
      });
      if (cancelled) return;
      if (!res.ok) {
        setTables([]);
        setQueryError(res.error || `Could not list tables in "${effectiveAlias}".`);
        return;
      }
      setQueryError(null);
      const rawTables = Array.isArray(res.data?.tables) ? res.data.tables : [];
      const normalized = rawTables
        .map((t: unknown) => {
          if (typeof t === 'string') return { name: t };
          const obj = t as Record<string, unknown>;
          return {
            name: String(obj.name ?? obj.table_name ?? obj.TABLE_NAME ?? ''),
            engine: obj.engine ? String(obj.engine) : undefined,
            rows: typeof obj.rows === 'number' ? obj.rows : undefined,
          };
        })
        .filter((t) => t.name.length > 0);
      setTables(normalized);
    })();
    return () => {
      cancelled = true;
    };
  }, [effectiveAlias, memberId, proxyCall]);

  async function handleDescribeTable(tableName: string) {
    if (!effectiveAlias) return;
    setQueryError(null);
    const res = await proxyCall('workspace.mariadb.query', {
      member_id: memberId,
      alias: effectiveAlias,
      mode: 'describe',
      table: tableName,
    });
    if (!res.ok) {
      setQueryError(res.error || `Could not describe table "${tableName}".`);
      return;
    }
    const safeIdent = tableName.replace(/`/g, '');
    setSql(`SELECT * FROM \`${safeIdent}\` LIMIT 50`);
    setQueryResult({
      type: 'schema',
      table: tableName,
      rows: res.data?.columns || [],
    });
  }

  async function handleRunQuery(e: React.FormEvent) {
    e.preventDefault();
    if (!effectiveAlias || !activeGrant) return;
    setQueryError(null);
    setRunningSql(true);
    try {
      let parsedParams: unknown[] = [];
      if (paramsJson.trim()) {
        const candidate = JSON.parse(paramsJson);
        if (!Array.isArray(candidate)) {
          setQueryError('Bind parameters must be a JSON array.');
          return;
        }
        parsedParams = candidate;
      }

      const requestedRows = Number(maxRowsInput || activeGrant.max_rows);
      const boundedRows = Math.max(
        1,
        Math.min(activeGrant.max_rows, Number.isFinite(requestedRows) ? Math.floor(requestedRows) : 200)
      );

      const res = await proxyCall('workspace.mariadb.query', {
        member_id: memberId,
        alias: effectiveAlias,
        mode: 'query',
        sql,
        params: parsedParams,
        max_rows: boundedRows,
      });

      if (!res.ok) {
        setQueryError(res.error || 'MariaDB query failed.');
        return;
      }
      setQueryResult(res.data as Record<string, unknown>);
      if (/^\s*(create|drop|alter|rename)\b/i.test(sql)) {
        await loadTablesForAlias(effectiveAlias);
      }
    } catch (err) {
      setQueryError(err instanceof Error ? err.message : 'Invalid JSON bind parameters.');
    } finally {
      setRunningSql(false);
    }
  }

  async function handleSyncLocalGrant(grant: MariaDbAccessGrant) {
    setSyncingDbId(grant.databaseId);
    setSyncNotice(null);
    setQueryError(null);
    try {
      const res = await fetch(`/api/mariadb/${encodeURIComponent(grant.databaseId)}/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          hostId: activeHost.id,
          mode: 'sync',
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setQueryError(data.error || `Failed to sync "${grant.databaseAlias}" to ${activeHost.name}.`);
        return;
      }
      setSyncNotice(
        `Synced "${grant.databaseAlias}" and its access grants to ${activeHost.name}.`
      );
      await onReloadGrants();
    } catch {
      setQueryError('Network error while syncing MariaDB profile to PHP host.');
    } finally {
      setSyncingDbId(null);
    }
  }

  async function handleCopySnippet(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Fallback ignored in restricted iframe contexts
    }
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  }

  const rows = Array.isArray(queryResult?.rows)
    ? (queryResult.rows as Array<Record<string, unknown>>)
    : [];
  const columns = rows.length > 0 ? Object.keys(rows[0]) : [];

  const mcpListSnippet = useMemo(
    () =>
      JSON.stringify(
        {
          tool: 'papihost_workspace_mariadb_list',
          arguments: { member_id: memberId },
        },
        null,
        2
      ),
    [memberId]
  );

  const mcpQuerySnippet = useMemo(() => {
    const alias = activeGrant?.alias || pendingLocalGrants[0]?.databaseAlias || 'app_primary';
    const prefix = activeGrant?.table_prefix || '';
    const firstTable = tables[0]?.name || `${prefix}records`;
    return JSON.stringify(
      {
        tool: 'papihost_workspace_mariadb_query',
        arguments: {
          member_id: memberId,
          alias,
          mode: 'query',
          sql: `SELECT * FROM \`${firstTable}\` LIMIT 25`,
          params: [],
          max_rows: Math.min(200, activeGrant?.max_rows || 200),
        },
      },
      null,
      2
    );
  }, [activeGrant, memberId, pendingLocalGrants, tables]);

  return (
    <div className="space-y-5">
      {loadError && (
        <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-4 py-3">
          {loadError}
        </div>
      )}

      {syncNotice && (
        <div
          role="status"
          className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3"
        >
          {syncNotice}
        </div>
      )}

      {queryError && (
        <div
          role="alert"
          className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3"
        >
          {queryError}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: Granted MariaDB Aliases + Pending Local Grants + Tables */}
        <section className="lg:col-span-4 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-900 whitespace-nowrap">
              Granted MariaDB ({liveGrants.length})
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void onReloadGrants()}
                disabled={loadingGrants}
                className="text-xs text-slate-600 hover:text-slate-900 inline-flex items-center gap-1"
              >
                <RefreshCw className={`w-3 h-3 ${loadingGrants ? 'animate-spin' : ''}`} />
                <span>Reload</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('database')}
                className="text-xs text-blue-600 hover:text-blue-700 font-medium inline-flex items-center gap-1"
              >
                <span>Manage</span>
                <ExternalLink className="w-3 h-3" />
              </button>
            </div>
          </div>

          {liveGrants.length === 0 ? (
            <div className="p-5 text-xs text-slate-600 space-y-2">
              <p>
                No active MariaDB grants on <span className="font-medium text-slate-900">{activeHost.name}</span>{' '}
                for <span className="font-mono text-slate-900">{memberId}</span>.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('database')}
                className="h-8 px-3 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5"
              >
                <Shield className="w-3.5 h-3.5" />
                <span>Grant MariaDB Access</span>
              </button>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {liveGrants.map((grant) => {
                const isSelected = grant.alias === effectiveAlias;
                return (
                  <button
                    key={grant.alias}
                    type="button"
                    onClick={() => {
                      setSelectedAlias(grant.alias);
                      setQueryResult(null);
                      setQueryError(null);
                      setMaxRowsInput(String(Math.min(200, grant.max_rows)));
                    }}
                    className={`w-full px-4 py-3 text-left transition-colors ${
                      isSelected ? 'bg-blue-50 text-blue-950' : 'hover:bg-slate-50 text-slate-800'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold truncate flex items-center gap-1.5">
                        <Database className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                        <span className="truncate">{grant.alias}</span>
                      </span>
                      <span
                        className={`text-[11px] font-medium shrink-0 ${
                          grant.permission === 'read_write'
                            ? 'text-emerald-700'
                            : 'text-slate-600'
                        }`}
                      >
                        {grant.permission === 'read_write' ? 'Read & Write' : 'Read-Only'}
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] text-slate-600 truncate">
                      {grant.label} · <span className="font-mono">{grant.database}</span>
                    </div>
                    <div className="mt-0.5 text-[11px] font-mono text-slate-500 tabular-nums">
                      {grant.table_prefix ? `prefix ${grant.table_prefix}` : 'all tables'} · DDL{' '}
                      {grant.allow_ddl ? 'on' : 'off'} · max {grant.max_rows.toLocaleString('en-US')}
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {/* Unsynced or paused local control-plane grants */}
          {pendingLocalGrants.length > 0 && (
            <>
              <div className="px-4 py-2.5 bg-amber-50/70 border-y border-amber-200/70 text-[11px] font-semibold text-amber-900">
                Control-Plane Grants Pending Sync / Paused ({pendingLocalGrants.length})
              </div>
              <div className="divide-y divide-slate-100">
                {pendingLocalGrants.map((g) => (
                  <div key={g.id} className="px-4 py-2.5 text-xs space-y-1.5 bg-amber-50/20">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-slate-900 truncate">
                        {g.databaseAlias}
                      </span>
                      <span className="text-[11px] font-medium text-amber-700 shrink-0">
                        {g.enabled ? 'Not synced to host' : 'Paused'}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-slate-500">
                      {g.permission === 'read_write' ? 'Read & Write' : 'Read-Only'} · max{' '}
                      {g.maxRows.toLocaleString('en-US')}
                    </div>
                    {g.enabled && (
                      <button
                        type="button"
                        disabled={syncingDbId === g.databaseId}
                        onClick={() => void handleSyncLocalGrant(g)}
                        className="h-7 px-2.5 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-[11px] font-medium rounded-md inline-flex items-center gap-1"
                      >
                        <RefreshCw
                          className={`w-3 h-3 ${syncingDbId === g.databaseId ? 'animate-spin' : ''}`}
                        />
                        <span>
                          {syncingDbId === g.databaseId ? 'Syncing...' : `Sync to ${activeHost.name}`}
                        </span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}

          {/* Tables list for selected live MariaDB grant */}
          {activeGrant && (
            <>
              <div className="px-4 py-2.5 bg-slate-50 border-y border-slate-200 flex items-center justify-between text-xs font-semibold text-slate-700">
                <span>
                  Tables in <span className="font-mono">{activeGrant.alias}</span>
                </span>
                <button
                  type="button"
                  onClick={() => void loadTablesForAlias(activeGrant.alias)}
                  disabled={loadingTables}
                  className="text-[11px] font-normal text-slate-500 hover:text-slate-900"
                >
                  {loadingTables ? 'Loading...' : 'Refresh'}
                </button>
              </div>
              <div className="divide-y divide-slate-100 max-h-[260px] overflow-y-auto">
                {tables.length === 0 ? (
                  <div className="p-5 text-center text-xs text-slate-500">
                    {loadingTables
                      ? 'Loading tables...'
                      : activeGrant.table_prefix
                        ? `No tables matching prefix "${activeGrant.table_prefix}".`
                        : 'No tables found in this MariaDB database.'}
                  </div>
                ) : (
                  tables.map((t) => (
                    <button
                      key={t.name}
                      type="button"
                      onClick={() => void handleDescribeTable(t.name)}
                      className="w-full px-4 py-2 text-left hover:bg-slate-50 flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="font-mono text-slate-800 truncate">{t.name}</span>
                      <span className="text-[11px] font-mono text-slate-400 shrink-0 tabular-nums">
                        {typeof t.rows === 'number' ? `~${t.rows.toLocaleString('en-US')}` : t.engine || 'table'}
                      </span>
                    </button>
                  ))
                )}
              </div>
            </>
          )}
        </section>

        {/* Right Column: Grant-Scoped Query Runner + MCP Snippets */}
        <section className="lg:col-span-8 space-y-5">
          {activeGrant ? (
            <>
              <div className="bg-white border border-slate-200 rounded-xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="space-y-0.5">
                  <div className="font-medium text-slate-900">
                    Active Grant Policy ·{' '}
                    <span className="font-mono text-blue-700">{activeGrant.alias}</span>
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Database <span className="font-mono text-slate-700">{activeGrant.database}</span>{' '}
                    ({activeGrant.charset}) · Workspace{' '}
                    <span className="font-mono text-slate-700">{memberId}</span>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-4 text-[11px] font-mono text-slate-600 tabular-nums">
                  <span>
                    Mode:{' '}
                    <strong className="text-slate-900">
                      {activeGrant.permission === 'read_write' ? 'read_write' : 'read_only'}
                    </strong>
                  </span>
                  <span>
                    DDL:{' '}
                    <strong className="text-slate-900">
                      {activeGrant.allow_ddl ? 'allowed' : 'blocked'}
                    </strong>
                  </span>
                  <span>
                    Prefix:{' '}
                    <strong className="text-slate-900">
                      {activeGrant.table_prefix || 'none'}
                    </strong>
                  </span>
                  <span>
                    Max rows:{' '}
                    <strong className="text-slate-900">
                      {activeGrant.max_rows.toLocaleString('en-US')}
                    </strong>
                  </span>
                </div>
              </div>

              <form
                onSubmit={handleRunQuery}
                className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
              >
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label htmlFor="ws-mariadb-sql" className="text-xs font-medium text-slate-700">
                      Grant-Scoped MariaDB Query ·{' '}
                      <span className="font-mono text-slate-900">
                        {memberId} → {activeGrant.alias}
                      </span>
                    </label>
                    <span className="text-[11px] font-mono text-slate-400">
                      {activeGrant.permission === 'read_only'
                        ? 'SELECT / SHOW / DESCRIBE only'
                        : activeGrant.allow_ddl
                          ? 'CRUD + DDL allowed'
                          : 'CRUD allowed · DDL blocked'}
                    </span>
                  </div>
                  <textarea
                    id="ws-mariadb-sql"
                    value={sql}
                    onChange={(e) => setSql(e.target.value)}
                    rows={4}
                    spellCheck={false}
                    className="w-full p-3 font-mono text-xs bg-slate-50/50 border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                  />
                </div>

                <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
                  <div className="flex-1">
                    <label
                      htmlFor="ws-mariadb-params"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      Bind Parameters (JSON Array)
                    </label>
                    <input
                      id="ws-mariadb-params"
                      type="text"
                      value={paramsJson}
                      onChange={(e) => setParamsJson(e.target.value)}
                      placeholder='["active"]'
                      className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                    />
                  </div>
                  <div className="w-full sm:w-32">
                    <label
                      htmlFor="ws-mariadb-max-rows"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      Max Rows
                    </label>
                    <input
                      id="ws-mariadb-max-rows"
                      type="number"
                      min={1}
                      max={activeGrant.max_rows}
                      value={maxRowsInput}
                      onChange={(e) => setMaxRowsInput(e.target.value)}
                      className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={runningSql}
                    className="h-9 px-4 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-medium rounded-lg inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>{runningSql ? 'Running...' : 'Execute MariaDB SQL'}</span>
                  </button>
                </div>
              </form>

              {queryResult && (
                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between text-xs text-slate-600">
                    <span>
                      Result:{' '}
                      <span className="font-mono text-slate-900">
                        {String(queryResult.type || 'query')}
                      </span>
                    </span>
                    <span className="font-mono tabular-nums">
                      {rows.length > 0
                        ? `${rows.length} row(s)${queryResult.truncated ? ' (truncated)' : ''}`
                        : `Affected: ${String(queryResult.affected_rows ?? 0)}`}
                    </span>
                  </div>
                  {rows.length > 0 ? (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500">
                            {columns.map((col) => (
                              <th
                                key={col}
                                className="py-2 px-4 font-mono font-medium whitespace-nowrap"
                              >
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
                    <pre className="p-5 text-xs font-mono text-slate-700 overflow-auto">
                      {JSON.stringify(queryResult, null, 2)}
                    </pre>
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-3">
              <Database className="w-7 h-7 text-slate-400 mx-auto" />
              <div className="space-y-1">
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  No MariaDB databases granted to {memberId} yet
                </h2>
                <p className="text-xs text-slate-600 max-w-lg mx-auto">
                  Assign a MariaDB database in <span className="font-medium text-slate-900">Database &amp; Logs → Site &amp; Workspace Access</span>{' '}
                  (target type <span className="font-mono">workspace</span>, target ID{' '}
                  <span className="font-mono">{memberId}</span>). New grants auto-sync directly to{' '}
                  {activeHost.name} and appear here immediately.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => onNavigate('database')}
                  className="h-9 px-4 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5"
                >
                  <Shield className="w-3.5 h-3.5" />
                  <span>Open Site &amp; Workspace Access</span>
                </button>
              </div>
            </div>
          )}

          {/* MCP Tools Reference for this Member Workspace */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Terminal className="w-4 h-4 text-blue-600" />
                <div>
                  <h3 className="text-xs font-semibold text-slate-900">
                    MCP Tools for Workspace MariaDB ({memberId})
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Supported on both Control-Plane <span className="font-mono">/api/mcp</span> and
                    Direct PHP <span className="font-mono">/mcp</span> with member-scoped tokens.
                  </p>
                </div>
              </div>
            </div>
            <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-4 items-stretch">
              <div className="flex flex-col space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-mono font-medium text-slate-700 whitespace-nowrap">
                    1. List Granted MariaDB Aliases
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopySnippet('list', mcpListSnippet)}
                    className="h-6 px-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-medium rounded inline-flex items-center gap-1 shrink-0"
                  >
                    {copiedKey === 'list' ? (
                      <Check className="w-3 h-3 text-emerald-600" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    <span>{copiedKey === 'list' ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
                <pre className="flex-1 p-3 bg-slate-950 text-slate-100 font-mono text-[11px] leading-relaxed rounded-lg overflow-x-auto whitespace-pre-wrap break-words">
                  {mcpListSnippet}
                </pre>
              </div>

              <div className="flex flex-col space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-mono font-medium text-slate-700 whitespace-nowrap">
                    2. Query Granted Alias
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopySnippet('query', mcpQuerySnippet)}
                    className="h-6 px-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-medium rounded inline-flex items-center gap-1 shrink-0"
                  >
                    {copiedKey === 'query' ? (
                      <Check className="w-3 h-3 text-emerald-600" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    <span>{copiedKey === 'query' ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
                <pre className="flex-1 p-3 bg-slate-950 text-slate-100 font-mono text-[11px] leading-relaxed rounded-lg overflow-x-auto whitespace-pre-wrap break-words">
                  {mcpQuerySnippet}
                </pre>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
