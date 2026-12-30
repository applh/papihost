'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, BookOpen, Database, FileText, Play, RefreshCw, Shield, ShieldAlert, Terminal } from 'lucide-react';
import { callHostProxy } from '@/lib/client/hostProxy';
import { useHostProxy } from '@/hooks/use-host-proxy';
import {
  diagnoseSqlConnectionError,
  mergeMariaDbAccessGrants,
  mergeSqlExplorerTargets,
  type MariaDbAccessGrant,
  type MariaDbPublicProfile,
  type MariaDbUseCaseProject,
  type RemoteMariaDbGrantRecord,
  type RemoteMariaDbHostRecord,
} from '@/lib/mariadbCatalog';
import MariaDbAccessTab from './mariadb/MariaDbAccessTab';
import MariaDbCredentialsTab from './mariadb/MariaDbCredentialsTab';
import MariaDbGuideTab from './mariadb/MariaDbGuideTab';
import HeartbeatDashboardTab from './HeartbeatDashboardTab';
import NotFoundMonitorTab from './NotFoundMonitorTab';
import type { HostItem, NavSection } from './types';

interface DatabaseLogsPanelProps {
  token: string;
  activeHost: HostItem | null;
  onNavigate: (section: NavSection) => void;
  initialTab?: string;
  onTabChange?: (tab: DatabaseSubTab) => void;
}

type DatabaseSubTab = 'mariadb' | 'access' | 'guide' | 'explorer' | 'logs' | 'heartbeat' | 'notfound';

const DATABASE_SUB_TABS: readonly DatabaseSubTab[] = [
  'mariadb',
  'access',
  'guide',
  'explorer',
  'logs',
  'heartbeat',
  'notfound',
];

function normalizeDatabaseSubTab(tab?: string): DatabaseSubTab {
  return tab && DATABASE_SUB_TABS.includes(tab as DatabaseSubTab)
    ? (tab as DatabaseSubTab)
    : 'mariadb';
}

export default function DatabaseLogsPanel({
  token,
  activeHost,
  onNavigate,
  initialTab,
  onTabChange,
}: DatabaseLogsPanelProps) {
  const [uncontrolledTab, setUncontrolledTab] = useState<DatabaseSubTab>(() =>
    normalizeDatabaseSubTab(initialTab)
  );
  const subTab: DatabaseSubTab = onTabChange
    ? normalizeDatabaseSubTab(initialTab)
    : uncontrolledTab;

  const setSubTab = useCallback(
    (next: DatabaseSubTab) => {
      if (onTabChange) {
        onTabChange(next);
      } else {
        setUncontrolledTab(next);
      }
    },
    [onTabChange]
  );

  // MariaDB Control Plane state (works with or without a connected PHP host)
  const [profiles, setProfiles] = useState<MariaDbPublicProfile[]>([]);
  const [grants, setGrants] = useState<MariaDbAccessGrant[]>([]);
  const [loadingMariaDb, setLoadingMariaDb] = useState<boolean>(true);
  const [mariaDbError, setMariaDbError] = useState<string | null>(null);
  const [accessDbFilter, setAccessDbFilter] = useState<string>('');
  const [templateDraftForCreds, setTemplateDraftForCreds] =
    useState<MariaDbUseCaseProject | null>(null);
  const [templateDraftForAccess, setTemplateDraftForAccess] =
    useState<MariaDbUseCaseProject | null>(null);

  // Live host site/workspace & MariaDB PHP vault discovery
  const [knownSites, setKnownSites] = useState<string[]>([]);
  const [knownWorkspaces, setKnownWorkspaces] = useState<Array<{ id: string; name: string }>>([]);
  const [remoteMariaDbState, setRemoteMariaDbState] = useState<{
    hostId: string;
    databases: RemoteMariaDbHostRecord[];
    grants: RemoteMariaDbGrantRecord[];
  }>({ hostId: '', databases: [], grants: [] });

  // SQL Explorer state
  const [explorerTarget, setExplorerTarget] = useState<string>('default');
  const [driver, setDriver] = useState<string>('');
  const [tables, setTables] = useState<Array<{ name: string; type: string }>>([]);
  const [sql, setSql] = useState('SELECT 1 AS status');
  const [paramsJson, setParamsJson] = useState('[]');
  const [explorerMaxRows, setExplorerMaxRows] = useState<number>(1000);
  const [queryResult, setQueryResult] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  // Logs state
  const [logSource, setLogSource] = useState<'php' | 'audit'>('php');
  const [logLines, setLogLines] = useState<string[]>([]);
  const [logMessage, setLogMessage] = useState<string | null>(null);
  const [loadingLogs, setLoadingLogs] = useState(false);

  const proxyCall = useHostProxy(activeHost?.id, token, {
    missingHostMessage: 'No active host selected.',
  });

  const refreshMariaDb = useCallback(async () => {
    setLoadingMariaDb(true);
    setMariaDbError(null);
    try {
      const res = await fetch('/api/mariadb', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setMariaDbError(data.error || 'Could not load MariaDB registry.');
        return;
      }
      setProfiles((data.databases as MariaDbPublicProfile[]) || []);
      setGrants((data.grants as MariaDbAccessGrant[]) || []);
    } catch {
      setMariaDbError('Network error while loading MariaDB registry.');
    } finally {
      setLoadingMariaDb(false);
    }
  }, [token]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    fetch('/api/mariadb', {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    })
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => {
        if (cancelled) return;
        if (!ok || !data.ok) {
          setMariaDbError(data.error || 'Could not load MariaDB registry.');
          return;
        }
        setMariaDbError(null);
        setProfiles((data.databases as MariaDbPublicProfile[]) || []);
        setGrants((data.grants as MariaDbAccessGrant[]) || []);
      })
      .catch(() => {
        if (!cancelled) setMariaDbError('Network error while loading MariaDB registry.');
      })
      .finally(() => {
        if (!cancelled) setLoadingMariaDb(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [token]);

  // Non-blocking lookup of live sites, member workspaces & synced PHP host MariaDB aliases
  const activeHostId = activeHost?.id || '';

  const refreshRemoteProfiles = useCallback(async () => {
    if (!activeHostId) return;
    try {
      const [dbRes, grantsRes] = await Promise.all([
        callHostProxy({
          hostId: activeHostId,
          token,
          action: 'db.mariadb.list',
          payload: {},
        }).catch(() => null),
        callHostProxy({
          hostId: activeHostId,
          token,
          action: 'db.mariadb.grants.list',
          payload: {},
        }).catch(() => null),
      ]);
      setRemoteMariaDbState((prev) => ({
        hostId: activeHostId,
        databases:
          dbRes?.ok && Array.isArray(dbRes.data?.databases)
            ? (dbRes.data.databases as RemoteMariaDbHostRecord[])
            : prev.hostId === activeHostId
              ? prev.databases
              : [],
        grants:
          grantsRes?.ok && Array.isArray(grantsRes.data?.grants)
            ? (grantsRes.data.grants as RemoteMariaDbGrantRecord[])
            : prev.hostId === activeHostId
              ? prev.grants
              : [],
      }));
    } catch {
      // Non-blocking: older PHP hosts without MariaDB tools simply omit remote vault entries
    }
  }, [activeHostId, token]);

  useEffect(() => {
    if (!activeHostId) {
      return;
    }
    let cancelled = false;
    const controller = new AbortController();

    Promise.all([
      callHostProxy({
        hostId: activeHostId,
        token,
        action: 'domains.list',
        payload: {},
        signal: controller.signal,
      }).catch(() => null),
      callHostProxy({
        hostId: activeHostId,
        token,
        action: 'members.list',
        payload: {},
        signal: controller.signal,
      }).catch(() => null),
      callHostProxy({
        hostId: activeHostId,
        token,
        action: 'db.mariadb.list',
        payload: {},
        signal: controller.signal,
      }).catch(() => null),
      callHostProxy({
        hostId: activeHostId,
        token,
        action: 'db.mariadb.grants.list',
        payload: {},
        signal: controller.signal,
      }).catch(() => null),
    ]).then(([domainsRes, membersRes, mariaDbRes, mariaGrantsRes]) => {
      if (cancelled) return;
      if (domainsRes?.ok && Array.isArray(domainsRes.data?.domains)) {
        const hosts = (domainsRes.data.domains as Array<{ host?: string }>)
          .map((d) => String(d.host || '').trim())
          .filter(Boolean);
        setKnownSites(hosts);
      }
      if (membersRes?.ok && Array.isArray(membersRes.data?.members)) {
        const members = (membersRes.data.members as Array<{ id?: string; name?: string }>)
          .map((m) => ({
            id: String(m.id || '').trim(),
            name: String(m.name || m.id || '').trim(),
          }))
          .filter((m) => m.id.length > 0);
        setKnownWorkspaces(members);
      }
      setRemoteMariaDbState({
        hostId: activeHostId,
        databases:
          mariaDbRes?.ok && Array.isArray(mariaDbRes.data?.databases)
            ? (mariaDbRes.data.databases as RemoteMariaDbHostRecord[])
            : [],
        grants:
          mariaGrantsRes?.ok && Array.isArray(mariaGrantsRes.data?.grants)
            ? (mariaGrantsRes.data.grants as RemoteMariaDbGrantRecord[])
            : [],
      });
    });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [activeHostId, token]);

  const activeRemoteProfiles = useMemo(
    () =>
      activeHostId && remoteMariaDbState.hostId === activeHostId
        ? remoteMariaDbState.databases
        : [],
    [activeHostId, remoteMariaDbState]
  );

  const activeRemoteGrants = useMemo(
    () =>
      activeHostId && remoteMariaDbState.hostId === activeHostId
        ? remoteMariaDbState.grants
        : [],
    [activeHostId, remoteMariaDbState]
  );

  const mergedAccessGrants = useMemo(
    () => mergeMariaDbAccessGrants(grants, activeRemoteGrants),
    [grants, activeRemoteGrants]
  );

  const explorerTargets = useMemo(
    () => mergeSqlExplorerTargets(profiles, activeRemoteProfiles),
    [profiles, activeRemoteProfiles]
  );

  const syncedHostTargets = useMemo(
    () => explorerTargets.filter((t) => t.onPhpHost),
    [explorerTargets]
  );

  const loadTables = useCallback(async () => {
    if (!activeHost) return;
    setError(null);
    const isAlias = explorerTarget !== 'default';
    const res = await proxyCall(
      isAlias ? 'db.mariadb.tables' : 'db.tables',
      isAlias ? { alias: explorerTarget } : {}
    );
    if (!res.ok) {
      setTables([]);
      setError(res.error || 'Could not load database tables.');
      return;
    }
    setDriver(String(res.data?.driver || (isAlias ? 'mariadb' : 'pdo')));
    setTables((res.data?.tables as Array<{ name: string; type: string }>) || []);
  }, [activeHost, explorerTarget, proxyCall]);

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

  useEffect(() => {
    if (!activeHostId) return;
    if (subTab !== 'explorer' && subTab !== 'logs') return;

    let cancelled = false;
    const controller = new AbortController();
    const isAlias = explorerTarget !== 'default';
    const action =
      subTab === 'explorer'
        ? isAlias
          ? 'db.mariadb.tables'
          : 'db.tables'
        : 'logs.tail';
    const payload =
      subTab === 'explorer'
        ? isAlias
          ? { alias: explorerTarget }
          : {}
        : { source: logSource, lines: 120 };

    callHostProxy({
      hostId: activeHostId,
      token,
      action,
      payload,
      signal: controller.signal,
    })
      .then((res) => {
        if (cancelled) return;
        if (subTab === 'explorer') {
          if (!res.ok) {
            setTables([]);
            setError(res.error || 'Could not load database tables.');
            return;
          }
          setError(null);
          setDriver(String(res.data?.driver || (isAlias ? 'mariadb' : 'pdo')));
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
      controller.abort();
    };
  }, [activeHostId, subTab, logSource, explorerTarget, token]);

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

      const isAlias = explorerTarget !== 'default';
      const res = await proxyCall(
        isAlias ? 'db.mariadb.query' : 'db.query',
        isAlias
          ? { alias: explorerTarget, sql, params: parsedParams, max_rows: explorerMaxRows }
          : { sql, params: parsedParams, max_rows: Math.min(explorerMaxRows, 500) }
      );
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
    const isAlias = explorerTarget !== 'default';
    const res = await proxyCall(
      isAlias ? 'db.mariadb.describe' : 'db.describe',
      isAlias ? { alias: explorerTarget, table: tableName } : { table: tableName }
    );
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

  function handleApplyTemplate(project: MariaDbUseCaseProject) {
    setTemplateDraftForCreds(project);
    setTemplateDraftForAccess(project);
    setSubTab('mariadb');
  }

  const rows = Array.isArray(queryResult?.rows)
    ? (queryResult.rows as Array<Record<string, unknown>>)
    : [];
  const columns = rows.length > 0 ? Object.keys(rows[0]) : [];

  const sqlDiagnosis = useMemo(() => {
    if (!error) return null;
    return diagnoseSqlConnectionError(
      error,
      explorerTarget === 'default'
        ? { kind: 'default' }
        : { kind: 'alias', alias: explorerTarget }
    );
  }, [error, explorerTarget]);

  const tabs: Array<{
    id: DatabaseSubTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'mariadb', label: `MariaDB (${explorerTargets.length})`, icon: Database },
    { id: 'access', label: `Access Grants (${mergedAccessGrants.length})`, icon: Shield },
    { id: 'guide', label: 'Guides', icon: BookOpen },
    { id: 'explorer', label: 'SQL Explorer', icon: Terminal },
    { id: 'logs', label: 'Server Logs', icon: FileText },
    { id: 'heartbeat', label: 'Heartbeat & Cron', icon: Activity },
    { id: 'notfound', label: '404 Monitor', icon: ShieldAlert },
  ];

  return (
    <div className="space-y-6">
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-xl font-bold text-slate-900">
              MariaDB, Databases &amp; Logs
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Manage shared-hosting MariaDB credentials, govern site &amp; workspace access, explore
              parameterized SQL, and tail server logs
              {activeHost ? (
                <>
                  {' '}
                  on <span className="font-medium text-slate-900">{activeHost.name}</span>.
                </>
              ) : (
                '.'
              )}
            </p>
          </div>
        </div>

        <div
          role="tablist"
          aria-label="Database and logs sections"
          className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg w-fit max-w-full"
        >
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = subTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSubTab(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
                  active
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {mariaDbError && (subTab === 'mariadb' || subTab === 'access') && (
        <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
          {mariaDbError}
        </div>
      )}

      {subTab === 'mariadb' && (
        <MariaDbCredentialsTab
          key={templateDraftForCreds ? `tpl:${templateDraftForCreds.id}` : 'creds'}
          profiles={profiles}
          remoteProfiles={activeRemoteProfiles}
          grants={grants}
          remoteGrants={activeRemoteGrants}
          loading={loadingMariaDb}
          activeHost={activeHost}
          token={token}
          templateDraft={templateDraftForCreds}
          onClearTemplateDraft={() => setTemplateDraftForCreds(null)}
          onRefresh={refreshMariaDb}
          onRefreshRemote={refreshRemoteProfiles}
          onOpenAccessForDatabase={(dbIdOrAlias) => {
            setAccessDbFilter(dbIdOrAlias);
            setSubTab('access');
          }}
          onOpenExplorerForAlias={(alias) => {
            setExplorerTarget(alias);
            setQueryResult(null);
            setError(null);
            setSubTab('explorer');
          }}
          onOpenGuide={() => setSubTab('guide')}
          onNavigate={onNavigate}
        />
      )}

      {subTab === 'access' && (
        <MariaDbAccessTab
          key={`access:${accessDbFilter}:${templateDraftForAccess?.id || ''}`}
          profiles={profiles}
          remoteProfiles={activeRemoteProfiles}
          grants={grants}
          remoteGrants={activeRemoteGrants}
          activeHost={activeHost}
          token={token}
          knownSites={activeHostId ? knownSites : []}
          knownWorkspaces={activeHostId ? knownWorkspaces : []}
          initialDatabaseFilter={accessDbFilter}
          templateDraft={templateDraftForAccess}
          onClearTemplateDraft={() => setTemplateDraftForAccess(null)}
          onRefresh={refreshMariaDb}
          onRefreshRemote={refreshRemoteProfiles}
          onOpenDatabases={() => setSubTab('mariadb')}
        />
      )}

      {subTab === 'guide' && <MariaDbGuideTab onApplyTemplate={handleApplyTemplate} />}

      {(subTab === 'explorer' || subTab === 'logs') && !activeHost && (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
          <Database className="w-7 h-7 text-slate-400 mx-auto mb-3" />
          <h2 className="font-display text-base font-semibold text-slate-900">
            Select or register a PHP host first
          </h2>
          <p className="mt-1 text-sm text-slate-600 max-w-md mx-auto">
            Connect a PHP shared hosting target to run live parameterized PDO queries or tail remote
            PHP error and audit logs.
          </p>
          <button
            type="button"
            onClick={() => onNavigate('hosts')}
            className="mt-4 h-9 px-4 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap"
          >
            Go to Hosts
          </button>
        </div>
      )}

      {subTab === 'explorer' && activeHost && (
        <div className="space-y-4">
          {error && (
            <div
              role="alert"
              className="text-xs text-red-800 bg-red-50 border border-red-200 rounded-xl px-4 py-3.5 space-y-2"
            >
              <div className="font-semibold text-red-900">
                {sqlDiagnosis?.title || 'SQL query error'}
              </div>
              <div className="font-mono text-[11px] text-red-700 break-words">{error}</div>
              {sqlDiagnosis?.hint && (
                <p className="text-red-800/90 leading-relaxed">{sqlDiagnosis.hint}</p>
              )}
              <div className="pt-1 flex flex-wrap items-center gap-2">
                {explorerTarget === 'default' &&
                  syncedHostTargets.map((target) => (
                    <button
                      key={target.alias}
                      type="button"
                      onClick={() => {
                        setExplorerTarget(target.alias);
                        setQueryResult(null);
                        setError(null);
                      }}
                      className="h-7 px-2.5 bg-white hover:bg-red-100/70 border border-red-300 text-red-900 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap"
                    >
                      Switch to MariaDB: {target.alias}
                    </button>
                  ))}
                <button
                  type="button"
                  onClick={() => setSubTab('mariadb')}
                  className="h-7 px-2.5 bg-white hover:bg-red-100/70 border border-red-300 text-red-900 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap"
                >
                  Inspect / Fix MariaDB Credentials
                </button>
              </div>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <label
                htmlFor="sql-explorer-target"
                className="text-xs font-medium text-slate-700 whitespace-nowrap"
              >
                Query Target
              </label>
              <select
                id="sql-explorer-target"
                value={explorerTarget}
                onChange={(e) => {
                  setExplorerTarget(e.target.value);
                  setQueryResult(null);
                  setError(null);
                }}
                className="h-8 px-2.5 font-mono text-xs bg-slate-50 border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-600"
              >
                <option value="default">Default Host PDO (config.php db.dsn)</option>
                {explorerTargets.map((t) => (
                  <option key={t.alias} value={t.alias}>
                    MariaDB: {t.alias} ({t.database || t.host})
                    {t.onPhpHost ? ' · synced on host' : ' · not synced yet'}
                  </option>
                ))}
              </select>
            </div>
            <span className="text-xs text-slate-500">
              {syncedHostTargets.length > 0
                ? `${syncedHostTargets.length} synced MariaDB alias${syncedHostTargets.length === 1 ? '' : 'es'} detected on ${activeHost.name}.`
                : `Sync a MariaDB profile to ${activeHost.name} first before querying its alias here.`}
            </span>
          </div>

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
                    No tables reported. Sync this MariaDB profile or configure{' '}
                    <span className="font-mono">db.dsn</span> in{' '}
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
                  <label
                    htmlFor="sql-query-input"
                    className="block text-xs font-medium text-slate-700 mb-1.5"
                  >
                    Parameterized SQL Query (prepared statement via PDO)
                  </label>
                  <textarea
                    id="sql-query-input"
                    value={sql}
                    onChange={(e) => setSql(e.target.value)}
                    rows={4}
                    spellCheck={false}
                    className="w-full p-3 font-mono text-xs bg-slate-50/50 border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                  />
                </div>

                <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                  <div className="flex-1">
                    <label
                      htmlFor="sql-params-input"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      Bind Parameters (JSON Array)
                    </label>
                    <input
                      id="sql-params-input"
                      type="text"
                      value={paramsJson}
                      onChange={(e) => setParamsJson(e.target.value)}
                      placeholder='["published", 25]'
                      className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                    />
                  </div>
                  <div className="w-full sm:w-36 shrink-0">
                    <label
                      htmlFor="sql-max-rows"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      Row Limit
                    </label>
                    <select
                      id="sql-max-rows"
                      value={explorerMaxRows}
                      onChange={(e) => setExplorerMaxRows(Number(e.target.value))}
                      className="w-full h-9 px-2.5 font-mono text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                    >
                      <option value={100}>100 rows</option>
                      <option value={500}>500 rows</option>
                      <option value={1000}>1,000 rows</option>
                      <option value={5000}>5,000 rows</option>
                      <option value={10000}>10,000 rows</option>
                      <option value={50000}>50,000 rows</option>
                    </select>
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
                      Result type:{' '}
                      <span className="font-mono text-slate-900">{String(queryResult.type)}</span>
                    </span>
                    <span className="font-mono tabular-nums">
                      {rows.length > 0
                        ? `${rows.length.toLocaleString('en-US')} row(s)${queryResult.truncated ? ' (truncated — raise Row Limit or paginate with LIMIT/OFFSET)' : ''}`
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
                    <div className="p-6 text-xs font-mono text-slate-600">
                      {JSON.stringify(queryResult, null, 2)}
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>
        </div>
      )}

      {subTab === 'logs' && activeHost && (
        <div className="space-y-4">
          {error && (
            <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
              {error}
            </div>
          )}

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
        </div>
      )}

      {subTab === 'heartbeat' && (
        <HeartbeatDashboardTab
          token={token}
          activeHost={activeHost}
          onNavigate={onNavigate}
        />
      )}

      {subTab === 'notfound' && (
        <NotFoundMonitorTab
          token={token}
          activeHost={activeHost}
          onNavigate={onNavigate}
        />
      )}
    </div>
  );
}
