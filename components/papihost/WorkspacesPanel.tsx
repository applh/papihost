'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Database,
  Download,
  FileCode2,
  FolderArchive,
  Play,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  Upload,
} from 'lucide-react';
import type { HostItem, MemberRecord, NavSection, WorkspaceQuotaMetrics } from './types';
import { formatBytes, formatShortTime } from './types';

interface WorkspacesPanelProps {
  token: string;
  activeHost: HostItem | null;
  initialMemberId?: string;
  onNavigate: (section: NavSection) => void;
}

interface WorkspaceDbInfo {
  name: string;
  filename: string;
  size_bytes: number;
  modified_at: string;
}

interface VfsEntry {
  path: string;
  size: number;
  compressed_size: number;
  mtime: string | null;
  crc: string;
}

export default function WorkspacesPanel({
  token,
  activeHost,
  initialMemberId,
  onNavigate,
}: WorkspacesPanelProps) {
  const [members, setMembers] = useState<MemberRecord[]>([]);
  const [selectedMemberId, setSelectedMemberId] = useState<string>(initialMemberId || '');
  const [subTab, setSubTab] = useState<'sqlite' | 'vfs'>('sqlite');
  const [quota, setQuota] = useState<WorkspaceQuotaMetrics | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // SQLite state
  const [databases, setDatabases] = useState<WorkspaceDbInfo[]>([]);
  const [selectedDb, setSelectedDb] = useState<string>('main');
  const [newDbName, setNewDbName] = useState('');
  const [tables, setTables] = useState<Array<{ name: string; type: string }>>([]);
  const [sql, setSql] = useState(
    'CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP)'
  );
  const [paramsJson, setParamsJson] = useState('[]');
  const [queryResult, setQueryResult] = useState<Record<string, unknown> | null>(null);
  const [runningSql, setRunningSql] = useState(false);
  const [confirmDropDb, setConfirmDropDb] = useState<string | null>(null);

  // ZIP VFS state
  const [vfsEntries, setVfsEntries] = useState<VfsEntry[]>([]);
  const [vfsSearch, setVfsSearch] = useState('');
  const [debouncedVfsSearch, setDebouncedVfsSearch] = useState('');
  const [selectedVfsPath, setSelectedVfsPath] = useState<string>('');
  const [vfsContent, setVfsContent] = useState<string>('');
  const [vfsEncoding, setVfsEncoding] = useState<'utf-8' | 'base64'>('utf-8');
  const [newVfsPath, setNewVfsPath] = useState('');
  const [savingVfs, setSavingVfs] = useState(false);
  const [confirmDeleteVfsPath, setConfirmDeleteVfsPath] = useState<string | null>(null);
  const [importMode, setImportMode] = useState<'replace' | 'merge'>('merge');
  const [exportingZip, setExportingZip] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedVfsSearch(vfsSearch), 300);
    return () => clearTimeout(timer);
  }, [vfsSearch]);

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

  const loadMembers = useCallback(async () => {
    if (!activeHost) return;
    setLoading(true);
    setError(null);
    try {
      const res = await proxyCall('members.list', {});
      if (!res.ok) {
        setMembers([]);
        setError(res.error || 'Could not load members from PHP agent.');
        return;
      }
      const list = (res.data?.members as MemberRecord[]) || [];
      setMembers(list);
      setSelectedMemberId((current) => {
        if (current && list.some((m) => m.id === current)) return current;
        if (initialMemberId && list.some((m) => m.id === initialMemberId)) return initialMemberId;
        return list[0]?.id || '';
      });
    } catch {
      setError('Network error while contacting PHP agent.');
    } finally {
      setLoading(false);
    }
  }, [activeHost, initialMemberId, proxyCall]);

  useEffect(() => {
    if (!activeHost?.id) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await proxyCall('members.list', {});
        if (cancelled) return;
        if (!res.ok) {
          setMembers([]);
          setError(res.error || 'Could not load members from PHP agent.');
          return;
        }
        setError(null);
        const list = (res.data?.members as MemberRecord[]) || [];
        setMembers(list);
        setSelectedMemberId((current) => {
          if (current && list.some((m) => m.id === current)) return current;
          if (initialMemberId && list.some((m) => m.id === initialMemberId)) return initialMemberId;
          return list[0]?.id || '';
        });
      } catch {
        if (!cancelled) {
          setError('Network error while contacting PHP agent.');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeHost?.id, initialMemberId, proxyCall]);

  const loadWorkspaceStatus = useCallback(
    async (memberId: string) => {
      if (!memberId) return;
      setError(null);
      const res = await proxyCall('workspace.status', { member_id: memberId });
      if (!res.ok) {
        setError(res.error || 'Could not load workspace status.');
        return;
      }
      setQuota((res.data?.quota as WorkspaceQuotaMetrics) || null);
      const dbs = (res.data?.databases as WorkspaceDbInfo[]) || [];
      setDatabases(dbs);
      setSelectedDb((current) => {
        if (current && dbs.some((d) => d.name === current)) return current;
        return dbs[0]?.name || 'main';
      });
    },
    [proxyCall]
  );

  const loadDbTables = useCallback(
    async (memberId: string, dbName: string) => {
      if (!memberId || !dbName) return;
      const res = await proxyCall('workspace.db.query', {
        member_id: memberId,
        db_name: dbName,
        mode: 'tables',
      });
      if (!res.ok) {
        setTables([]);
        setError(res.error || 'Could not list SQLite tables.');
        return;
      }
      setTables((res.data?.tables as Array<{ name: string; type: string }>) || []);
    },
    [proxyCall]
  );

  const loadVfsEntries = useCallback(
    async (memberId: string, search = '') => {
      if (!memberId) return;
      const res = await proxyCall('workspace.vfs.list', {
        member_id: memberId,
        search,
      });
      if (!res.ok) {
        setVfsEntries([]);
        setError(res.error || 'Could not inspect workspace.zip.');
        return;
      }
      setVfsEntries((res.data?.entries as VfsEntry[]) || []);
      if (res.data?.quota) {
        setQuota(res.data.quota as WorkspaceQuotaMetrics);
      }
    },
    [proxyCall]
  );

  useEffect(() => {
    if (!selectedMemberId) return;
    let cancelled = false;
    (async () => {
      const res = await proxyCall('workspace.status', { member_id: selectedMemberId });
      if (cancelled) return;
      if (!res.ok) {
        setError(res.error || 'Could not load workspace status.');
        return;
      }
      setError(null);
      setQuota((res.data?.quota as WorkspaceQuotaMetrics) || null);
      const dbs = (res.data?.databases as WorkspaceDbInfo[]) || [];
      setDatabases(dbs);
      setSelectedDb((current) => {
        if (current && dbs.some((d) => d.name === current)) return current;
        return dbs[0]?.name || 'main';
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedMemberId, proxyCall]);

  useEffect(() => {
    if (!selectedMemberId) return;
    let cancelled = false;
    (async () => {
      if (subTab === 'sqlite') {
        if (!selectedDb) return;
        const res = await proxyCall('workspace.db.query', {
          member_id: selectedMemberId,
          db_name: selectedDb,
          mode: 'tables',
        });
        if (cancelled) return;
        if (!res.ok) {
          setTables([]);
          setError(res.error || 'Could not list SQLite tables.');
          return;
        }
        setTables((res.data?.tables as Array<{ name: string; type: string }>) || []);
      } else {
        const res = await proxyCall('workspace.vfs.list', {
          member_id: selectedMemberId,
          search: debouncedVfsSearch,
        });
        if (cancelled) return;
        if (!res.ok) {
          setVfsEntries([]);
          setError(res.error || 'Could not inspect workspace.zip.');
          return;
        }
        setVfsEntries((res.data?.entries as VfsEntry[]) || []);
        if (res.data?.quota) {
          setQuota(res.data.quota as WorkspaceQuotaMetrics);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedMemberId, subTab, selectedDb, debouncedVfsSearch, proxyCall]);

  // --- SQLite Handlers ---

  async function handleCreateDb(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedMemberId || !newDbName.trim()) return;
    setError(null);
    setNotice(null);
    const res = await proxyCall('workspace.db.create', {
      member_id: selectedMemberId,
      db_name: newDbName.trim().toLowerCase(),
    });
    if (!res.ok) {
      setError(res.error || 'Could not create database.');
      return;
    }
    const createdName = String(res.data?.db_name || newDbName.trim().toLowerCase());
    setNewDbName('');
    setNotice(`Created SQLite database "${createdName}.sqlite".`);
    await loadWorkspaceStatus(selectedMemberId);
    setSelectedDb(createdName);
  }

  async function handleDropDb(dbName: string) {
    if (!selectedMemberId) return;
    setError(null);
    setNotice(null);
    const res = await proxyCall('workspace.db.drop', {
      member_id: selectedMemberId,
      db_name: dbName,
    });
    if (!res.ok) {
      setError(res.error || 'Could not drop database.');
      return;
    }
    setConfirmDropDb(null);
    setNotice(`Dropped SQLite database "${dbName}.sqlite".`);
    setQueryResult(null);
    await loadWorkspaceStatus(selectedMemberId);
  }

  async function handleDescribeTable(tableName: string) {
    if (!selectedMemberId) return;
    setError(null);
    const res = await proxyCall('workspace.db.query', {
      member_id: selectedMemberId,
      db_name: selectedDb,
      mode: 'describe',
      table: tableName,
    });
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

  async function handleRunSql(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedMemberId) return;
    setError(null);
    setNotice(null);
    setRunningSql(true);
    try {
      let parsedParams: unknown[] = [];
      if (paramsJson.trim()) {
        const candidate = JSON.parse(paramsJson);
        if (!Array.isArray(candidate)) {
          setError('Bind parameters must be a JSON array.');
          return;
        }
        parsedParams = candidate;
      }

      const res = await proxyCall('workspace.db.query', {
        member_id: selectedMemberId,
        db_name: selectedDb,
        mode: 'query',
        sql,
        params: parsedParams,
        max_rows: 100,
      });
      if (!res.ok) {
        setError(res.error || 'SQL execution failed.');
        return;
      }
      setQueryResult(res.data as Record<string, unknown>);
      if (res.data?.quota) {
        setQuota(res.data.quota as WorkspaceQuotaMetrics);
      }
      await loadDbTables(selectedMemberId, selectedDb);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid JSON parameters.');
    } finally {
      setRunningSql(false);
    }
  }

  // --- ZIP VFS Handlers ---

  async function handleOpenVfsFile(filePath: string) {
    if (!selectedMemberId) return;
    setError(null);
    setNotice(null);
    const res = await proxyCall('workspace.vfs.read', {
      member_id: selectedMemberId,
      path: filePath,
    });
    if (!res.ok) {
      setError(res.error || 'Could not read virtual file.');
      return;
    }
    setSelectedVfsPath(String(res.data?.path || filePath));
    setVfsEncoding(res.data?.encoding === 'base64' ? 'base64' : 'utf-8');
    setVfsContent(String(res.data?.content || ''));
  }

  async function handleSaveVfsFile(e: React.FormEvent) {
    e.preventDefault();
    const targetPath = (selectedVfsPath || newVfsPath).trim();
    if (!selectedMemberId || !targetPath) return;
    setError(null);
    setNotice(null);
    setSavingVfs(true);
    try {
      const res = await proxyCall('workspace.vfs.write', {
        member_id: selectedMemberId,
        path: targetPath,
        content: vfsContent,
        encoding: vfsEncoding,
      });
      if (!res.ok) {
        setError(res.error || 'Could not write file into workspace.zip.');
        return;
      }
      setSelectedVfsPath(String(res.data?.path || targetPath));
      setNewVfsPath('');
      setNotice(`Saved "${String(res.data?.path || targetPath)}" inside workspace.zip.`);
      if (res.data?.quota) {
        setQuota(res.data.quota as WorkspaceQuotaMetrics);
      }
      await loadVfsEntries(selectedMemberId, vfsSearch);
    } finally {
      setSavingVfs(false);
    }
  }

  async function handleDeleteVfsFile(filePath: string) {
    if (!selectedMemberId) return;
    setError(null);
    setNotice(null);
    const res = await proxyCall('workspace.vfs.delete', {
      member_id: selectedMemberId,
      path: filePath,
      recursive: false,
    });
    if (!res.ok) {
      setError(res.error || 'Could not delete file from workspace.zip.');
      return;
    }
    setConfirmDeleteVfsPath(null);
    if (selectedVfsPath === filePath) {
      setSelectedVfsPath('');
      setVfsContent('');
    }
    setNotice(`Removed "${filePath}" from workspace.zip.`);
    if (res.data?.quota) {
      setQuota(res.data.quota as WorkspaceQuotaMetrics);
    }
    await loadVfsEntries(selectedMemberId, debouncedVfsSearch);
  }

  async function handleExportZip() {
    if (!selectedMemberId) return;
    setError(null);
    setExportingZip(true);
    try {
      const res = await proxyCall('workspace.vfs.export', { member_id: selectedMemberId });
      if (!res.ok || !res.data?.zip_base64) {
        setError(res.error || 'Could not export workspace ZIP.');
        return;
      }
      const binary = atob(String(res.data.zip_base64));
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const blob = new Blob([bytes], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = String(res.data.filename || `${selectedMemberId}-workspace.zip`);
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch {
      setError('Failed to decode exported workspace ZIP.');
    } finally {
      setExportingZip(false);
    }
  }

  async function handleImportZipFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !selectedMemberId) return;

    setError(null);
    setNotice(null);
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let binary = '';
      for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      const zipBase64 = btoa(binary);

      const res = await proxyCall('workspace.vfs.import', {
        member_id: selectedMemberId,
        zip_base64: zipBase64,
        mode: importMode,
      });
      if (!res.ok) {
        setError(res.error || 'ZIP import failed.');
        return;
      }
      setNotice(
        `Imported ${String(res.data?.imported_entries ?? 0)} file(s) (${importMode} mode · ${String(res.data?.total_entries ?? 0)} total in workspace.zip).`
      );
      if (res.data?.quota) {
        setQuota(res.data.quota as WorkspaceQuotaMetrics);
      }
      await loadVfsEntries(selectedMemberId, vfsSearch);
    } catch {
      setError('Could not read uploaded ZIP file.');
    }
  }

  if (!activeHost) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
        <FolderArchive className="w-7 h-7 text-slate-400 mx-auto mb-3" />
        <h2 className="font-display text-base font-semibold text-slate-900">
          Select or register a PHP host first
        </h2>
        <p className="mt-1 text-sm text-slate-600 max-w-md mx-auto">
          Connect a PHP shared hosting agent to explore per-member SQLite databases and ZIP virtual
          filesystems.
        </p>
        <button
          type="button"
          onClick={() => onNavigate('hosts')}
          className="mt-4 h-9 px-4 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg whitespace-nowrap"
        >
          Go to PHP Hosts
        </button>
      </div>
    );
  }

  if (!loading && members.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
        <FolderArchive className="w-7 h-7 text-slate-400 mx-auto mb-3" />
        <h2 className="font-display text-base font-semibold text-slate-900">
          No member workspaces provisioned yet
        </h2>
        <p className="mt-1 text-sm text-slate-600 max-w-md mx-auto">
          Create a member first to automatically provision their isolated SQLite databases and
          portable <span className="font-mono text-xs">workspace.zip</span> virtual filesystem.
        </p>
        <button
          type="button"
          onClick={() => onNavigate('members')}
          className="mt-4 h-9 px-4 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg whitespace-nowrap"
        >
          Go to Members
        </button>
      </div>
    );
  }

  const rows = Array.isArray(queryResult?.rows)
    ? (queryResult.rows as Array<Record<string, unknown>>)
    : [];
  const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
  const usagePct = quota?.usage_percent ?? 0;

  return (
    <div className="space-y-6">
      {/* Header + Member Switcher + Sub-View Tabs */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-slate-900">Virtual Workspaces</h1>
          <p className="mt-1 text-sm text-slate-600">
            Isolated per-member SQLite databases and atomic ZIP archive virtual filesystems on{' '}
            <span className="font-medium text-slate-900">{activeHost.name}</span>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <select
            aria-label="Select member workspace"
            value={selectedMemberId}
            onChange={(e) => {
              setSelectedMemberId(e.target.value);
              setSelectedVfsPath('');
              setVfsContent('');
              setQueryResult(null);
            }}
            className="h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
          >
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} ({m.id})
              </option>
            ))}
          </select>

          <div className="inline-flex items-center p-1 bg-slate-200/70 rounded-lg">
            <button
              type="button"
              onClick={() => setSubTab('sqlite')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
                subTab === 'sqlite'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Database className="w-3.5 h-3.5" />
              <span>SQLite Databases</span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab('vfs')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
                subTab === 'vfs'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FolderArchive className="w-3.5 h-3.5" />
              <span>ZIP Virtual Filesystem</span>
            </button>
          </div>
        </div>
      </div>

      {/* Quota Telemetry Bar */}
      {quota && (
        <section className="bg-white border border-slate-200 rounded-xl px-5 py-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex-1 min-w-0 space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-700">
                Storage Quota · <span className="font-mono">{selectedMemberId}</span>
              </span>
              <span
                className={`font-mono tabular-nums font-medium ${
                  usagePct >= 90
                    ? 'text-red-700'
                    : usagePct >= 75
                      ? 'text-amber-700'
                      : 'text-slate-700'
                }`}
              >
                {formatBytes(quota.total_bytes)} / {formatBytes(quota.quota_bytes)} ({usagePct}%)
              </span>
            </div>
            <div className="h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
              <div
                className={`h-full transition-all ${
                  usagePct >= 90 ? 'bg-red-600' : usagePct >= 75 ? 'bg-amber-500' : 'bg-blue-600'
                }`}
                style={{ width: `${Math.min(100, Math.max(2, usagePct))}%` }}
              />
            </div>
          </div>

          <div className="flex items-center gap-5 text-xs text-slate-600 shrink-0 font-mono tabular-nums">
            <div>
              DBs: <span className="text-slate-900 font-medium">{quota.db_count}/{quota.max_dbs}</span>{' '}
              ({formatBytes(quota.db_bytes)})
            </div>
            <div>
              ZIP VFS:{' '}
              <span className="text-slate-900 font-medium">
                {quota.vfs_entries}/{quota.max_vfs_entries}
              </span>{' '}
              ({formatBytes(quota.vfs_bytes)})
            </div>
          </div>
        </section>
      )}

      {error && (
        <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
          {error}
        </div>
      )}

      {notice && (
        <div className="text-xs text-green-800 bg-green-50 border border-green-200 rounded-lg px-4 py-3">
          {notice}
        </div>
      )}

      {subTab === 'sqlite' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Named SQLite DBs + Table List */}
          <section className="lg:col-span-4 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-900">Named SQLite Databases</span>
              <button
                type="button"
                onClick={() => void loadWorkspaceStatus(selectedMemberId)}
                className="text-xs text-slate-600 hover:text-slate-900 inline-flex items-center gap-1"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Reload</span>
              </button>
            </div>

            <form onSubmit={handleCreateDb} className="p-3 border-b border-slate-200 flex items-center gap-2">
              <input
                type="text"
                value={newDbName}
                onChange={(e) => setNewDbName(e.target.value)}
                placeholder="New DB name (e.g. crm)"
                className="flex-1 h-8 px-2.5 text-xs font-mono bg-slate-50 border border-slate-300 rounded-md focus:outline-none focus:bg-white focus:border-blue-600"
              />
              <button
                type="submit"
                className="h-8 px-2.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-md inline-flex items-center gap-1 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Create</span>
              </button>
            </form>

            <div className="divide-y divide-slate-100">
              {databases.map((db) => (
                <div
                  key={db.name}
                  className={`px-4 py-2.5 flex items-center justify-between gap-2 text-xs ${
                    selectedDb === db.name ? 'bg-blue-50 text-blue-900' : 'hover:bg-slate-50 text-slate-800'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedDb(db.name)}
                    className="flex-1 text-left min-w-0"
                  >
                    <div className="font-mono font-medium truncate">{db.filename}</div>
                    <div className="font-mono tabular-nums text-[11px] text-slate-500">
                      {formatBytes(db.size_bytes)} · {formatShortTime(db.modified_at)}
                    </div>
                  </button>
                  {db.name !== 'main' && (
                    confirmDropDb === db.name ? (
                      <div className="inline-flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleDropDb(db.name)}
                          className="h-6 px-2 bg-red-600 hover:bg-red-700 text-white text-[11px] font-medium rounded"
                        >
                          Drop
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDropDb(null)}
                          className="h-6 px-1.5 text-[11px] text-slate-500 hover:text-slate-900"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDropDb(db.name)}
                        title={`Drop ${db.filename}`}
                        className="p-1 text-slate-400 hover:text-red-700 rounded"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )
                  )}
                </div>
              ))}
            </div>

            <div className="px-4 py-2.5 bg-slate-50 border-y border-slate-200 text-xs font-semibold text-slate-700">
              Tables in <span className="font-mono">{selectedDb}.sqlite</span>
            </div>
            <div className="divide-y divide-slate-100 max-h-[260px] overflow-y-auto">
              {tables.length === 0 ? (
                <div className="p-5 text-center text-xs text-slate-500">
                  No tables yet. Run a <span className="font-mono">CREATE TABLE</span> statement on the right.
                </div>
              ) : (
                tables.map((t) => (
                  <button
                    key={t.name}
                    type="button"
                    onClick={() => void handleDescribeTable(t.name)}
                    className="w-full px-4 py-2 text-left hover:bg-slate-50 flex items-center justify-between text-xs"
                  >
                    <span className="font-mono text-slate-800">{t.name}</span>
                    <span className="text-slate-400">{t.type}</span>
                  </button>
                ))
              )}
            </div>
          </section>

          {/* SQLite Query Runner */}
          <section className="lg:col-span-8 space-y-5">
            <form
              onSubmit={handleRunSql}
              className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
            >
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="ws-sql" className="text-xs font-medium text-slate-700">
                    Parameterized SQLite Query ·{' '}
                    <span className="font-mono text-slate-900">{selectedMemberId}/{selectedDb}.sqlite</span>
                  </label>
                  <span className="text-[11px] font-mono text-slate-400">
                    ATTACH blocked · Single statement
                  </span>
                </div>
                <textarea
                  id="ws-sql"
                  value={sql}
                  onChange={(e) => setSql(e.target.value)}
                  rows={4}
                  spellCheck={false}
                  className="w-full p-3 font-mono text-xs bg-slate-50/50 border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
              </div>

              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                <div className="flex-1">
                  <label htmlFor="ws-sql-params" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Bind Parameters (JSON Array)
                  </label>
                  <input
                    id="ws-sql-params"
                    type="text"
                    value={paramsJson}
                    onChange={(e) => setParamsJson(e.target.value)}
                    placeholder='["First Note"]'
                    className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                  />
                </div>
                <button
                  type="submit"
                  disabled={runningSql}
                  className="h-9 px-4 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>{runningSql ? 'Running...' : 'Execute SQL'}</span>
                </button>
              </div>
            </form>

            {queryResult && (
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between text-xs text-slate-600">
                  <span>
                    Result: <span className="font-mono text-slate-900">{String(queryResult.type)}</span>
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
                  <pre className="p-5 text-xs font-mono text-slate-700 overflow-auto">
                    {JSON.stringify(queryResult, null, 2)}
                  </pre>
                )}
              </div>
            )}
          </section>
        </div>
      ) : (
        /* ZIP Archive Virtual Filesystem Explorer */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-900">
                workspace.zip ({vfsEntries.length} files)
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={exportingZip}
                  onClick={() => void handleExportZip()}
                  className="h-7 px-2.5 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <Download className="w-3 h-3" />
                  <span>{exportingZip ? 'Exporting...' : 'Export ZIP'}</span>
                </button>
                <select
                  aria-label="ZIP import mode"
                  value={importMode}
                  onChange={(e) => setImportMode(e.target.value as 'replace' | 'merge')}
                  className="h-7 px-1.5 text-[11px] bg-white border border-slate-300 rounded-md"
                >
                  <option value="merge">Merge</option>
                  <option value="replace">Replace</option>
                </select>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="h-7 px-2.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-md inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <Upload className="w-3 h-3" />
                  <span>Import</span>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".zip,application/zip"
                  onChange={(e) => void handleImportZipFile(e)}
                  className="hidden"
                />
              </div>
            </div>

            <div className="p-3 border-b border-slate-200 flex items-center gap-2">
              <input
                type="text"
                value={vfsSearch}
                onChange={(e) => setVfsSearch(e.target.value)}
                placeholder="Filter virtual file paths..."
                className="flex-1 h-8 px-2.5 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-blue-600"
              />
              <button
                type="button"
                onClick={() => {
                  setSelectedVfsPath('');
                  setNewVfsPath('notes/welcome.md');
                  setVfsEncoding('utf-8');
                  setVfsContent('# Workspace Notes\n\nStored inside workspace.zip.\n');
                }}
                className="h-8 px-2.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-md inline-flex items-center gap-1 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>New File</span>
              </button>
            </div>

            <div className="divide-y divide-slate-100 max-h-[440px] overflow-y-auto">
              {vfsEntries.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  No files inside <span className="font-mono">workspace.zip</span> yet.
                </div>
              ) : (
                vfsEntries.map((entry) => (
                  <div
                    key={entry.path}
                    className={`px-4 py-2.5 flex items-center justify-between gap-2 text-xs ${
                      selectedVfsPath === entry.path
                        ? 'bg-blue-50 text-blue-900'
                        : 'hover:bg-slate-50 text-slate-800'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => void handleOpenVfsFile(entry.path)}
                      className="flex-1 text-left min-w-0 flex items-center gap-2"
                    >
                      <FileCode2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <div className="min-w-0">
                        <div className="font-mono truncate">{entry.path}</div>
                        <div className="font-mono tabular-nums text-[11px] text-slate-500">
                          {formatBytes(entry.size)} raw · {formatBytes(entry.compressed_size)} zip
                        </div>
                      </div>
                    </button>
                    {confirmDeleteVfsPath === entry.path ? (
                      <div className="inline-flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleDeleteVfsFile(entry.path)}
                          className="h-6 px-2 bg-red-600 hover:bg-red-700 text-white text-[11px] font-medium rounded"
                        >
                          Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteVfsPath(null)}
                          className="h-6 px-1.5 text-[11px] text-slate-500 hover:text-slate-900"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteVfsPath(entry.path)}
                        title={`Delete ${entry.path}`}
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

          <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5">
            <form onSubmit={handleSaveVfsFile} className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 pb-3 border-b border-slate-200">
                <div className="flex-1">
                  <label htmlFor="vfs-path" className="block text-xs font-medium text-slate-700 mb-1">
                    Virtual Path inside <span className="font-mono">workspace.zip</span>
                  </label>
                  <input
                    id="vfs-path"
                    type="text"
                    required
                    value={selectedVfsPath || newVfsPath}
                    onChange={(e) => {
                      setSelectedVfsPath('');
                      setNewVfsPath(e.target.value);
                    }}
                    placeholder="docs/readme.md"
                    className="w-full h-9 px-3 font-mono text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                  />
                </div>

                <div className="flex items-center gap-2">
                  <select
                    aria-label="Content encoding"
                    value={vfsEncoding}
                    onChange={(e) => setVfsEncoding(e.target.value as 'utf-8' | 'base64')}
                    className="h-9 px-2.5 text-xs font-mono bg-white border border-slate-300 rounded-lg"
                  >
                    <option value="utf-8">UTF-8</option>
                    <option value="base64">Base64</option>
                  </select>
                  <button
                    type="submit"
                    disabled={savingVfs}
                    className="h-9 px-4 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{savingVfs ? 'Writing...' : 'Write to ZIP'}</span>
                  </button>
                </div>
              </div>

              <textarea
                value={vfsContent}
                onChange={(e) => setVfsContent(e.target.value)}
                rows={15}
                spellCheck={false}
                placeholder="Select a file from workspace.zip or enter a virtual path above to create one..."
                className="w-full p-3.5 font-mono text-xs bg-slate-950 text-slate-100 rounded-lg focus:outline-none leading-relaxed"
              />
            </form>
          </section>
        </div>
      )}
    </div>
  );
}
