'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  FileCode2,
  Folder,
  FolderPlus,
  History,
  Layers,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import type { HostItem, NavSection } from './types';
import { formatBytes, formatShortTime } from './types';

interface RemoteFileEntry {
  name: string;
  path: string;
  type: 'dir' | 'file';
  size: number;
  mtime: string;
  perms: string;
}

interface BackupSnapshot {
  id: string;
  created_at: string;
  label: string;
  files?: string[];
  created_files?: string[];
}

interface StagedBundleFile {
  path: string;
  content: string;
}

interface FilesDeployPanelProps {
  token: string;
  activeHost: HostItem | null;
  onNavigate: (section: NavSection) => void;
}

export default function FilesDeployPanel({
  token,
  activeHost,
  onNavigate,
}: FilesDeployPanelProps) {
  const [subTab, setSubTab] = useState<'explorer' | 'deploy' | 'backups'>('explorer');
  const [currentDir, setCurrentDir] = useState('');
  const [entries, setEntries] = useState<RemoteFileEntry[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ type: 'ok' | 'error'; text: string } | null>(
    null
  );

  // File editor state
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState('');
  const [fileEncoding, setFileEncoding] = useState<'utf-8' | 'base64'>('utf-8');
  const [savingFile, setSavingFile] = useState(false);
  const [newPathInput, setNewPathInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  // Atomic bundle deploy state
  const [releaseLabel, setReleaseLabel] = useState('Release update');
  const [stagedFiles, setStagedFiles] = useState<StagedBundleFile[]>([
    {
      path: 'index.php',
      content: "<?php\ndeclare(strict_types=1);\necho 'Deployed via PapiHost';\n",
    },
  ]);
  const [deployingBundle, setDeployingBundle] = useState(false);

  // Backups state
  const [backups, setBackups] = useState<BackupSnapshot[]>([]);
  const [loadingBackups, setLoadingBackups] = useState(false);

  const proxyCall = useCallback(
    async (action: string, payload: Record<string, unknown> = {}) => {
      if (!activeHost) {
        return { ok: false, error: 'No active host selected.' };
      }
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

  const loadDirectory = useCallback(
    async (dirPath: string) => {
      if (!activeHost) return;
      setLoadingList(true);
      setStatusMessage(null);
      try {
        const res = await proxyCall('files.list', { path: dirPath, recursive: false });
        if (!res.ok) {
          setEntries([]);
          setStatusMessage({ type: 'error', text: res.error || 'Failed to list directory.' });
          return;
        }
        setCurrentDir(dirPath);
        setEntries((res.data?.entries as RemoteFileEntry[]) || []);
      } catch {
        setStatusMessage({ type: 'error', text: 'Network error while listing remote files.' });
      } finally {
        setLoadingList(false);
      }
    },
    [activeHost, proxyCall]
  );

  const loadBackups = useCallback(async () => {
    if (!activeHost) return;
    setLoadingBackups(true);
    try {
      const res = await proxyCall('backups.list', {});
      if (res.ok) {
        setBackups((res.data?.backups as BackupSnapshot[]) || []);
      } else {
        setStatusMessage({ type: 'error', text: res.error || 'Failed to fetch backups.' });
      }
    } finally {
      setLoadingBackups(false);
    }
  }, [activeHost, proxyCall]);

  const activeHostId = activeHost?.id || '';
  useEffect(() => {
    if (!activeHostId) return;
    let cancelled = false;
    fetch(`/api/hosts/${encodeURIComponent(activeHostId)}/proxy`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ action: 'files.list', payload: { path: '', recursive: false } }),
    })
      .then((res) => res.json())
      .then((res) => {
        if (cancelled) return;
        setSelectedFilePath(null);
        setFileContent('');
        if (!res.ok) {
          setEntries([]);
          setStatusMessage({ type: 'error', text: res.error || 'Failed to list directory.' });
          return;
        }
        setStatusMessage(null);
        setCurrentDir('');
        setEntries((res.data?.entries as RemoteFileEntry[]) || []);
      })
      .catch(() => {
        if (!cancelled) {
          setStatusMessage({ type: 'error', text: 'Network error while listing remote files.' });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeHostId, token]);

  async function handleOpenFile(filePath: string) {
    setStatusMessage(null);
    const res = await proxyCall('files.read', { path: filePath });
    if (!res.ok) {
      setStatusMessage({ type: 'error', text: res.error || 'Unable to read file.' });
      return;
    }
    setSelectedFilePath(filePath);
    setFileEncoding(res.data?.encoding === 'base64' ? 'base64' : 'utf-8');
    setFileContent(String(res.data?.content || ''));
  }

  async function handleSaveFile() {
    if (!selectedFilePath) return;
    setSavingFile(true);
    setStatusMessage(null);
    try {
      const res = await proxyCall('files.write', {
        path: selectedFilePath,
        content: fileContent,
        encoding: fileEncoding,
        backup: true,
      });
      if (!res.ok) {
        setStatusMessage({ type: 'error', text: res.error || 'Failed to save file.' });
        return;
      }
      setStatusMessage({
        type: 'ok',
        text: res.data?.backup_id
          ? `Saved ${selectedFilePath} (backup ${res.data.backup_id})`
          : `Saved ${selectedFilePath}`,
      });
      await loadDirectory(currentDir);
    } finally {
      setSavingFile(false);
    }
  }

  async function handleCreateFileOrDir(type: 'file' | 'dir') {
    const clean = newPathInput.trim().replace(/^\/+/, '');
    if (!clean) return;
    const fullPath = currentDir ? `${currentDir}/${clean}` : clean;
    setStatusMessage(null);

    if (type === 'dir') {
      const res = await proxyCall('files.mkdir', { path: fullPath });
      if (!res.ok) {
        setStatusMessage({ type: 'error', text: res.error || 'Could not create directory.' });
        return;
      }
      setNewPathInput('');
      setStatusMessage({ type: 'ok', text: `Created directory ${fullPath}` });
      await loadDirectory(currentDir);
    } else {
      const res = await proxyCall('files.write', {
        path: fullPath,
        content: '',
        encoding: 'utf-8',
        backup: false,
      });
      if (!res.ok) {
        setStatusMessage({ type: 'error', text: res.error || 'Could not create file.' });
        return;
      }
      setNewPathInput('');
      setSelectedFilePath(fullPath);
      setFileEncoding('utf-8');
      setFileContent('');
      setStatusMessage({ type: 'ok', text: `Created ${fullPath}` });
      await loadDirectory(currentDir);
    }
  }

  async function handleDeleteEntry(entry: RemoteFileEntry) {
    setStatusMessage(null);
    const res = await proxyCall('files.delete', {
      path: entry.path,
      recursive: entry.type === 'dir',
    });
    if (!res.ok) {
      setStatusMessage({ type: 'error', text: res.error || 'Delete failed.' });
      return;
    }
    if (selectedFilePath === entry.path) {
      setSelectedFilePath(null);
      setFileContent('');
    }
    setStatusMessage({ type: 'ok', text: `Deleted ${entry.path}` });
    await loadDirectory(currentDir);
  }

  async function handleSearch() {
    if (!searchQuery.trim()) {
      await loadDirectory(currentDir);
      return;
    }
    setLoadingList(true);
    setStatusMessage(null);
    try {
      const res = await proxyCall('files.search', { query: searchQuery.trim(), path: currentDir });
      if (!res.ok) {
        setStatusMessage({ type: 'error', text: res.error || 'Search failed.' });
        return;
      }
      const matches = (res.data?.matches as Array<{ path: string; size: number }>) || [];
      setEntries(
        matches.map((m) => ({
          name: m.path,
          path: m.path,
          type: 'file',
          size: m.size,
          mtime: '',
          perms: '',
        }))
      );
    } finally {
      setLoadingList(false);
    }
  }

  async function handleDeployBundle() {
    setDeployingBundle(true);
    setStatusMessage(null);
    try {
      const validFiles = stagedFiles.filter((f) => f.path.trim().length > 0);
      const res = await proxyCall('deploy.bundle', {
        label: releaseLabel.trim() || 'Console Bundle Deploy',
        clear_opcache: true,
        files: validFiles.map((f) => ({
          path: f.path.trim(),
          content: f.content,
          encoding: 'utf-8',
        })),
      });
      if (!res.ok) {
        setStatusMessage({ type: 'error', text: res.error || 'Bundle deployment failed.' });
        return;
      }
      setStatusMessage({
        type: 'ok',
        text: `Deployed ${res.data?.deployed_count} file(s). Snapshot ID: ${res.data?.snapshot_id}`,
      });
      await loadBackups();
    } finally {
      setDeployingBundle(false);
    }
  }

  async function handleRollback(snapshotId: string) {
    setStatusMessage(null);
    const res = await proxyCall('backups.rollback', { snapshot_id: snapshotId });
    if (!res.ok) {
      setStatusMessage({ type: 'error', text: res.error || 'Rollback failed.' });
      return;
    }
    setStatusMessage({
      type: 'ok',
      text: `Restored ${res.data?.restored_count ?? 0} file(s) from ${snapshotId}.`,
    });
  }

  if (!activeHost) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
        <Folder className="w-7 h-7 text-slate-400 mx-auto mb-3" />
        <h2 className="font-display text-base font-semibold text-slate-900">
          Select or register a PHP host first
        </h2>
        <p className="mt-1 text-sm text-slate-600 max-w-md mx-auto">
          Connect a shared hosting server running <span className="font-mono text-xs">php-src</span>{' '}
          to browse files, deploy atomic releases, and restore snapshots.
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

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-slate-900">
            Files &amp; Deployments
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Target: <span className="font-medium text-slate-900">{activeHost.name}</span> ·{' '}
            <span className="font-mono text-xs">{activeHost.endpointUrl}</span>
          </p>
        </div>

        <div className="inline-flex items-center p-1 bg-slate-200/70 rounded-lg self-start">
          <button
            type="button"
            onClick={() => setSubTab('explorer')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
              subTab === 'explorer'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileCode2 className="w-3.5 h-3.5" />
            <span>File Explorer</span>
          </button>
          <button
            type="button"
            onClick={() => setSubTab('deploy')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
              subTab === 'deploy'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>Atomic Bundle</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setSubTab('backups');
              void loadBackups();
            }}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
              subTab === 'backups'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>Backups</span>
          </button>
        </div>
      </div>

      {statusMessage && (
        <div
          className={`text-xs rounded-lg px-4 py-3 border ${
            statusMessage.type === 'ok'
              ? 'bg-green-50 border-green-200 text-green-800'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          {statusMessage.text}
        </div>
      )}

      {subTab === 'explorer' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left pane: directory tree & controls */}
          <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="p-4 border-b border-slate-200 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-mono text-slate-700 truncate">
                  /{currentDir || ''}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {currentDir && (
                    <button
                      type="button"
                      onClick={() => {
                        const parent = currentDir.split('/').slice(0, -1).join('/');
                        void loadDirectory(parent);
                      }}
                      className="h-7 px-2.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md whitespace-nowrap"
                    >
                      Up
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void loadDirectory(currentDir)}
                    className="h-7 px-2.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3 h-3 ${loadingList ? 'animate-spin' : ''}`} />
                    <span>Reload</span>
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleSearch();
                  }}
                  placeholder="Search filenames or content..."
                  className="flex-1 h-8 px-2.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
                />
                <button
                  type="button"
                  onClick={() => void handleSearch()}
                  className="h-8 px-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-md"
                  title="Search"
                >
                  <Search className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={newPathInput}
                  onChange={(e) => setNewPathInput(e.target.value)}
                  placeholder="new-file.php or folder"
                  className="flex-1 h-8 px-2.5 text-xs font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
                />
                <button
                  type="button"
                  disabled={activeHost.readOnly || !newPathInput.trim()}
                  onClick={() => void handleCreateFileOrDir('file')}
                  className="h-8 px-2.5 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white text-xs font-medium rounded-md inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>File</span>
                </button>
                <button
                  type="button"
                  disabled={activeHost.readOnly || !newPathInput.trim()}
                  onClick={() => void handleCreateFileOrDir('dir')}
                  className="h-8 px-2.5 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-700 text-xs font-medium rounded-md inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  <span>Dir</span>
                </button>
              </div>
            </div>

            <div className="divide-y divide-slate-100 max-h-[480px] overflow-y-auto">
              {entries.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  {loadingList ? 'Loading remote directory...' : 'Directory is empty or unreachable.'}
                </div>
              ) : (
                entries.map((entry) => (
                  <div
                    key={entry.path}
                    className={`px-4 py-2.5 flex items-center justify-between gap-2 text-xs hover:bg-slate-50 transition-colors ${
                      selectedFilePath === entry.path ? 'bg-blue-50/70' : ''
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        entry.type === 'dir'
                          ? void loadDirectory(entry.path)
                          : void handleOpenFile(entry.path)
                      }
                      className="flex items-center gap-2 min-w-0 flex-1 text-left"
                    >
                      {entry.type === 'dir' ? (
                        <Folder className="w-4 h-4 text-blue-600 shrink-0" />
                      ) : (
                        <FileCode2 className="w-4 h-4 text-slate-400 shrink-0" />
                      )}
                      <span className="font-mono text-slate-800 truncate">{entry.name}</span>
                    </button>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono tabular-nums text-slate-400">
                        {entry.type === 'file' ? formatBytes(entry.size) : 'dir'}
                      </span>
                      {!activeHost.readOnly && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteEntry(entry)}
                          title="Delete"
                          className="p-1 text-slate-400 hover:text-red-700 rounded"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>

          {/* Right pane: file editor */}
          <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="text-xs font-mono font-medium text-slate-900 truncate">
                  {selectedFilePath || 'Select a file to inspect or edit'}
                </div>
                {selectedFilePath && (
                  <div className="text-xs text-slate-500 mt-0.5">
                    Encoding: {fileEncoding} · Auto-backup enabled on save
                  </div>
                )}
              </div>

              <button
                type="button"
                disabled={!selectedFilePath || savingFile || activeHost.readOnly}
                onClick={() => void handleSaveFile()}
                className="h-8 px-3.5 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{savingFile ? 'Saving...' : 'Save File'}</span>
              </button>
            </div>

            {selectedFilePath ? (
              <textarea
                value={fileContent}
                onChange={(e) => setFileContent(e.target.value)}
                readOnly={activeHost.readOnly}
                spellCheck={false}
                className="w-full min-h-[480px] p-4 font-mono text-xs leading-relaxed text-slate-900 bg-slate-50/40 focus:outline-none resize-y"
              />
            ) : (
              <div className="p-12 text-center text-xs text-slate-500 min-h-[340px] flex flex-col items-center justify-center">
                <FileCode2 className="w-6 h-6 text-slate-300 mb-2" />
                Click any file on the left to read its live contents from your shared hosting server.
              </div>
            )}
          </section>
        </div>
      )}

      {subTab === 'deploy' && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Atomic Multi-File Release Bundle
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Validates all paths up front, snapshots existing files for one-click rollback, writes atomically, and resets OPcache.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setStagedFiles((prev) => [...prev, { path: '', content: '' }])}
              className="h-9 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 self-start"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add File to Bundle</span>
            </button>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">Release Label</label>
            <input
              type="text"
              value={releaseLabel}
              onChange={(e) => setReleaseLabel(e.target.value)}
              placeholder="v1.2 landing page update"
              className="w-full max-w-md h-9 px-3 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
            />
          </div>

          <div className="space-y-4">
            {stagedFiles.map((item, idx) => (
              <div key={idx} className="border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex items-center gap-2">
                  <input
                    type="text"
                    value={item.path}
                    onChange={(e) =>
                      setStagedFiles((prev) =>
                        prev.map((f, i) => (i === idx ? { ...f, path: e.target.value } : f))
                      )
                    }
                    placeholder="relative/path.php"
                    className="flex-1 h-8 px-2.5 text-xs font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
                  />
                  {stagedFiles.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setStagedFiles((prev) => prev.filter((_, i) => i !== idx))}
                      className="p-1.5 text-slate-500 hover:text-red-700"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
                <textarea
                  value={item.content}
                  onChange={(e) =>
                    setStagedFiles((prev) =>
                      prev.map((f, i) => (i === idx ? { ...f, content: e.target.value } : f))
                    )
                  }
                  rows={6}
                  spellCheck={false}
                  className="w-full p-3 font-mono text-xs text-slate-900 bg-white focus:outline-none"
                />
              </div>
            ))}
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              disabled={deployingBundle || activeHost.readOnly}
              onClick={() => void handleDeployBundle()}
              className="h-10 px-5 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white text-sm font-medium rounded-lg inline-flex items-center gap-2 whitespace-nowrap"
            >
              <Upload className="w-4 h-4" />
              <span>{deployingBundle ? 'Deploying...' : 'Deploy Atomic Bundle'}</span>
            </button>
          </div>
        </section>
      )}

      {subTab === 'backups' && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Snapshot Backups on Target Host
            </h2>
            <button
              type="button"
              onClick={() => void loadBackups()}
              className="text-xs font-medium text-slate-600 hover:text-slate-900 inline-flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingBackups ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>

          {backups.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              {loadingBackups
                ? 'Loading snapshots...'
                : 'No backup snapshots found yet. Backups are created automatically before file edits and deployments.'}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-xs text-slate-500 bg-slate-50/70">
                    <th className="py-2.5 px-5 font-medium">Snapshot ID</th>
                    <th className="py-2.5 px-4 font-medium">Label</th>
                    <th className="py-2.5 px-4 font-medium">Files</th>
                    <th className="py-2.5 px-4 font-medium">Created</th>
                    <th className="py-2.5 px-5 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {backups.map((b) => (
                    <tr key={b.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-5 font-mono text-slate-900 whitespace-nowrap">{b.id}</td>
                      <td className="py-3 px-4 text-slate-700">{b.label}</td>
                      <td className="py-3 px-4 font-mono tabular-nums text-slate-600">
                        {b.files?.length ?? 0} backed up
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                        {formatShortTime(b.created_at)}
                      </td>
                      <td className="py-3 px-5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          disabled={activeHost.readOnly}
                          onClick={() => void handleRollback(b.id)}
                          className="h-8 px-3 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-800 font-medium rounded-md inline-flex items-center gap-1.5"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Rollback</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
