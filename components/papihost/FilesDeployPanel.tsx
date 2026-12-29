'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  FileArchive,
  FileCode2,
  Folder,
  FolderPlus,
  Globe,
  History,
  Layers,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { callHostProxy } from '@/lib/client/hostProxy';
import { useHostProxy } from '@/hooks/use-host-proxy';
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
  type?: string;
  version?: string | null;
  created_at: string;
  label: string;
  files?: string[];
  created_files?: string[];
  removed_files?: string[];
}

interface ReleaseHistoryEntry {
  snapshot_id?: string | null;
  type?: string;
  status?: string;
  version?: string | null;
  label?: string;
  mode?: string;
  source_url?: string | null;
  archive_sha256?: string | null;
  deployed_count?: number;
  deleted_count?: number;
  maintenance_mode?: boolean;
  health_check?: {
    ok?: boolean;
    url?: string;
    status_code?: number;
    expected_status?: number;
    latency_ms?: number;
    error?: string | null;
  } | null;
  ts?: string | null;
}

interface ZipUpgradePreview {
  dry_run: boolean;
  mode: string;
  version?: string | null;
  label: string;
  archive_sha256: string;
  archive_bytes: number;
  uncompressed_bytes: number;
  stripped_root: string | null;
  file_count: number;
  to_create_count: number;
  to_update_count: number;
  to_delete_count: number;
  preserved_count: number;
  skipped_protected_count: number;
  to_create: string[];
  to_update: string[];
  to_delete: string[];
  preserved: string[];
  skipped_protected: string[];
}

interface StagedBundleFile {
  path: string;
  content: string;
}

type FilesSubTab = 'explorer' | 'deploy' | 'zip-upgrade' | 'backups';

const FILES_SUB_TABS: readonly FilesSubTab[] = ['explorer', 'deploy', 'zip-upgrade', 'backups'];

function normalizeFilesSubTab(tab?: string): FilesSubTab {
  return tab && FILES_SUB_TABS.includes(tab as FilesSubTab) ? (tab as FilesSubTab) : 'explorer';
}

interface FilesDeployPanelProps {
  token: string;
  activeHost: HostItem | null;
  onNavigate: (section: NavSection) => void;
  initialTab?: string;
  onTabChange?: (tab: FilesSubTab) => void;
}

export default function FilesDeployPanel({
  token,
  activeHost,
  onNavigate,
  initialTab,
  onTabChange,
}: FilesDeployPanelProps) {
  const [uncontrolledTab, setUncontrolledTab] = useState<FilesSubTab>(() =>
    normalizeFilesSubTab(initialTab)
  );
  const subTab: FilesSubTab = onTabChange ? normalizeFilesSubTab(initialTab) : uncontrolledTab;

  const setSubTab = useCallback(
    (next: FilesSubTab) => {
      if (onTabChange) {
        onTabChange(next);
      } else {
        setUncontrolledTab(next);
      }
    },
    [onTabChange]
  );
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
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null);

  // Atomic bundle deploy state
  const [releaseLabel, setReleaseLabel] = useState('Release update');
  const [stagedFiles, setStagedFiles] = useState<StagedBundleFile[]>([
    {
      path: 'hello.php',
      content: "<?php\ndeclare(strict_types=1);\necho 'Deployed via PapiHost';\n",
    },
  ]);
  const [deployingBundle, setDeployingBundle] = useState(false);

  // Full-project ZIP release upgrade state
  const [zipSource, setZipSource] = useState<'upload' | 'url'>('upload');
  const [zipFile, setZipFile] = useState<File | null>(null);
  const [zipRemoteUrl, setZipRemoteUrl] = useState('');
  const [zipExpectedSha256, setZipExpectedSha256] = useState('');
  const [zipVersion, setZipVersion] = useState('v2.0.0');
  const [zipLabel, setZipLabel] = useState('');
  const [zipMode, setZipMode] = useState<'replace' | 'merge'>('replace');
  const [zipStripRoot, setZipStripRoot] = useState(true);
  const [zipPreservePaths, setZipPreservePaths] = useState('uploads, .well-known');
  const [zipMaintenanceMode, setZipMaintenanceMode] = useState(true);
  const [zipHealthCheckUrl, setZipHealthCheckUrl] = useState('');
  const [zipAutoRollback, setZipAutoRollback] = useState(true);
  const [zipStagedUploadId, setZipStagedUploadId] = useState<string | null>(null);
  const [zipUploadProgress, setZipUploadProgress] = useState<string | null>(null);
  const [zipPreview, setZipPreview] = useState<ZipUpgradePreview | null>(null);
  const [runningZipUpgrade, setRunningZipUpgrade] = useState(false);

  // Release history state
  const [releases, setReleases] = useState<ReleaseHistoryEntry[]>([]);
  const [activeRelease, setActiveRelease] = useState<ReleaseHistoryEntry | null>(null);
  const [loadingReleases, setLoadingReleases] = useState(false);

  // Backups state
  const [backups, setBackups] = useState<BackupSnapshot[]>([]);
  const [loadingBackups, setLoadingBackups] = useState(false);

  const proxyCall = useHostProxy(activeHost?.id, token, {
    missingHostMessage: 'No active host selected.',
  });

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

  const loadReleases = useCallback(async () => {
    if (!activeHost) return;
    setLoadingReleases(true);
    try {
      const res = await proxyCall('deploy.releases', { limit: 25 });
      if (res.ok) {
        setReleases((res.data?.releases as ReleaseHistoryEntry[]) || []);
        setActiveRelease((res.data?.active_release as ReleaseHistoryEntry | null) || null);
      } else {
        setReleases([]);
        setActiveRelease(null);
      }
    } finally {
      setLoadingReleases(false);
    }
  }, [activeHost, proxyCall]);

  const activeHostId = activeHost?.id || '';
  useEffect(() => {
    if (!activeHostId) return;
    let cancelled = false;
    const controller = new AbortController();

    callHostProxy({
      hostId: activeHostId,
      token,
      action: 'files.list',
      payload: { path: '', recursive: false },
      signal: controller.signal,
    })
      .then((res) => {
        if (cancelled) return;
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
      controller.abort();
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
    setConfirmDeletePath(null);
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

  function uint8ToBase64(bytes: Uint8Array): string {
    const chunkSize = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  async function stageOrReadZipArchive(file: File): Promise<{ upload_id?: string; zip_base64?: string }> {
    if (zipStagedUploadId) {
      return { upload_id: zipStagedUploadId };
    }

    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const INLINE_LIMIT = 1_500_000; // 1.5 MB inline, larger archives use multi-chunk staging

    if (bytes.length <= INLINE_LIMIT) {
      return { zip_base64: uint8ToBase64(bytes) };
    }

    const CHUNK_SIZE = 1_500_000;
    const totalChunks = Math.ceil(bytes.length / CHUNK_SIZE);
    let uploadId = '';

    for (let idx = 0; idx < totalChunks; idx++) {
      setZipUploadProgress(`Staging release archive: chunk ${idx + 1} of ${totalChunks}...`);
      const slice = bytes.subarray(idx * CHUNK_SIZE, Math.min(bytes.length, (idx + 1) * CHUNK_SIZE));
      const res = await proxyCall('deploy.zip.stage', {
        upload_id: uploadId,
        chunk_index: idx,
        total_chunks: totalChunks,
        chunk_base64: uint8ToBase64(slice),
      });
      if (!res.ok || !res.data?.upload_id) {
        throw new Error(res.error || `Failed staging chunk ${idx + 1}/${totalChunks}.`);
      }
      uploadId = String(res.data.upload_id);
    }

    setZipStagedUploadId(uploadId);
    setZipUploadProgress(null);
    return { upload_id: uploadId };
  }

  async function handleZipUpgrade(dryRun: boolean) {
    if (zipSource === 'upload' && !zipFile) {
      setStatusMessage({ type: 'error', text: 'Select a .zip release archive first.' });
      return;
    }
    if (zipSource === 'url' && !zipRemoteUrl.trim()) {
      setStatusMessage({ type: 'error', text: 'Enter a public HTTPS release ZIP URL first.' });
      return;
    }

    setRunningZipUpgrade(true);
    setStatusMessage(null);
    try {
      const preserveList = zipPreservePaths
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);

      const commonPayload: Record<string, unknown> = {
        version: zipVersion.trim(),
        label:
          zipLabel.trim() ||
          `Upgrade ${zipVersion.trim() || (zipSource === 'upload' ? zipFile?.name || 'release' : 'from URL')}`,
        mode: zipMode,
        strip_root: zipStripRoot,
        preserve_paths: preserveList,
        dry_run: dryRun,
        clear_opcache: true,
        maintenance_mode: zipMaintenanceMode,
        health_check_url: zipHealthCheckUrl.trim(),
        auto_rollback: zipAutoRollback,
      };

      if (zipExpectedSha256.trim()) {
        commonPayload.sha256 = zipExpectedSha256.trim().toLowerCase();
      }

      let res: { ok: boolean; error?: string; data?: Record<string, unknown> };

      if (zipSource === 'url') {
        setZipUploadProgress(
          dryRun
            ? 'Downloading release ZIP on target host for dry-run diff...'
            : 'Downloading and applying release ZIP from URL...'
        );
        res = await proxyCall('deploy.zip.url', {
          ...commonPayload,
          url: zipRemoteUrl.trim(),
        });
      } else {
        const archiveRef = await stageOrReadZipArchive(zipFile as File);
        setZipUploadProgress(
          dryRun ? 'Inspecting ZIP diff on target host...' : 'Applying full project upgrade...'
        );
        res = await proxyCall('deploy.zip', {
          ...archiveRef,
          ...commonPayload,
        });
      }

      if (!res.ok) {
        setStatusMessage({ type: 'error', text: res.error || 'ZIP release upgrade failed.' });
        return;
      }

      if (dryRun) {
        setZipPreview((res.data as unknown as ZipUpgradePreview) || null);
        setStatusMessage({
          type: 'ok',
          text: `Dry-run complete: ${res.data?.to_create_count ?? 0} create, ${res.data?.to_update_count ?? 0} update, ${res.data?.to_delete_count ?? 0} delete.`,
        });
      } else {
        setZipPreview(null);
        setZipStagedUploadId(null);

        if (res.data?.auto_rolled_back) {
          const hc = res.data?.health_check as { status_code?: number; error?: string } | undefined;
          setStatusMessage({
            type: 'error',
            text: `Post-upgrade health check failed (${hc?.error || `HTTP ${hc?.status_code ?? 0}`}). Automatically rolled back to snapshot ${res.data?.snapshot_id}.`,
          });
        } else {
          const hc = res.data?.health_check as { ok?: boolean; status_code?: number } | undefined;
          const healthSuffix = hc?.ok ? ` · Health check HTTP ${hc.status_code} OK` : '';
          setStatusMessage({
            type: 'ok',
            text: `Project upgraded (${res.data?.deployed_count ?? 0} files written, ${res.data?.deleted_count ?? 0} obsolete removed). Rollback snapshot: ${res.data?.snapshot_id}${healthSuffix}`,
          });
        }
        await Promise.all([loadBackups(), loadReleases()]);
      }
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'ZIP release upgrade failed.',
      });
    } finally {
      setZipUploadProgress(null);
      setRunningZipUpgrade(false);
    }
  }

  async function handleRollback(snapshotId: string) {
    setStatusMessage(null);
    const res = await proxyCall('backups.rollback', { snapshot_id: snapshotId });
    if (!res.ok) {
      setStatusMessage({ type: 'error', text: res.error || 'Rollback failed.' });
      return;
    }
    const removedCount = Number(res.data?.removed_created_count ?? 0);
    setStatusMessage({
      type: 'ok',
      text: `Restored ${res.data?.restored_count ?? 0} file(s)${removedCount > 0 ? ` and removed ${removedCount} newly added file(s)` : ''} from ${snapshotId}.`,
    });
    await Promise.all([loadBackups(), loadReleases()]);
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
              setSubTab('zip-upgrade');
              void loadReleases();
            }}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
              subTab === 'zip-upgrade'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileArchive className="w-3.5 h-3.5" />
            <span>ZIP Upgrade</span>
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
                {searchQuery.trim() && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      void loadDirectory(currentDir);
                    }}
                    className="h-8 px-2 text-xs text-slate-600 hover:text-slate-900 rounded-md"
                  >
                    Clear
                  </button>
                )}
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
                        confirmDeletePath === entry.path ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void handleDeleteEntry(entry)}
                              className="h-6 px-2 bg-red-600 hover:bg-red-700 text-white text-[11px] font-medium rounded"
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeletePath(null)}
                              className="h-6 px-1.5 text-[11px] text-slate-500 hover:text-slate-900"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeletePath(entry.path)}
                            title="Delete"
                            className="p-1 text-slate-400 hover:text-red-700 rounded"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )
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

      {subTab === 'zip-upgrade' && (
        <div className="space-y-6">
          <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Full Project Upgrade from ZIP Release
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Upload a local release ZIP or pull directly from an allowlisted HTTPS URL into <span className="font-mono">site_root</span> with pre-upgrade snapshot, maintenance mode, and optional health check auto-rollback.
                </p>
              </div>
              <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg self-start shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setZipSource('upload');
                    setZipPreview(null);
                  }}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap ${
                    zipSource === 'upload'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Local ZIP</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setZipSource('url');
                    setZipPreview(null);
                  }}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap ${
                    zipSource === 'url'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Globe className="w-3.5 h-3.5" />
                  <span>Remote HTTPS URL</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {zipSource === 'upload' ? (
                <div className="md:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Release ZIP Archive (up to 50 MB · auto-chunked when &gt; 1.5 MB)
                  </label>
                  <div className="flex flex-wrap items-center gap-3">
                    <input
                      type="file"
                      accept=".zip,application/zip"
                      onChange={(e) => {
                        const selected = e.target.files?.[0] || null;
                        setZipFile(selected);
                        setZipStagedUploadId(null);
                        setZipPreview(null);
                      }}
                      className="block w-full max-w-md text-xs text-slate-700 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border file:border-slate-300 file:text-xs file:font-medium file:bg-slate-50 file:text-slate-800 hover:file:bg-slate-100"
                    />
                    {zipFile && (
                      <span className="text-xs font-mono text-slate-600 tabular-nums">
                        {zipFile.name} ({formatBytes(zipFile.size)})
                      </span>
                    )}
                  </div>
                </div>
              ) : (
                <div className="md:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Remote Release ZIP URL (allowlisted HTTPS host, e.g. GitHub Releases / GitLab)
                  </label>
                  <input
                    type="url"
                    value={zipRemoteUrl}
                    onChange={(e) => {
                      setZipRemoteUrl(e.target.value);
                      setZipPreview(null);
                    }}
                    placeholder="https://github.com/owner/repo/archive/refs/tags/v2.0.0.zip"
                    className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Version Tag
                </label>
                <input
                  type="text"
                  value={zipVersion}
                  onChange={(e) => setZipVersion(e.target.value)}
                  placeholder="v2.0.0"
                  className="w-full h-9 px-3 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Release Label (optional)
                </label>
                <input
                  type="text"
                  value={zipLabel}
                  onChange={(e) => setZipLabel(e.target.value)}
                  placeholder="Production upgrade to v2.0.0"
                  className="w-full h-9 px-3 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Upgrade Mode
                </label>
                <select
                  value={zipMode}
                  onChange={(e) => {
                    setZipMode(e.target.value === 'merge' ? 'merge' : 'replace');
                    setZipPreview(null);
                  }}
                  className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                >
                  <option value="replace">Full Replace (write release &amp; delete obsolete files)</option>
                  <option value="merge">Merge / Overlay (keep unrelated existing files)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Preserve Paths (comma-separated relative paths)
                </label>
                <input
                  type="text"
                  value={zipPreservePaths}
                  onChange={(e) => {
                    setZipPreservePaths(e.target.value);
                    setZipPreview(null);
                  }}
                  placeholder="uploads, media, .well-known"
                  className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Expected SHA-256 Checksum (optional)
                </label>
                <input
                  type="text"
                  value={zipExpectedSha256}
                  onChange={(e) => setZipExpectedSha256(e.target.value)}
                  placeholder="64-character hex digest for archive verification"
                  className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Post-Upgrade Health Check URL (optional HTTPS)
                </label>
                <input
                  type="url"
                  value={zipHealthCheckUrl}
                  onChange={(e) => setZipHealthCheckUrl(e.target.value)}
                  placeholder="https://your-site.example.com/"
                  className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:flex-wrap gap-3 sm:gap-6 text-xs text-slate-700">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={zipStripRoot}
                  onChange={(e) => {
                    setZipStripRoot(e.target.checked);
                    setZipPreview(null);
                  }}
                  className="rounded border-slate-300"
                />
                <span>Strip single top-level folder inside ZIP (e.g. my-app-v2.0/)</span>
              </label>

              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={zipMaintenanceMode}
                  onChange={(e) => setZipMaintenanceMode(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <span>Enable temporary <span className="font-mono">.maintenance</span> flag during upgrade</span>
              </label>

              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={zipAutoRollback}
                  onChange={(e) => setZipAutoRollback(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <span>Auto-rollback if health check fails</span>
              </label>
            </div>

            {zipUploadProgress && (
              <div className="text-xs font-mono text-blue-700 bg-blue-50 border border-blue-200 rounded-lg px-4 py-2.5">
                {zipUploadProgress}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-3 pt-2 border-t border-slate-200">
              <button
                type="button"
                disabled={
                  (zipSource === 'upload' ? !zipFile : !zipRemoteUrl.trim()) ||
                  runningZipUpgrade ||
                  activeHost.readOnly
                }
                onClick={() => void handleZipUpgrade(true)}
                className="h-10 px-4 bg-white hover:bg-slate-50 disabled:opacity-50 border border-slate-300 text-slate-800 text-xs font-medium rounded-lg inline-flex items-center gap-2 whitespace-nowrap"
              >
                <Search className="w-3.5 h-3.5" />
                <span>Preview Upgrade (Dry Run)</span>
              </button>
              <button
                type="button"
                disabled={
                  (zipSource === 'upload' ? !zipFile : !zipRemoteUrl.trim()) ||
                  runningZipUpgrade ||
                  activeHost.readOnly
                }
                onClick={() => void handleZipUpgrade(false)}
                className="h-10 px-5 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white text-xs font-medium rounded-lg inline-flex items-center gap-2 whitespace-nowrap"
              >
                {zipSource === 'url' ? (
                  <Globe className="w-3.5 h-3.5" />
                ) : (
                  <Upload className="w-3.5 h-3.5" />
                )}
                <span>
                  {runningZipUpgrade
                    ? 'Upgrading...'
                    : zipSource === 'url'
                      ? 'Upgrade Project from URL'
                      : 'Upgrade Project from ZIP'}
                </span>
              </button>
            </div>

            {zipPreview && (
              <div className="border border-slate-200 rounded-xl p-5 bg-slate-50/60 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-slate-900">
                    Dry-Run Upgrade Plan · {zipPreview.mode.toUpperCase()}
                    {zipPreview.stripped_root ? ` · Stripped root "${zipPreview.stripped_root}/"` : ''}
                  </div>
                  <div className="text-xs font-mono text-slate-500 tabular-nums">
                    {formatBytes(zipPreview.archive_bytes)} zip → {formatBytes(zipPreview.uncompressed_bytes)} extracted
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="bg-white border border-slate-200 rounded-lg p-3">
                    <div className="text-[11px] text-slate-500">To Create</div>
                    <div className="mt-1 font-mono text-lg font-semibold text-green-700 tabular-nums">
                      {zipPreview.to_create_count}
                    </div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-lg p-3">
                    <div className="text-[11px] text-slate-500">To Update</div>
                    <div className="mt-1 font-mono text-lg font-semibold text-blue-700 tabular-nums">
                      {zipPreview.to_update_count}
                    </div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-lg p-3">
                    <div className="text-[11px] text-slate-500">To Delete</div>
                    <div className="mt-1 font-mono text-lg font-semibold text-red-700 tabular-nums">
                      {zipPreview.to_delete_count}
                    </div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-lg p-3">
                    <div className="text-[11px] text-slate-500">Preserved / Protected</div>
                    <div className="mt-1 font-mono text-lg font-semibold text-slate-700 tabular-nums">
                      {zipPreview.preserved_count + zipPreview.skipped_protected_count}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                  <div className="bg-white border border-slate-200 rounded-lg p-3">
                    <div className="font-medium text-green-800 mb-1.5">New Files ({zipPreview.to_create_count})</div>
                    <div className="max-h-36 overflow-y-auto font-mono text-[11px] text-slate-600 space-y-0.5">
                      {zipPreview.to_create.length === 0 ? (
                        <span className="text-slate-400">None</span>
                      ) : (
                        zipPreview.to_create.map((f) => <div key={f} className="truncate">+ {f}</div>)
                      )}
                    </div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-lg p-3">
                    <div className="font-medium text-blue-800 mb-1.5">Updated Files ({zipPreview.to_update_count})</div>
                    <div className="max-h-36 overflow-y-auto font-mono text-[11px] text-slate-600 space-y-0.5">
                      {zipPreview.to_update.length === 0 ? (
                        <span className="text-slate-400">None</span>
                      ) : (
                        zipPreview.to_update.map((f) => <div key={f} className="truncate">~ {f}</div>)
                      )}
                    </div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-lg p-3">
                    <div className="font-medium text-red-800 mb-1.5">Obsolete Files to Remove ({zipPreview.to_delete_count})</div>
                    <div className="max-h-36 overflow-y-auto font-mono text-[11px] text-slate-600 space-y-0.5">
                      {zipPreview.to_delete.length === 0 ? (
                        <span className="text-slate-400">None</span>
                      ) : (
                        zipPreview.to_delete.map((f) => <div key={f} className="truncate">- {f}</div>)
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* Release History Timeline */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-blue-600" />
                <div>
                  <h2 className="font-display text-sm font-semibold text-slate-900">
                    Release History
                  </h2>
                  <p className="text-xs text-slate-500">
                    {activeRelease
                      ? `Active release: ${activeRelease.version || activeRelease.label || activeRelease.snapshot_id} (${formatShortTime(activeRelease.ts || undefined)})`
                      : 'Versioned ZIP releases, agent upgrades, and rollbacks recorded on target host.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void loadReleases()}
                className="text-xs font-medium text-slate-600 hover:text-slate-900 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingReleases ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>

            {releases.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                {loadingReleases
                  ? 'Loading release history...'
                  : 'No versioned releases recorded yet. Deploy a ZIP archive or remote release URL above to populate history.'}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs text-slate-500 bg-slate-50/70">
                      <th className="py-2.5 px-5 font-medium">Version &amp; Label</th>
                      <th className="py-2.5 px-4 font-medium">Type / Status</th>
                      <th className="py-2.5 px-4 font-medium">Changes &amp; Checksum</th>
                      <th className="py-2.5 px-4 font-medium">Timestamp</th>
                      <th className="py-2.5 px-5 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {releases.map((rel, index) => {
                      const canRollback =
                        Boolean(rel.snapshot_id) && rel.type !== 'rollback' && !activeHost.readOnly;
                      const statusLabel =
                        rel.status === 'auto_rolled_back'
                          ? 'Auto-rolled back'
                          : rel.type === 'rollback'
                            ? 'Rollback'
                            : rel.type === 'agent_upgrade'
                              ? 'Agent upgraded'
                              : 'Active';
                      const statusTone =
                        rel.status === 'auto_rolled_back'
                          ? 'text-red-700 font-medium'
                          : rel.type === 'rollback'
                            ? 'text-amber-700 font-medium'
                            : 'text-green-700 font-medium';
                      return (
                        <tr key={`${rel.snapshot_id || 'rel'}-${index}`} className="hover:bg-slate-50/70">
                          <td className="py-3 px-5">
                            <div className="font-mono font-medium text-slate-900">
                              {rel.version || rel.snapshot_id || 'Release'}
                            </div>
                            <div className="text-slate-600 truncate max-w-xs">{rel.label || '—'}</div>
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className={statusTone}>{statusLabel}</div>
                            <div className="text-slate-400 font-mono">
                              {rel.mode ? rel.mode : rel.type || 'release'}
                            </div>
                          </td>
                          <td className="py-3 px-4 font-mono tabular-nums text-slate-600">
                            <div>
                              {rel.deployed_count !== undefined
                                ? `${rel.deployed_count} written${rel.deleted_count ? `, ${rel.deleted_count} removed` : ''}`
                                : '—'}
                            </div>
                            {rel.archive_sha256 && (
                              <div className="text-[11px] text-slate-400">
                                sha256: {rel.archive_sha256.slice(0, 12)}…
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                            {formatShortTime(rel.ts || undefined)}
                          </td>
                          <td className="py-3 px-5 text-right whitespace-nowrap">
                            {rel.snapshot_id && rel.type !== 'rollback' ? (
                              <button
                                type="button"
                                disabled={!canRollback}
                                onClick={() => void handleRollback(rel.snapshot_id as string)}
                                className="h-8 px-3 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-800 font-medium rounded-md inline-flex items-center gap-1.5"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                                <span>Rollback</span>
                              </button>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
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
