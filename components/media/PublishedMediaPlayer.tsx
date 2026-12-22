'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import JSZip from 'jszip';
import {
  Download,
  File as FileIcon,
  FileCode2,
  FileText,
  Film,
  FolderArchive,
  FolderUp,
  Image as ImageIcon,
  Lock,
  Music,
  RefreshCw,
  Server,
  Trash2,
  Upload,
} from 'lucide-react';
import WorkspaceMediaPlayer, { type PlayableMediaItem } from './WorkspaceMediaPlayer';
import type { HostItem, MemberRecord, WorkspaceQuotaMetrics } from '@/components/papihost/types';
import { formatBytes } from '@/components/papihost/types';
import {
  arrayBufferToBase64,
  base64ToUint8Array,
  buildUploadVirtualPath,
  classifyWorkspaceFile,
  countWorkspaceMediaCategories,
  DEFAULT_MAX_WORKSPACE_FILE_BYTES,
  extractFileName,
  filterWorkspaceEntries,
  isPdfBytes,
  type MediaFilterCategory,
  validateUploadFile,
} from '@/lib/workspaceMedia';

interface VfsEntry {
  path: string;
  size: number;
  compressed_size?: number;
  mtime?: string | null;
}

interface LocalMediaRecord {
  id: string;
  path: string;
  size: number;
  mimeType: string;
  file?: File;
  blob: Blob;
  blobUrl: string;
  textPreview?: string;
  pdfValid?: boolean;
  source: 'local-file' | 'local-zip';
}

interface PublishedMediaPlayerProps {
  /** Optional authenticated console session props (when rendered inside /console) */
  consoleToken?: string | null;
  consoleHost?: HostItem | null;
  initialMemberId?: string;
  embedded?: boolean;
}

const CATEGORY_TABS: Array<{ id: MediaFilterCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'image', label: 'Images' },
  { id: 'video', label: 'Videos' },
  { id: 'audio', label: 'Audio' },
  { id: 'pdf', label: 'PDF' },
  { id: 'text', label: 'Text' },
];

const MAX_LOCAL_ZIP_ENTRIES = 500;
const MAX_LOCAL_ZIP_FILE_BYTES = 50 * 1024 * 1024;

let localMediaIdCounter = 0;

function nextLocalMediaId(prefix: string): string {
  localMediaIdCounter += 1;
  return `${prefix}_${localMediaIdCounter}`;
}

function renderFileIcon(path: string) {
  const { kind } = classifyWorkspaceFile(path);
  switch (kind) {
    case 'image':
      return <ImageIcon className="w-4 h-4 text-blue-600 shrink-0" aria-hidden="true" />;
    case 'video':
      return <Film className="w-4 h-4 text-blue-600 shrink-0" aria-hidden="true" />;
    case 'audio':
      return <Music className="w-4 h-4 text-blue-600 shrink-0" aria-hidden="true" />;
    case 'pdf':
      return <FileText className="w-4 h-4 text-blue-600 shrink-0" aria-hidden="true" />;
    case 'text':
      return <FileCode2 className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />;
    default:
      return <FileIcon className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />;
  }
}

export default function PublishedMediaPlayer({
  consoleToken = null,
  consoleHost = null,
  initialMemberId = '',
  embedded = false,
}: PublishedMediaPlayerProps) {
  const [sourceMode, setSourceMode] = useState<'workspace' | 'local'>(
    consoleToken && consoleHost ? 'workspace' : 'local'
  );

  // Local / ZIP archive browser-playback state
  const [localItems, setLocalItems] = useState<LocalMediaRecord[]>([]);
  const [selectedLocalId, setSelectedLocalId] = useState<string>('');
  const [localDragging, setLocalDragging] = useState(false);
  const [localBusy, setLocalBusy] = useState(false);
  const localItemsRef = useRef<LocalMediaRecord[]>([]);

  // Shared filter / search / status state
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<MediaFilterCategory>('all');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Remote Workspace auth + selection state
  const [standaloneToken, setStandaloneToken] = useState<string | null>(null);
  const [expiredConsoleToken, setExpiredConsoleToken] = useState<string | null>(null);
  const [passcode, setPasscode] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [standaloneHosts, setStandaloneHosts] = useState<HostItem[]>([]);
  const [standaloneHostId, setStandaloneHostId] = useState<string>('');
  const [members, setMembers] = useState<MemberRecord[]>([]);
  const [selectedMemberId, setSelectedMemberId] = useState<string>(initialMemberId);
  const [quota, setQuota] = useState<WorkspaceQuotaMetrics | null>(null);
  const [vfsEntries, setVfsEntries] = useState<VfsEntry[]>([]);
  const [selectedRemotePath, setSelectedRemotePath] = useState<string>('');
  const [remoteMediaItem, setRemoteMediaItem] = useState<PlayableMediaItem | null>(null);
  const [loadingRemoteItem, setLoadingRemoteItem] = useState(false);
  const [uploadingToWorkspace, setUploadingToWorkspace] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<string | null>(null);
  const [uploadFolder, setUploadFolder] = useState('media');
  const [workspaceDragging, setWorkspaceDragging] = useState(false);
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null);

  const remoteBlobUrlRef = useRef<string | null>(null);
  const localFileInputRef = useRef<HTMLInputElement | null>(null);
  const localZipInputRef = useRef<HTMLInputElement | null>(null);
  const workspaceUploadRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    localItemsRef.current = localItems;
  }, [localItems]);

  useEffect(() => {
    return () => {
      if (remoteBlobUrlRef.current) {
        URL.revokeObjectURL(remoteBlobUrlRef.current);
        remoteBlobUrlRef.current = null;
      }
      for (const item of localItemsRef.current) {
        URL.revokeObjectURL(item.blobUrl);
      }
    };
  }, []);

  const token =
    consoleToken && consoleToken !== expiredConsoleToken ? consoleToken : standaloneToken;

  const hosts = useMemo(
    () => (consoleHost ? [consoleHost] : standaloneHosts),
    [consoleHost, standaloneHosts]
  );

  const selectedHostId = consoleHost ? consoleHost.id : standaloneHostId;

  const activeHost = useMemo(
    () => hosts.find((h) => h.id === selectedHostId) || hosts[0] || null,
    [hosts, selectedHostId]
  );

  const proxyCall = useCallback(
    async (action: string, payload: Record<string, unknown> = {}) => {
      if (!token || !activeHost) {
        return { ok: false, error: 'Connect and select a PHP host first.' };
      }
      const res = await fetch(`/api/hosts/${encodeURIComponent(activeHost.id)}/proxy`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ action, payload }),
      });
      if (res.status === 401) {
        if (consoleToken) {
          setExpiredConsoleToken(consoleToken);
        }
        setStandaloneToken(null);
        return { ok: false, error: 'Session expired. Please sign in again.' };
      }
      return res.json();
    },
    [token, activeHost, consoleToken]
  );

  // Fetch hosts when standalone user signs in
  useEffect(() => {
    if (!token || consoleHost) return;
    let cancelled = false;
    fetch('/api/hosts', { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.status === 401 ? { unauthorized: true } : r.json()))
      .then((data) => {
        if (cancelled) return;
        if (data?.unauthorized) {
          setStandaloneToken(null);
          return;
        }
        if (data?.ok) {
          const list = (data.hosts as HostItem[]) || [];
          setStandaloneHosts(list);
          setStandaloneHostId((curr) =>
            curr && list.some((h) => h.id === curr) ? curr : list[0]?.id || ''
          );
        }
      })
      .catch(() => {
        if (!cancelled) setError('Could not load PHP hosts.');
      });
    return () => {
      cancelled = true;
    };
  }, [token, consoleHost]);

  // Fetch members when active host changes
  useEffect(() => {
    if (!token || !activeHost || sourceMode !== 'workspace') return;
    let cancelled = false;
    (async () => {
      const res = await proxyCall('members.list', {});
      if (cancelled) return;
      if (!res.ok) {
        setMembers([]);
        setError(res.error || 'Could not load workspace members.');
        return;
      }
      setError(null);
      const list = (res.data?.members as MemberRecord[]) || [];
      setMembers(list);
      setSelectedMemberId((curr) => {
        if (curr && list.some((m) => m.id === curr)) return curr;
        if (initialMemberId && list.some((m) => m.id === initialMemberId)) return initialMemberId;
        return list[0]?.id || '';
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [token, activeHost, sourceMode, initialMemberId, proxyCall]);

  const loadRemoteVfs = useCallback(
    async (memberId: string) => {
      if (!memberId) return;
      const res = await proxyCall('workspace.vfs.list', { member_id: memberId });
      if (!res.ok) {
        setVfsEntries([]);
        setError(res.error || 'Could not load workspace media files.');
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
    if (!token || !activeHost || !selectedMemberId || sourceMode !== 'workspace') return;
    let cancelled = false;
    (async () => {
      const res = await proxyCall('workspace.vfs.list', { member_id: selectedMemberId });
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
    })();
    return () => {
      cancelled = true;
    };
  }, [token, activeHost, selectedMemberId, sourceMode, proxyCall]);

  async function handleUnlockWorkspace(e: React.FormEvent) {
    e.preventDefault();
    if (!passcode.trim()) return;
    setError(null);
    setUnlocking(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok || !data.token) {
        setError(data.error || 'Invalid admin passcode.');
        return;
      }
      setStandaloneToken(data.token);
      setPasscode('');
      setNotice('Connected to PapiHost workspace control plane.');
    } catch {
      setError('Could not reach authentication service.');
    } finally {
      setUnlocking(false);
    }
  }

  const handleOpenRemoteFile = useCallback(
    async (filePath: string) => {
      if (!selectedMemberId) return;
      setError(null);
      setLoadingRemoteItem(true);
      setSelectedRemotePath(filePath);
      try {
        const res = await proxyCall('workspace.vfs.read', {
          member_id: selectedMemberId,
          path: filePath,
        });
        if (!res.ok || !res.data) {
          setError(res.error || 'Could not load media file from workspace.');
          setRemoteMediaItem(null);
          return;
        }

        const resolvedPath = String(res.data.path || filePath);
        const meta = classifyWorkspaceFile(resolvedPath);
        const encoding = res.data.encoding === 'base64' ? 'base64' : 'utf-8';
        const rawContent = String(res.data.content ?? '');

        if (remoteBlobUrlRef.current) {
          URL.revokeObjectURL(remoteBlobUrlRef.current);
          remoteBlobUrlRef.current = null;
        }

        let blob: Blob;
        let pdfValid: boolean | undefined;
        let textPreview: string | undefined;

        if (encoding === 'base64') {
          const bytes = base64ToUint8Array(rawContent);
          if (meta.kind === 'pdf') {
            pdfValid = isPdfBytes(bytes);
          }
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          blob = new Blob([copy.buffer], { type: meta.mimeType });
          if (meta.kind === 'text') {
            textPreview = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
          }
        } else {
          const encoded = new TextEncoder().encode(rawContent);
          if (meta.kind === 'pdf') {
            pdfValid = isPdfBytes(encoded);
          }
          blob = new Blob([encoded], { type: meta.mimeType });
          if (meta.kind === 'text') {
            textPreview = rawContent;
          }
        }

        const blobUrl = URL.createObjectURL(blob);
        remoteBlobUrlRef.current = blobUrl;

        setRemoteMediaItem({
          path: resolvedPath,
          size: Number(res.data.size ?? blob.size),
          mtime: typeof res.data.mtime === 'string' ? res.data.mtime : null,
          sha256: typeof res.data.sha256 === 'string' ? res.data.sha256 : undefined,
          mimeType: meta.mimeType,
          kind: meta.kind,
          label: meta.label,
          blobUrl,
          textPreview,
          pdfValid,
        });
      } catch {
        setError('Network error while reading workspace file.');
      } finally {
        setLoadingRemoteItem(false);
      }
    },
    [selectedMemberId, proxyCall]
  );

  async function handleUploadToWorkspace(files: FileList | File[]) {
    const fileArray = Array.from(files);
    if (!fileArray.length || !selectedMemberId) return;

    const maxFileBytes = quota?.max_single_file_bytes ?? DEFAULT_MAX_WORKSPACE_FILE_BYTES;
    const remainingQuota =
      quota && quota.quota_bytes > 0 ? Math.max(0, quota.quota_bytes - quota.total_bytes) : undefined;

    setError(null);
    setNotice(null);
    setUploadingToWorkspace(true);

    let uploadedCount = 0;
    let lastUploadedPath = '';
    const errors: string[] = [];

    try {
      for (let i = 0; i < fileArray.length; i++) {
        const file = fileArray[i];
        setUploadProgress(`Uploading ${i + 1} of ${fileArray.length}: ${file.name}`);

        const check = validateUploadFile(file, maxFileBytes, remainingQuota);
        if (!check.ok) {
          errors.push(check.error);
          continue;
        }

        const targetPath = buildUploadVirtualPath(uploadFolder, file.name);
        const buf = await file.arrayBuffer();
        const b64 = arrayBufferToBase64(buf);

        const res = await proxyCall('workspace.vfs.write', {
          member_id: selectedMemberId,
          path: targetPath,
          content: b64,
          encoding: 'base64',
        });

        if (!res.ok) {
          errors.push(`${file.name}: ${res.error || 'Upload failed'}`);
          continue;
        }

        uploadedCount++;
        lastUploadedPath = String(res.data?.path || targetPath);
        if (res.data?.quota) {
          setQuota(res.data.quota as WorkspaceQuotaMetrics);
        }
      }

      if (uploadedCount > 0) {
        setNotice(
          `Uploaded ${uploadedCount} file${uploadedCount === 1 ? '' : 's'} into workspace.zip.`
        );
        await loadRemoteVfs(selectedMemberId);
        if (lastUploadedPath) {
          await handleOpenRemoteFile(lastUploadedPath);
        }
      }
      if (errors.length > 0) {
        setError(errors.join(' · '));
      }
    } catch {
      setError('Failed to upload files to workspace.');
    } finally {
      setUploadingToWorkspace(false);
      setUploadProgress(null);
    }
  }

  async function handleDeleteRemoteFile(filePath: string) {
    if (!selectedMemberId) return;
    setError(null);
    setNotice(null);
    const res = await proxyCall('workspace.vfs.delete', {
      member_id: selectedMemberId,
      path: filePath,
      recursive: false,
    });
    if (!res.ok) {
      setError(res.error || 'Could not delete workspace file.');
      return;
    }
    setConfirmDeletePath(null);
    if (selectedRemotePath === filePath) {
      setSelectedRemotePath('');
      if (remoteBlobUrlRef.current) {
        URL.revokeObjectURL(remoteBlobUrlRef.current);
        remoteBlobUrlRef.current = null;
      }
      setRemoteMediaItem(null);
    }
    if (res.data?.quota) {
      setQuota(res.data.quota as WorkspaceQuotaMetrics);
    }
    setNotice(`Removed "${filePath}" from workspace.zip.`);
    await loadRemoteVfs(selectedMemberId);
  }

  // --- Local & ZIP archive loading ---

  async function addLocalFiles(files: FileList | File[]) {
    const fileArray = Array.from(files);
    if (!fileArray.length) return;
    setError(null);
    setNotice(null);
    setLocalBusy(true);

    const added: LocalMediaRecord[] = [];
    const warnings: string[] = [];

    try {
      for (const file of fileArray) {
        if (file.name.toLowerCase().endsWith('.zip')) {
          const zipRecords = await extractZipToLocalRecords(file);
          added.push(...zipRecords.items);
          warnings.push(...zipRecords.warnings);
          continue;
        }

        const meta = classifyWorkspaceFile(file.name);
        let pdfValid: boolean | undefined;
        let textPreview: string | undefined;

        if (meta.kind === 'pdf') {
          const head = new Uint8Array(await file.slice(0, 32).arrayBuffer());
          pdfValid = isPdfBytes(head);
        } else if (meta.kind === 'text' && file.size <= 2 * 1024 * 1024) {
          textPreview = await file.text();
        }

        const blob = new Blob([file], { type: meta.mimeType });
        const blobUrl = URL.createObjectURL(blob);
        added.push({
          id: nextLocalMediaId('local'),
          path: file.name,
          size: file.size,
          mimeType: meta.mimeType,
          file,
          blob,
          blobUrl,
          textPreview,
          pdfValid,
          source: 'local-file',
        });
      }

      if (added.length > 0) {
        setLocalItems((prev) => [...added, ...prev]);
        setSelectedLocalId(added[0].id);
        setNotice(`Loaded ${added.length} file${added.length === 1 ? '' : 's'} into the player.`);
      }
      if (warnings.length > 0) {
        setError(warnings.join(' · '));
      }
    } catch {
      setError('Could not read the selected file or ZIP archive.');
    } finally {
      setLocalBusy(false);
    }
  }

  async function extractZipToLocalRecords(
    zipFile: File
  ): Promise<{ items: LocalMediaRecord[]; warnings: string[] }> {
    const items: LocalMediaRecord[] = [];
    const warnings: string[] = [];
    const zip = await JSZip.loadAsync(await zipFile.arrayBuffer());
    const entries = Object.values(zip.files).filter((entry) => !entry.dir);

    if (entries.length > MAX_LOCAL_ZIP_ENTRIES) {
      warnings.push(`Showing first ${MAX_LOCAL_ZIP_ENTRIES} files from ${zipFile.name}.`);
    }

    for (const entry of entries.slice(0, MAX_LOCAL_ZIP_ENTRIES)) {
      const normalized = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
      if (!normalized || normalized.includes('..') || /[\x00-\x1f\x7f]/.test(normalized)) {
        continue;
      }

      const bytes = await entry.async('uint8array');
      if (bytes.byteLength > MAX_LOCAL_ZIP_FILE_BYTES) {
        warnings.push(`Skipped "${normalized}" (exceeds 50 MB).`);
        continue;
      }

      const meta = classifyWorkspaceFile(normalized);
      let pdfValid: boolean | undefined;
      let textPreview: string | undefined;

      if (meta.kind === 'pdf') {
        pdfValid = isPdfBytes(bytes);
      } else if (meta.kind === 'text' && bytes.byteLength <= 2 * 1024 * 1024) {
        textPreview = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
      }

      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy.buffer], { type: meta.mimeType });
      const blobUrl = URL.createObjectURL(blob);

      items.push({
        id: nextLocalMediaId('zip'),
        path: normalized,
        size: bytes.byteLength,
        mimeType: meta.mimeType,
        blob,
        blobUrl,
        textPreview,
        pdfValid,
        source: 'local-zip',
      });
    }

    return { items, warnings };
  }

  function handleRemoveLocalItem(id: string) {
    setLocalItems((prev) => {
      const target = prev.find((x) => x.id === id);
      if (target) URL.revokeObjectURL(target.blobUrl);
      const next = prev.filter((x) => x.id !== id);
      if (selectedLocalId === id) {
        setSelectedLocalId(next[0]?.id || '');
      }
      return next;
    });
  }

  async function handleSaveLocalItemToWorkspace(record: LocalMediaRecord) {
    if (!token || !activeHost || !selectedMemberId) return;
    setError(null);
    setNotice(null);
    setUploadingToWorkspace(true);
    setUploadProgress(`Saving ${record.path} to workspace...`);
    try {
      const targetPath = buildUploadVirtualPath(uploadFolder, extractFileName(record.path));
      const buf = await record.blob.arrayBuffer();
      const b64 = arrayBufferToBase64(buf);
      const res = await proxyCall('workspace.vfs.write', {
        member_id: selectedMemberId,
        path: targetPath,
        content: b64,
        encoding: 'base64',
      });
      if (!res.ok) {
        setError(res.error || 'Could not save file into workspace.zip.');
        return;
      }
      if (res.data?.quota) {
        setQuota(res.data.quota as WorkspaceQuotaMetrics);
      }
      setNotice(`Saved "${String(res.data?.path || targetPath)}" to ${selectedMemberId}/workspace.zip.`);
      await loadRemoteVfs(selectedMemberId);
    } catch {
      setError('Failed to save file to workspace.');
    } finally {
      setUploadingToWorkspace(false);
      setUploadProgress(null);
    }
  }

  function triggerDownload(blobUrl: string | null, filePath: string) {
    if (!blobUrl) return;
    const anchor = document.createElement('a');
    anchor.href = blobUrl;
    anchor.download = extractFileName(filePath);
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  }

  // --- Computed Playlist & Active Item ---

  const activeEntries = useMemo(() => {
    if (sourceMode === 'workspace') {
      return vfsEntries;
    }
    return localItems.map((i) => ({ path: i.path, size: i.size }));
  }, [sourceMode, vfsEntries, localItems]);

  const categoryCounts = useMemo(
    () => countWorkspaceMediaCategories(activeEntries),
    [activeEntries]
  );

  const filteredRemoteEntries = useMemo(
    () => filterWorkspaceEntries(vfsEntries, { search, category }),
    [vfsEntries, search, category]
  );

  const filteredLocalItems = useMemo(
    () => filterWorkspaceEntries(localItems, { search, category }),
    [localItems, search, category]
  );

  const activeLocalRecord = useMemo(
    () => localItems.find((i) => i.id === selectedLocalId) || null,
    [localItems, selectedLocalId]
  );

  const activePlayableItem: PlayableMediaItem | null = useMemo(() => {
    if (sourceMode === 'workspace') return remoteMediaItem;
    if (!activeLocalRecord) return null;
    const meta = classifyWorkspaceFile(activeLocalRecord.path);
    return {
      path: activeLocalRecord.path,
      size: activeLocalRecord.size,
      mimeType: activeLocalRecord.mimeType,
      kind: meta.kind,
      label: meta.label,
      blobUrl: activeLocalRecord.blobUrl,
      textPreview: activeLocalRecord.textPreview,
      pdfValid: activeLocalRecord.pdfValid,
    };
  }, [sourceMode, remoteMediaItem, activeLocalRecord]);

  const currentPlaylistIndex = useMemo(() => {
    if (sourceMode === 'workspace') {
      return filteredRemoteEntries.findIndex((e) => e.path === selectedRemotePath);
    }
    return filteredLocalItems.findIndex((e) => e.id === selectedLocalId);
  }, [sourceMode, filteredRemoteEntries, selectedRemotePath, filteredLocalItems, selectedLocalId]);

  const playlistTotal =
    sourceMode === 'workspace' ? filteredRemoteEntries.length : filteredLocalItems.length;

  const hasPrev = currentPlaylistIndex > 0;
  const hasNext = currentPlaylistIndex >= 0 && currentPlaylistIndex < playlistTotal - 1;

  function handleStepPlaylist(direction: -1 | 1) {
    if (currentPlaylistIndex < 0) return;
    const nextIdx = currentPlaylistIndex + direction;
    if (sourceMode === 'workspace') {
      const nextEntry = filteredRemoteEntries[nextIdx];
      if (nextEntry) void handleOpenRemoteFile(nextEntry.path);
    } else {
      const nextItem = filteredLocalItems[nextIdx];
      if (nextItem) setSelectedLocalId(nextItem.id);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header + Source Switcher */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
            Workspace Multimedia Player
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Upload, organize, and play images, videos, audio tracks, and PDF documents from a member
            workspace or local archive.
          </p>
        </div>

        <div className="inline-flex items-center p-1 bg-slate-200/70 rounded-lg self-start lg:self-auto">
          <button
            type="button"
            onClick={() => {
              setSourceMode('local');
              setError(null);
            }}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
              sourceMode === 'local'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FolderArchive className="w-3.5 h-3.5" />
            <span>Local Files &amp; ZIP</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setSourceMode('workspace');
              setError(null);
            }}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
              sourceMode === 'workspace'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Server className="w-3.5 h-3.5" />
            <span>Connected Workspace</span>
          </button>
        </div>
      </div>

      {/* Workspace Connection Bar (when in Workspace mode) */}
      {sourceMode === 'workspace' && !token && !embedded && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 max-w-xl">
          <div className="flex items-center gap-2 mb-2">
            <Lock className="w-4 h-4 text-blue-600" aria-hidden="true" />
            <h2 className="font-display text-base font-semibold text-slate-900">
              Sign in to access PHP Workspaces
            </h2>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed mb-4">
            Enter your PapiHost admin passcode to browse, upload, and stream images, videos, audio,
            and PDFs directly from your connected PHP host workspaces.
          </p>
          <form onSubmit={handleUnlockWorkspace} className="flex flex-col sm:flex-row gap-2.5">
            <input
              type="password"
              required
              aria-label="Admin passcode"
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
              placeholder="Admin passcode"
              className="flex-1 h-9 px-3 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
            />
            <button
              type="submit"
              disabled={unlocking}
              className="h-9 px-4 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-medium rounded-lg whitespace-nowrap"
            >
              {unlocking ? 'Signing in...' : 'Connect Workspaces'}
            </button>
          </form>
        </section>
      )}

      {sourceMode === 'workspace' && token && (
        <section className="bg-white border border-slate-200 rounded-xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            {hosts.length > 0 ? (
              <select
                aria-label="Select PHP host"
                value={selectedHostId}
                onChange={(e) => {
                  setStandaloneHostId(e.target.value);
                  setSelectedRemotePath('');
                  setRemoteMediaItem(null);
                }}
                className="h-9 px-3 text-xs bg-slate-50 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
              >
                {hosts.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name}
                  </option>
                ))}
              </select>
            ) : (
              <span className="text-xs text-slate-600">
                No PHP hosts registered yet. Add one in the Host Console.
              </span>
            )}

            {members.length > 0 && (
              <select
                aria-label="Select member workspace"
                value={selectedMemberId}
                onChange={(e) => {
                  setSelectedMemberId(e.target.value);
                  setSelectedRemotePath('');
                  setRemoteMediaItem(null);
                }}
                className="h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
              >
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.id})
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="flex items-center gap-4 text-xs font-mono tabular-nums text-slate-600">
            {quota && (
              <span>
                {formatBytes(quota.total_bytes)} / {formatBytes(quota.quota_bytes)} ({quota.usage_percent}%)
              </span>
            )}
            {selectedMemberId && (
              <button
                type="button"
                onClick={() => void loadRemoteVfs(selectedMemberId)}
                className="h-8 px-2.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-sans font-medium rounded-md inline-flex items-center gap-1 whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Refresh</span>
              </button>
            )}
          </div>
        </section>
      )}

      {error && (
        <div
          role="alert"
          className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3"
        >
          {error}
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="text-xs text-green-800 bg-green-50 border border-green-200 rounded-lg px-4 py-3"
        >
          {notice}
        </div>
      )}

      {/* Main Split Workspace: Playlist Sidebar + Stage */}
      {(sourceMode === 'local' || (token && activeHost && selectedMemberId)) && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left: Upload Zone + Filter + Playlist */}
          <section className="lg:col-span-4 bg-white border border-slate-200 rounded-xl overflow-hidden">
            {/* Upload / Dropzone */}
            {sourceMode === 'local' ? (
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setLocalDragging(true);
                }}
                onDragLeave={() => setLocalDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setLocalDragging(false);
                  if (e.dataTransfer.files?.length) {
                    void addLocalFiles(e.dataTransfer.files);
                  }
                }}
                className={`p-4 border-b border-slate-200 transition-colors ${
                  localDragging ? 'bg-blue-50' : 'bg-slate-50/70'
                }`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={localBusy}
                    onClick={() => localFileInputRef.current?.click()}
                    className="h-9 px-3.5 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>{localBusy ? 'Loading...' : 'Add Media Files'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={localBusy}
                    onClick={() => localZipInputRef.current?.click()}
                    className="h-9 px-3 bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <FolderArchive className="w-3.5 h-3.5" />
                    <span>Open workspace.zip</span>
                  </button>
                </div>
                <p className="mt-2 text-[11px] text-slate-500">
                  Drop images, videos, audio, PDFs, or a <span className="font-mono">workspace.zip</span> here for instant playback.
                </p>
                <input
                  ref={localFileInputRef}
                  type="file"
                  multiple
                  aria-label="Select local media files"
                  accept="image/*,video/*,audio/*,application/pdf,.zip,.md,.txt,.json,.csv"
                  onChange={(e) => {
                    const files = e.target.files;
                    if (files?.length) void addLocalFiles(files);
                    e.target.value = '';
                  }}
                  className="hidden"
                />
                <input
                  ref={localZipInputRef}
                  type="file"
                  aria-label="Open workspace ZIP archive"
                  accept=".zip,application/zip"
                  onChange={(e) => {
                    const files = e.target.files;
                    if (files?.length) void addLocalFiles(files);
                    e.target.value = '';
                  }}
                  className="hidden"
                />
              </div>
            ) : (
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setWorkspaceDragging(true);
                }}
                onDragLeave={() => setWorkspaceDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setWorkspaceDragging(false);
                  if (e.dataTransfer.files?.length) {
                    void handleUploadToWorkspace(e.dataTransfer.files);
                  }
                }}
                className={`p-4 border-b border-slate-200 space-y-2.5 transition-colors ${
                  workspaceDragging ? 'bg-blue-50' : 'bg-slate-50/70'
                }`}
              >
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    aria-label="Target folder inside workspace.zip"
                    value={uploadFolder}
                    onChange={(e) => setUploadFolder(e.target.value)}
                    placeholder="Folder (e.g. media)"
                    className="flex-1 h-8 px-2.5 font-mono text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
                  />
                  <button
                    type="button"
                    disabled={uploadingToWorkspace}
                    onClick={() => workspaceUploadRef.current?.click()}
                    className="h-8 px-3 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <FolderUp className="w-3.5 h-3.5" />
                    <span>{uploadingToWorkspace ? 'Uploading...' : 'Upload Files'}</span>
                  </button>
                </div>
                <p className="text-[11px] text-slate-500">
                  {uploadProgress ||
                    `Drop images, videos, audio, or PDFs here (up to ${formatBytes(
                      quota?.max_single_file_bytes ?? DEFAULT_MAX_WORKSPACE_FILE_BYTES
                    )} per file).`}
                </p>
                <input
                  ref={workspaceUploadRef}
                  type="file"
                  multiple
                  aria-label="Upload files to workspace"
                  accept="image/*,video/*,audio/*,application/pdf,.txt,.md,.json,.csv"
                  onChange={(e) => {
                    const files = e.target.files;
                    if (files?.length) void handleUploadToWorkspace(files);
                    e.target.value = '';
                  }}
                  className="hidden"
                />
              </div>
            )}

            {/* Search + Category Filter Tabs */}
            <div className="p-3 border-b border-slate-200 space-y-2.5">
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search playlist by path or filename..."
                aria-label="Search playlist"
                className="w-full h-8 px-2.5 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-blue-600"
              />
              <div className="flex items-center gap-0.5 p-1 bg-slate-100 rounded-lg overflow-x-auto">
                {CATEGORY_TABS.map((tab) => {
                  const count = categoryCounts[tab.id];
                  const active = category === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setCategory(tab.id)}
                      className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1 ${
                        active
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <span>{tab.label}</span>
                      <span className="font-mono tabular-nums text-[10px] text-slate-400">
                        {count}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Playlist Items */}
            <div className="divide-y divide-slate-100 max-h-[480px] overflow-y-auto">
              {sourceMode === 'local' ? (
                filteredLocalItems.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    {localItems.length === 0
                      ? 'No media loaded yet. Click "Add Media Files" or drop files above.'
                      : 'No files match the current filter.'}
                  </div>
                ) : (
                  filteredLocalItems.map((item) => {
                    const active = item.id === selectedLocalId;
                    const meta = classifyWorkspaceFile(item.path);
                    return (
                      <div
                        key={item.id}
                        className={`px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs ${
                          active ? 'bg-blue-50 text-blue-950' : 'hover:bg-slate-50 text-slate-800'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedLocalId(item.id)}
                          className="flex-1 text-left min-w-0 flex items-center gap-2.5"
                        >
                          {renderFileIcon(item.path)}
                          <div className="min-w-0">
                            <div className="font-mono truncate">{item.path}</div>
                            <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                              {meta.label} · {formatBytes(item.size)}
                            </div>
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveLocalItem(item.id)}
                          aria-label={`Remove ${item.path} from playlist`}
                          className="p-1 text-slate-400 hover:text-red-700 rounded shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })
                )
              ) : filteredRemoteEntries.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  {vfsEntries.length === 0
                    ? 'No files inside workspace.zip yet. Upload images, videos, or PDFs above.'
                    : 'No workspace files match the current filter.'}
                </div>
              ) : (
                filteredRemoteEntries.map((entry) => {
                  const active = entry.path === selectedRemotePath;
                  const meta = classifyWorkspaceFile(entry.path);
                  return (
                    <div
                      key={entry.path}
                      className={`px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs ${
                        active ? 'bg-blue-50 text-blue-950' : 'hover:bg-slate-50 text-slate-800'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => void handleOpenRemoteFile(entry.path)}
                        className="flex-1 text-left min-w-0 flex items-center gap-2.5"
                      >
                        {renderFileIcon(entry.path)}
                        <div className="min-w-0">
                          <div className="font-mono truncate">{entry.path}</div>
                          <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                            {meta.label} · {formatBytes(entry.size)}
                          </div>
                        </div>
                      </button>

                      {confirmDeletePath === entry.path ? (
                        <div className="inline-flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleDeleteRemoteFile(entry.path)}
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
                          aria-label={`Delete ${entry.path}`}
                          className="p-1 text-slate-400 hover:text-red-700 rounded shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </section>

          {/* Right: Multimedia Player Stage */}
          <section className="lg:col-span-8 space-y-4">
            <WorkspaceMediaPlayer
              item={activePlayableItem}
              loading={sourceMode === 'workspace' && loadingRemoteItem}
              hasPrev={hasPrev}
              hasNext={hasNext}
              playlistPosition={
                currentPlaylistIndex >= 0
                  ? { current: currentPlaylistIndex + 1, total: playlistTotal }
                  : null
              }
              onPrev={() => handleStepPlaylist(-1)}
              onNext={() => handleStepPlaylist(1)}
              onDownload={
                activePlayableItem?.blobUrl
                  ? () => triggerDownload(activePlayableItem.blobUrl, activePlayableItem.path)
                  : undefined
              }
              emptyTitle={
                sourceMode === 'local'
                  ? 'Drop images, videos, audio, PDFs, or workspace.zip to play'
                  : 'Select a file from workspace.zip to preview or play'
              }
              emptyDescription={
                sourceMode === 'local'
                  ? 'Media plays locally in your browser with zoom, speed control, theater mode, and inline PDF viewing.'
                  : 'Upload multimedia directly into the member workspace on the left, then click any item to play or inspect.'
              }
            />

            {/* Optional 1-click Save Local Previewed Media to Connected Workspace */}
            {sourceMode === 'local' && activeLocalRecord && token && activeHost && selectedMemberId && (
              <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="text-slate-600">
                  Save <span className="font-mono text-slate-900">{activeLocalRecord.path}</span> to{' '}
                  <span className="font-mono text-slate-900">{selectedMemberId}/workspace.zip</span>
                </div>
                <button
                  type="button"
                  disabled={uploadingToWorkspace}
                  onClick={() => void handleSaveLocalItemToWorkspace(activeLocalRecord)}
                  className="h-8 px-3.5 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>{uploadingToWorkspace ? 'Saving...' : 'Save to Workspace'}</span>
                </button>
              </div>
            )}

            {/* Quick Download Helper for empty workspace */}
            {sourceMode === 'workspace' && activePlayableItem && activePlayableItem.blobUrl && (
              <div className="flex items-center justify-between text-xs text-slate-500 px-1">
                <span>
                  Stored inside <span className="font-mono">{selectedMemberId}/vfs/workspace.zip</span>
                </span>
                <button
                  type="button"
                  onClick={() =>
                    triggerDownload(activePlayableItem.blobUrl, activePlayableItem.path)
                  }
                  className="text-blue-700 hover:text-blue-900 font-medium inline-flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download original file</span>
                </button>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
