'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Check,
  Clock,
  Copy,
  Database,
  Download,
  File as FileIcon,
  FileCode2,
  FileText,
  Film,
  FolderArchive,
  History,
  Image as ImageIcon,
  Info,
  KeyRound,
  Link2,
  MoveRight,
  Music,
  Play,
  Plus,
  RefreshCw,
  Save,
  Server,
  Share2,
  Trash2,
  Upload,
} from 'lucide-react';
import { useHostProxy } from '@/hooks/use-host-proxy';
import type { MariaDbAccessGrant } from '@/lib/mariadbCatalog';
import WorkspaceMediaPlayer, { type PlayableMediaItem } from '@/components/media/WorkspaceMediaPlayer';
import WorkspaceMariaDbTab, { type WorkspaceMariaDbGrant } from './WorkspaceMariaDbTab';
import WorkspaceKvTab from './WorkspaceKvTab';
import WorkspaceSchedulesTab from './WorkspaceSchedulesTab';
import WorkspaceSharesTab from './WorkspaceSharesTab';
import {
  arrayBufferToBase64,
  base64ToBlob,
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
import type {
  HostItem,
  MemberRecord,
  NavSection,
  SqliteDbInfoResult,
  WorkspaceQuotaMetrics,
} from './types';
import { formatBytes, formatShortTime } from './types';

type WorkspaceSubTab = 'sqlite' | 'mariadb' | 'vfs' | 'shares' | 'kv' | 'schedules';

const WORKSPACE_SUB_TABS: readonly WorkspaceSubTab[] = [
  'sqlite',
  'mariadb',
  'vfs',
  'shares',
  'kv',
  'schedules',
];

function normalizeWorkspaceSubTab(tab?: string): WorkspaceSubTab {
  return tab && WORKSPACE_SUB_TABS.includes(tab as WorkspaceSubTab)
    ? (tab as WorkspaceSubTab)
    : 'sqlite';
}

interface WorkspacesPanelProps {
  token: string;
  activeHost: HostItem | null;
  initialMemberId?: string;
  initialTab?: string;
  onTabChange?: (tab: WorkspaceSubTab) => void;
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
  sha256?: string | null;
  etag?: string | null;
  mime?: string | null;
  expires_at?: string | null;
}

interface VfsChangeItem {
  path: string;
  cursor: string;
  change_seq: number;
  deleted: boolean;
  size?: number;
  sha256?: string | null;
  etag?: string | null;
  mime_type?: string | null;
  mtime?: string | null;
  expires_at?: string | null;
  deleted_at?: string | null;
  updated_at?: string | null;
}

const SAFE_INLINE_PREVIEW_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'pdf']);

function supportsSafeInlinePreview(filePath: string): boolean {
  const ext = filePath.split('.').pop()?.toLowerCase() || '';
  return SAFE_INLINE_PREVIEW_EXTENSIONS.has(ext);
}

const VFS_CATEGORY_TABS: Array<{ id: MediaFilterCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'image', label: 'Images' },
  { id: 'video', label: 'Videos' },
  { id: 'audio', label: 'Audio' },
  { id: 'pdf', label: 'PDF' },
  { id: 'text', label: 'Text' },
];

export default function WorkspacesPanel({
  token,
  activeHost,
  initialMemberId,
  initialTab,
  onTabChange,
  onNavigate,
}: WorkspacesPanelProps) {
  const [members, setMembers] = useState<MemberRecord[]>([]);
  const [selectedMemberId, setSelectedMemberId] = useState<string>(initialMemberId || '');
  const [uncontrolledTab, setUncontrolledTab] = useState<WorkspaceSubTab>(() =>
    normalizeWorkspaceSubTab(initialTab)
  );
  const subTab: WorkspaceSubTab = onTabChange
    ? normalizeWorkspaceSubTab(initialTab)
    : uncontrolledTab;

  const setSubTab = useCallback(
    (next: WorkspaceSubTab) => {
      if (onTabChange) {
        onTabChange(next);
      } else {
        setUncontrolledTab(next);
      }
    },
    [onTabChange]
  );
  const [quota, setQuota] = useState<WorkspaceQuotaMetrics | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Granted MariaDB state
  const [mariaDbGrants, setMariaDbGrants] = useState<WorkspaceMariaDbGrant[]>([]);
  const [localMariaDbGrants, setLocalMariaDbGrants] = useState<MariaDbAccessGrant[]>([]);
  const [loadingMariaDb, setLoadingMariaDb] = useState(false);
  const [mariaDbLoadError, setMariaDbLoadError] = useState<string | null>(null);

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
  const [dbInfo, setDbInfo] = useState<SqliteDbInfoResult | null>(null);
  const [loadingDbInfo, setLoadingDbInfo] = useState(false);
  const [backingUpDb, setBackingUpDb] = useState(false);

  // ZIP VFS state
  const [vfsEntries, setVfsEntries] = useState<VfsEntry[]>([]);
  const [vfsSearch, setVfsSearch] = useState('');
  const [debouncedVfsSearch, setDebouncedVfsSearch] = useState('');
  const [vfsCategory, setVfsCategory] = useState<MediaFilterCategory>('all');
  const [selectedVfsPath, setSelectedVfsPath] = useState<string>('');
  const [vfsContent, setVfsContent] = useState<string>('');
  const [vfsEncoding, setVfsEncoding] = useState<'utf-8' | 'base64'>('utf-8');
  const [newVfsPath, setNewVfsPath] = useState('');
  const [savingVfs, setSavingVfs] = useState(false);
  const [confirmDeleteVfsPath, setConfirmDeleteVfsPath] = useState<string | null>(null);
  const [importMode, setImportMode] = useState<'replace' | 'merge'>('merge');
  const [exportingZip, setExportingZip] = useState(false);
  const [uploadFolder, setUploadFolder] = useState('media');
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [uploadProgressLabel, setUploadProgressLabel] = useState<string | null>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [loadingVfsFile, setLoadingVfsFile] = useState(false);
  const [inspectorMode, setInspectorMode] = useState<'preview' | 'editor'>('editor');
  const [activeMediaItem, setActiveMediaItem] = useState<PlayableMediaItem | null>(null);
  const [presignedUrl, setPresignedUrl] = useState<string | null>(null);
  const [presignInline, setPresignInline] = useState(false);
  const [presigningVfs, setPresigningVfs] = useState(false);
  const [copiedPresignUrl, setCopiedPresignUrl] = useState(false);
  const [moveTargetPath, setMoveTargetPath] = useState('');
  const [movingVfs, setMovingVfs] = useState(false);
  const [copyTargetPath, setCopyTargetPath] = useState('');
  const [copyTtlSeconds, setCopyTtlSeconds] = useState('');
  const [copyingVfs, setCopyingVfs] = useState(false);
  const [shareInitialPath, setShareInitialPath] = useState('');
  // VFS Sync Feed state (v1.7.0)
  const [vfsLeftView, setVfsLeftView] = useState<'files' | 'sync'>('files');
  const [syncCursor, setSyncCursor] = useState('seq:0');
  const [syncPrefix, setSyncPrefix] = useState('');
  const [syncIncludeDeleted, setSyncIncludeDeleted] = useState(true);
  const [syncChanges, setSyncChanges] = useState<VfsChangeItem[]>([]);
  const [syncHasMore, setSyncHasMore] = useState(false);
  const [loadingSyncFeed, setLoadingSyncFeed] = useState(false);
  const activeBlobUrlRef = useRef<string | null>(null);
  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const mediaUploadInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedVfsSearch(vfsSearch), 300);
    return () => clearTimeout(timer);
  }, [vfsSearch]);

  const revokeActiveBlobUrl = useCallback(() => {
    if (activeBlobUrlRef.current) {
      URL.revokeObjectURL(activeBlobUrlRef.current);
      activeBlobUrlRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      revokeActiveBlobUrl();
    };
  }, [revokeActiveBlobUrl]);

  const proxyCall = useHostProxy(activeHost?.id, token, {
    missingHostMessage: 'No active host selected.',
  });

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

  const loadWorkspaceMariaDbGrants = useCallback(
    async (memberId: string) => {
      if (!memberId) return;
      setLoadingMariaDb(true);
      setMariaDbLoadError(null);
      try {
        const [liveRes, localRes] = await Promise.all([
          proxyCall('workspace.mariadb.list', { member_id: memberId }),
          fetch(`/api/mariadb${activeHost?.id ? `?hostId=${encodeURIComponent(activeHost.id)}` : ''}`, {
            headers: { Authorization: `Bearer ${token}` },
          })
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null),
        ]);

        if (liveRes.ok) {
          const list = Array.isArray(liveRes.data?.databases)
            ? (liveRes.data.databases as WorkspaceMariaDbGrant[])
            : [];
          setMariaDbGrants(list);
        } else {
          setMariaDbGrants([]);
          setMariaDbLoadError(
            liveRes.error ||
              'Could not fetch MariaDB grants from PHP host. Upgrade php-src on the host if needed.'
          );
        }

        if (localRes && Array.isArray(localRes.grants)) {
          const normalizedMember = memberId.trim().toLowerCase();
          const matchingLocal = (localRes.grants as MariaDbAccessGrant[]).filter(
            (g) => g.targetType === 'workspace' && g.targetId.trim().toLowerCase() === normalizedMember
          );
          setLocalMariaDbGrants(matchingLocal);
        } else {
          setLocalMariaDbGrants([]);
        }
      } finally {
        setLoadingMariaDb(false);
      }
    },
    [activeHost?.id, proxyCall, token]
  );

  useEffect(() => {
    if (!selectedMemberId) return;
    let cancelled = false;
    (async () => {
      const [statusRes, mariaLiveRes, mariaLocalRes] = await Promise.all([
        proxyCall('workspace.status', { member_id: selectedMemberId }),
        proxyCall('workspace.mariadb.list', { member_id: selectedMemberId }),
        fetch(`/api/mariadb${activeHost?.id ? `?hostId=${encodeURIComponent(activeHost.id)}` : ''}`, {
          headers: { Authorization: `Bearer ${token}` },
        })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ]);
      if (cancelled) return;
      if (!statusRes.ok) {
        setError(statusRes.error || 'Could not load workspace status.');
      } else {
        setError(null);
        setQuota((statusRes.data?.quota as WorkspaceQuotaMetrics) || null);
        const dbs = (statusRes.data?.databases as WorkspaceDbInfo[]) || [];
        setDatabases(dbs);
        setSelectedDb((current) => {
          if (current && dbs.some((d) => d.name === current)) return current;
          return dbs[0]?.name || 'main';
        });
      }

      if (mariaLiveRes.ok) {
        setMariaDbLoadError(null);
        setMariaDbGrants(
          Array.isArray(mariaLiveRes.data?.databases)
            ? (mariaLiveRes.data.databases as WorkspaceMariaDbGrant[])
            : []
        );
      } else {
        setMariaDbGrants([]);
        setMariaDbLoadError(
          mariaLiveRes.error || 'Could not fetch MariaDB grants from PHP host.'
        );
      }

      if (mariaLocalRes && Array.isArray(mariaLocalRes.grants)) {
        const normalizedMember = selectedMemberId.trim().toLowerCase();
        setLocalMariaDbGrants(
          (mariaLocalRes.grants as MariaDbAccessGrant[]).filter(
            (g) =>
              g.targetType === 'workspace' &&
              g.targetId.trim().toLowerCase() === normalizedMember
          )
        );
      } else {
        setLocalMariaDbGrants([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedMemberId, activeHost?.id, proxyCall, token]);

  useEffect(() => {
    if (!selectedMemberId || subTab === 'mariadb' || subTab === 'kv' || subTab === 'schedules') return;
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
          search: subTab === 'vfs' ? debouncedVfsSearch : '',
        });
        if (cancelled) return;
        if (!res.ok) {
          setVfsEntries([]);
          if (subTab === 'vfs') {
            setError(res.error || 'Could not inspect workspace.zip.');
          }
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

  const handleOpenVfsFile = useCallback(
    async (filePath: string) => {
      if (!selectedMemberId) return;
      setError(null);
      setNotice(null);
      setLoadingVfsFile(true);
      try {
        const res = await proxyCall('workspace.vfs.read', {
          member_id: selectedMemberId,
          path: filePath,
        });
        if (!res.ok) {
          setError(res.error || 'Could not read virtual file.');
          return;
        }
        const resolvedPath = String(res.data?.path || filePath);
        const encoding = res.data?.encoding === 'base64' ? 'base64' : 'utf-8';
        const rawContent = String(res.data?.content || '');
        const meta = classifyWorkspaceFile(resolvedPath);

        setSelectedVfsPath(resolvedPath);
        setVfsEncoding(encoding);
        setVfsContent(encoding === 'utf-8' ? rawContent : '');

        revokeActiveBlobUrl();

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
            setVfsContent(textPreview);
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
        activeBlobUrlRef.current = blobUrl;

        setActiveMediaItem({
          path: resolvedPath,
          size: Number(res.data?.size ?? blob.size),
          mtime: typeof res.data?.mtime === 'string' ? res.data.mtime : null,
          sha256: typeof res.data?.sha256 === 'string' ? res.data.sha256 : undefined,
          mimeType: meta.mimeType,
          kind: meta.kind,
          label: meta.label,
          blobUrl,
          textPreview,
          pdfValid,
        });

        setInspectorMode(meta.kind === 'text' && encoding === 'utf-8' ? 'editor' : 'preview');
      } finally {
        setLoadingVfsFile(false);
      }
    },
    [selectedMemberId, proxyCall, revokeActiveBlobUrl]
  );

  async function handleUploadMediaFiles(files: FileList | File[]) {
    const fileArray = Array.from(files);
    if (!fileArray.length || !selectedMemberId) return;

    const maxFileBytes = quota?.max_single_file_bytes ?? DEFAULT_MAX_WORKSPACE_FILE_BYTES;
    const remainingQuota =
      quota && quota.quota_bytes > 0 ? Math.max(0, quota.quota_bytes - quota.total_bytes) : undefined;

    setError(null);
    setNotice(null);
    setUploadingFiles(true);

    let uploadedCount = 0;
    let lastUploadedPath = '';
    const failures: string[] = [];

    try {
      const stagedBatch: Array<{
        fileName: string;
        path: string;
        content: string;
        encoding: 'base64';
      }> = [];
      const seenBatchPaths = new Set<string>();
      let cumulativeBytes = 0;

      for (let i = 0; i < fileArray.length; i++) {
        const file = fileArray[i];
        setUploadProgressLabel(`Preparing ${i + 1} of ${fileArray.length}: ${file.name}`);

        const effectiveRemaining =
          remainingQuota !== undefined ? Math.max(0, remainingQuota - cumulativeBytes) : undefined;
        const validation = validateUploadFile(file, maxFileBytes, effectiveRemaining);
        if (!validation.ok) {
          failures.push(validation.error);
          continue;
        }

        const targetPath = buildUploadVirtualPath(uploadFolder, file.name);
        if (seenBatchPaths.has(targetPath)) {
          failures.push(`${file.name}: duplicate target path "${targetPath}" in selection`);
          continue;
        }
        seenBatchPaths.add(targetPath);

        const buf = await file.arrayBuffer();
        cumulativeBytes += buf.byteLength;
        stagedBatch.push({
          fileName: file.name,
          path: targetPath,
          content: arrayBufferToBase64(buf),
          encoding: 'base64',
        });
      }

      let usedAtomicBatch = false;
      if (stagedBatch.length > 1 && stagedBatch.length <= 100) {
        setUploadProgressLabel(
          `Committing ${stagedBatch.length} files atomically into workspace.zip...`
        );
        const batchRes = await proxyCall('workspace.vfs.write_batch', {
          member_id: selectedMemberId,
          files: stagedBatch.map(({ path, content, encoding }) => ({
            path,
            content,
            encoding,
          })),
        });

        if (batchRes.ok) {
          usedAtomicBatch = true;
          const writtenFiles = Array.isArray(batchRes.data?.files)
            ? (batchRes.data.files as Array<{ path?: string }>)
            : [];
          uploadedCount = Number(batchRes.data?.count ?? writtenFiles.length ?? stagedBatch.length);
          lastUploadedPath =
            String(
              writtenFiles[writtenFiles.length - 1]?.path ||
                stagedBatch[stagedBatch.length - 1]?.path ||
                ''
            );
          if (batchRes.data?.quota) {
            setQuota(batchRes.data.quota as WorkspaceQuotaMetrics);
          }
        } else {
          const errMsg = String(batchRes.error || '');
          const isUnsupportedAction =
            /unknown\s+(action|mcp\s+tool)|unsupported\s+php\s+agent\s+action/i.test(errMsg);
          if (!isUnsupportedAction) {
            failures.push(`Atomic batch upload failed: ${errMsg || 'Upload failed'}`);
            usedAtomicBatch = true;
          }
        }
      }

      if (!usedAtomicBatch) {
        for (let i = 0; i < stagedBatch.length; i++) {
          const entry = stagedBatch[i];
          setUploadProgressLabel(`Uploading ${i + 1} of ${stagedBatch.length}: ${entry.fileName}`);
          const res = await proxyCall('workspace.vfs.write', {
            member_id: selectedMemberId,
            path: entry.path,
            content: entry.content,
            encoding: entry.encoding,
          });

          if (!res.ok) {
            failures.push(`${entry.fileName}: ${res.error || 'Upload failed'}`);
            continue;
          }

          uploadedCount++;
          lastUploadedPath = String(res.data?.path || entry.path);
          if (res.data?.quota) {
            setQuota(res.data.quota as WorkspaceQuotaMetrics);
          }
        }
      }

      if (uploadedCount > 0) {
        setNotice(
          usedAtomicBatch && uploadedCount > 1
            ? `Atomically uploaded ${uploadedCount} files into workspace.zip in a single batch flush.`
            : `Uploaded ${uploadedCount} file${uploadedCount === 1 ? '' : 's'} into workspace.zip.`
        );
        await loadVfsEntries(selectedMemberId, debouncedVfsSearch);
        if (lastUploadedPath) {
          await handleOpenVfsFile(lastUploadedPath);
        }
      }
      if (failures.length > 0) {
        setError(failures.join(' · '));
      }
    } catch {
      setError('Could not read or upload selected file(s).');
    } finally {
      setUploadingFiles(false);
      setUploadProgressLabel(null);
    }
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
      revokeActiveBlobUrl();
      setActiveMediaItem(null);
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
      const blob = base64ToBlob(String(res.data.zip_base64), 'application/zip');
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
      const zipBase64 = arrayBufferToBase64(buf);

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

  function handleDownloadActiveFile() {
    if (!activeMediaItem?.blobUrl) return;
    const anchor = document.createElement('a');
    anchor.href = activeMediaItem.blobUrl;
    anchor.download = extractFileName(activeMediaItem.path);
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  }

  async function handleInspectDbInfo() {
    if (!selectedMemberId || !selectedDb) return;
    setLoadingDbInfo(true);
    setError(null);
    try {
      const res = await proxyCall('workspace.db.info', {
        member_id: selectedMemberId,
        db: selectedDb,
      });
      if (!res.ok) {
        setError(res.error || 'Failed to inspect SQLite database info.');
        return;
      }
      setDbInfo((res.data ?? null) as SqliteDbInfoResult | null);
    } finally {
      setLoadingDbInfo(false);
    }
  }

  async function handleBackupDbToVfs() {
    if (!selectedMemberId || !selectedDb) return;
    setBackingUpDb(true);
    setError(null);
    setNotice(null);
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const destPath = `backups/${selectedDb}-${stamp}.sqlite`;
      const res = await proxyCall('workspace.db.backup_to_vfs', {
        member_id: selectedMemberId,
        db: selectedDb,
        vfs_path: destPath,
      });
      if (!res.ok) {
        setError(res.error || 'Failed to back up SQLite database to VFS.');
        return;
      }
      const savedPath = String(res.data?.vfs_path ?? destPath);
      setNotice(`Backed up ${selectedDb}.sqlite to workspace.zip at ${savedPath}.`);
      await loadVfsEntries(selectedMemberId, vfsSearch);
    } finally {
      setBackingUpDb(false);
    }
  }

  async function handlePresignVfsFile() {
    if (!selectedMemberId || !selectedVfsPath) return;
    setPresigningVfs(true);
    setError(null);
    setPresignedUrl(null);
    setCopiedPresignUrl(false);
    try {
      const canInline = supportsSafeInlinePreview(selectedVfsPath);
      const requestedDisposition = presignInline && canInline ? 'inline' : 'attachment';
      const res = await proxyCall('workspace.vfs.presign_download', {
        member_id: selectedMemberId,
        path: selectedVfsPath,
        expires_in_seconds: 900,
        disposition: requestedDisposition,
      });
      if (!res.ok) {
        setError(res.error || 'Failed to generate presigned download URL.');
        return;
      }
      const url = String(res.data?.url ?? '');
      const resolvedDisp = String(res.data?.disposition ?? requestedDisposition);
      setPresignedUrl(url || null);
      if (url) {
        setNotice(`Generated 15-minute presigned URL (${resolvedDisp}) for ${selectedVfsPath}.`);
      }
    } finally {
      setPresigningVfs(false);
    }
  }

  async function handleCopyPresignedUrl() {
    if (!presignedUrl) return;
    try {
      await navigator.clipboard.writeText(presignedUrl);
      setCopiedPresignUrl(true);
      setTimeout(() => setCopiedPresignUrl(false), 1800);
    } catch {
      setError('Could not copy URL to clipboard.');
    }
  }

  async function handleMoveVfsFile(e: React.FormEvent) {
    e.preventDefault();
    const target = moveTargetPath.trim();
    if (!selectedMemberId || !selectedVfsPath || !target || target === selectedVfsPath) return;
    setMovingVfs(true);
    setError(null);
    setNotice(null);
    try {
      const res = await proxyCall('workspace.vfs.move', {
        member_id: selectedMemberId,
        from: selectedVfsPath,
        to: target,
        overwrite: false,
      });
      if (!res.ok) {
        setError(res.error || 'Failed to move VFS file.');
        return;
      }
      setNotice(`Moved ${selectedVfsPath} → ${target}.`);
      setSelectedVfsPath(target);
      setMoveTargetPath('');
      setPresignedUrl(null);
      await loadVfsEntries(selectedMemberId, vfsSearch);
    } finally {
      setMovingVfs(false);
    }
  }

  async function handleCopyVfsFile(dryRun: boolean) {
    const target = copyTargetPath.trim();
    if (!selectedMemberId || !selectedVfsPath || !target || target === selectedVfsPath) return;
    setCopyingVfs(true);
    setError(null);
    setNotice(null);
    try {
      const payload: Record<string, unknown> = {
        member_id: selectedMemberId,
        source_path: selectedVfsPath,
        dest_path: target,
        overwrite: false,
        dry_run: dryRun,
      };
      if (copyTtlSeconds.trim()) {
        const ttlNum = Number(copyTtlSeconds.trim());
        if (Number.isFinite(ttlNum) && ttlNum >= 1) {
          payload.ttl_seconds = Math.round(ttlNum);
        }
      }
      const res = await proxyCall('workspace.vfs.copy', payload);
      if (!res.ok) {
        setError(res.error || 'Failed to copy VFS file.');
        return;
      }
      if (dryRun) {
        setNotice(
          `Dry-run passed: ${selectedVfsPath} can be copied to ${target} (${formatBytes(Number(res.data?.size ?? 0))}).`
        );
      } else {
        setNotice(`Copied ${selectedVfsPath} → ${target}.`);
        setCopyTargetPath('');
        setCopyTtlSeconds('');
        if (res.data?.quota) {
          setQuota(res.data.quota as WorkspaceQuotaMetrics);
        }
        await loadVfsEntries(selectedMemberId, debouncedVfsSearch);
      }
    } finally {
      setCopyingVfs(false);
    }
  }

  const handlePollSyncFeed = useCallback(
    async (cursorOverride?: string) => {
      if (!selectedMemberId) return;
      const effectiveCursor = cursorOverride ?? syncCursor;
      setLoadingSyncFeed(true);
      setError(null);
      try {
        const res = await proxyCall<{
          changes?: VfsChangeItem[];
          next_cursor?: string;
          has_more?: boolean;
        }>('workspace.vfs.changes', {
          member_id: selectedMemberId,
          since_cursor: effectiveCursor,
          prefix: syncPrefix.trim(),
          include_deleted: syncIncludeDeleted,
          limit: 100,
        });
        if (!res.ok) {
          setError(
            res.error ||
              'Could not poll VFS change feed. Ensure the PHP host agent is upgraded to v1.7.0+.'
          );
          return;
        }
        const incoming = Array.isArray(res.data?.changes) ? res.data.changes : [];
        setSyncChanges(incoming);
        setSyncHasMore(Boolean(res.data?.has_more));
        if (typeof res.data?.next_cursor === 'string' && res.data.next_cursor) {
          setSyncCursor(res.data.next_cursor);
        }
      } finally {
        setLoadingSyncFeed(false);
      }
    },
    [selectedMemberId, proxyCall, syncCursor, syncPrefix, syncIncludeDeleted]
  );

  const vfsCategoryCounts = useMemo(
    () => countWorkspaceMediaCategories(vfsEntries),
    [vfsEntries]
  );

  const filteredVfsEntries = useMemo(
    () => filterWorkspaceEntries(vfsEntries, { category: vfsCategory }),
    [vfsEntries, vfsCategory]
  );

  const activeVfsIndex = useMemo(
    () => filteredVfsEntries.findIndex((e) => e.path === selectedVfsPath),
    [filteredVfsEntries, selectedVfsPath]
  );

  const pendingMariaDbCount = useMemo(() => {
    const liveAliases = new Set(mariaDbGrants.map((g) => g.alias.toLowerCase()));
    return localMariaDbGrants.filter(
      (g) => g.enabled && !liveAliases.has(g.databaseAlias.toLowerCase())
    ).length;
  }, [mariaDbGrants, localMariaDbGrants]);

  function handleStepVfsMedia(delta: -1 | 1) {
    if (activeVfsIndex < 0) return;
    const nextEntry = filteredVfsEntries[activeVfsIndex + delta];
    if (nextEntry) {
      void handleOpenVfsFile(nextEntry.path);
    }
  }

  function renderVfsEntryIcon(filePath: string) {
    const { kind } = classifyWorkspaceFile(filePath);
    switch (kind) {
      case 'image':
        return <ImageIcon className="w-3.5 h-3.5 text-blue-600 shrink-0" aria-hidden="true" />;
      case 'video':
        return <Film className="w-3.5 h-3.5 text-blue-600 shrink-0" aria-hidden="true" />;
      case 'audio':
        return <Music className="w-3.5 h-3.5 text-blue-600 shrink-0" aria-hidden="true" />;
      case 'pdf':
        return <FileText className="w-3.5 h-3.5 text-blue-600 shrink-0" aria-hidden="true" />;
      case 'text':
        return <FileCode2 className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />;
      default:
        return <FileIcon className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />;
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
            Isolated per-member SQLite databases, granted MariaDB aliases, and atomic ZIP virtual
            filesystems on <span className="font-medium text-slate-900">{activeHost.name}</span>.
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
              revokeActiveBlobUrl();
              setActiveMediaItem(null);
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

          <div className="inline-flex items-center p-1 bg-slate-200/70 rounded-lg overflow-x-auto max-w-full">
            <button
              type="button"
              onClick={() => setSubTab('sqlite')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
                subTab === 'sqlite'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Database className="w-3.5 h-3.5" />
              <span>SQLite</span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab('mariadb')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
                subTab === 'mariadb'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Server className="w-3.5 h-3.5" />
              <span>
                MariaDB ({mariaDbGrants.length}
                {pendingMariaDbCount > 0 ? `+${pendingMariaDbCount}` : ''})
              </span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab('vfs')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
                subTab === 'vfs'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FolderArchive className="w-3.5 h-3.5" />
              <span>ZIP VFS</span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab('shares')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
                subTab === 'shares'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Share2 className="w-3.5 h-3.5" />
              <span>Shares</span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab('kv')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
                subTab === 'kv'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>KV Store</span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab('schedules')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
                subTab === 'schedules'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              <span>Schedules</span>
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

          <div className="flex flex-wrap items-center gap-5 text-xs text-slate-600 shrink-0 font-mono tabular-nums">
            <div>
              SQLite: <span className="text-slate-900 font-medium">{quota.db_count}/{quota.max_dbs}</span>{' '}
              ({formatBytes(quota.db_bytes)})
            </div>
            <button
              type="button"
              onClick={() => setSubTab('mariadb')}
              className="text-left hover:text-blue-700 transition-colors"
              title="Inspect granted MariaDB databases for this workspace"
            >
              MariaDB:{' '}
              <span className="text-blue-700 font-medium">
                {mariaDbGrants.length} granted
              </span>
              {pendingMariaDbCount > 0 && (
                <span className="text-amber-700"> (+{pendingMariaDbCount} pending)</span>
              )}
            </button>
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

      {subTab === 'mariadb' ? (
        <WorkspaceMariaDbTab
          token={token}
          activeHost={activeHost}
          memberId={selectedMemberId}
          liveGrants={mariaDbGrants}
          localGrants={localMariaDbGrants}
          loadingGrants={loadingMariaDb}
          loadError={mariaDbLoadError}
          proxyCall={proxyCall}
          onReloadGrants={() => loadWorkspaceMariaDbGrants(selectedMemberId)}
          onNavigate={onNavigate}
        />
      ) : subTab === 'shares' ? (
        <WorkspaceSharesTab
          key={`${selectedMemberId}:${shareInitialPath}`}
          memberId={selectedMemberId}
          members={members}
          proxyCall={proxyCall}
          vfsPaths={vfsEntries.map((e) => e.path)}
          initialPath={shareInitialPath}
        />
      ) : subTab === 'kv' ? (
        <WorkspaceKvTab memberId={selectedMemberId} proxyCall={proxyCall} />
      ) : subTab === 'schedules' ? (
        <WorkspaceSchedulesTab memberId={selectedMemberId} proxyCall={proxyCall} />
      ) : subTab === 'sqlite' ? (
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
            <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs text-slate-600">
                Active SQLite DB:{' '}
                <span className="font-mono font-semibold text-slate-900">
                  {selectedMemberId}/{selectedDb}.sqlite
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={loadingDbInfo}
                  onClick={() => void handleInspectDbInfo()}
                  className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Info className="w-3.5 h-3.5" />
                  <span>{loadingDbInfo ? 'Inspecting...' : 'DB Info'}</span>
                </button>
                <button
                  type="button"
                  disabled={backingUpDb}
                  onClick={() => void handleBackupDbToVfs()}
                  className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Archive className="w-3.5 h-3.5" />
                  <span>{backingUpDb ? 'Backing up...' : 'Backup to VFS'}</span>
                </button>
              </div>
            </div>

            {dbInfo && (
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900 font-mono">
                    SQLite Diagnostics · {dbInfo.filename || `${dbInfo.db}.sqlite`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setDbInfo(null)}
                    className="text-slate-500 hover:text-slate-900"
                  >
                    Dismiss
                  </button>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono tabular-nums text-[11px]">
                  <div className="bg-white border border-slate-200 rounded-md px-2.5 py-1.5">
                    <div className="text-slate-400">Journal</div>
                    <div className="text-slate-900 font-medium">{dbInfo.journal_mode || 'wal'}</div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-md px-2.5 py-1.5">
                    <div className="text-slate-400">FTS5</div>
                    <div className="text-slate-900 font-medium">
                      {dbInfo.fts5_available ? 'Available' : 'Unavailable'}
                    </div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-md px-2.5 py-1.5">
                    <div className="text-slate-400">Pages</div>
                    <div className="text-slate-900 font-medium">
                      {dbInfo.page_count ?? 0} × {dbInfo.page_size ?? 4096} B
                    </div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-md px-2.5 py-1.5">
                    <div className="text-slate-400">Tables / Indexes</div>
                    <div className="text-slate-900 font-medium">
                      {dbInfo.tables?.length ?? 0} / {dbInfo.indexes?.length ?? 0}
                    </div>
                  </div>
                </div>
              </div>
            )}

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
        /* ZIP Archive Virtual Filesystem Explorer + Multimedia Upload & Player */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-md">
                  <button
                    type="button"
                    onClick={() => setVfsLeftView('files')}
                    className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                      vfsLeftView === 'files'
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Files ({vfsEntries.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setVfsLeftView('sync');
                      if (syncChanges.length === 0) {
                        void handlePollSyncFeed('seq:0');
                      }
                    }}
                    className={`px-2 py-1 text-[11px] font-medium rounded transition-colors inline-flex items-center gap-1 whitespace-nowrap ${
                      vfsLeftView === 'sync'
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <History className="w-3 h-3" />
                    <span>Sync Feed</span>
                  </button>
                </div>
              </div>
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
                  onClick={() => zipInputRef.current?.click()}
                  className="h-7 px-2.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-md inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <Upload className="w-3 h-3" />
                  <span>Import ZIP</span>
                </button>
                <input
                  ref={zipInputRef}
                  type="file"
                  accept=".zip,application/zip"
                  onChange={(e) => void handleImportZipFile(e)}
                  className="hidden"
                />
              </div>
            </div>

            {vfsLeftView === 'sync' ? (
              <div className="divide-y divide-slate-200">
                <div className="p-3 bg-slate-50/70 space-y-2.5 text-xs">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      aria-label="Sync feed prefix filter"
                      value={syncPrefix}
                      onChange={(e) => setSyncPrefix(e.target.value)}
                      placeholder="Optional prefix (e.g. media/)"
                      className="flex-1 h-8 px-2.5 font-mono text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
                    />
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-700 whitespace-nowrap select-none cursor-pointer">
                      <input
                        type="checkbox"
                        checked={syncIncludeDeleted}
                        onChange={(e) => setSyncIncludeDeleted(e.target.checked)}
                        className="rounded border-slate-300 text-blue-600"
                      />
                      <span>Tombstones</span>
                    </label>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono tabular-nums text-[11px] text-slate-600">
                      Cursor: <strong className="text-slate-900">{syncCursor}</strong>
                      {syncHasMore ? ' · more available' : ''}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={loadingSyncFeed}
                        onClick={() => void handlePollSyncFeed('seq:0')}
                        className="h-7 px-2.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-[11px] font-medium rounded-md whitespace-nowrap"
                      >
                        Reset seq:0
                      </button>
                      <button
                        type="button"
                        disabled={loadingSyncFeed}
                        onClick={() => void handlePollSyncFeed()}
                        className="h-7 px-2.5 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-[11px] font-medium rounded-md inline-flex items-center gap-1 whitespace-nowrap"
                      >
                        <RefreshCw className={`w-3 h-3 ${loadingSyncFeed ? 'animate-spin' : ''}`} />
                        <span>Poll Changes</span>
                      </button>
                    </div>
                  </div>
                </div>

                <div className="divide-y divide-slate-100 max-h-[460px] overflow-y-auto">
                  {syncChanges.length === 0 ? (
                    <div className="p-6 text-center text-xs text-slate-500">
                      {loadingSyncFeed
                        ? 'Polling incremental VFS change feed...'
                        : 'No VFS changes after the active cursor.'}
                    </div>
                  ) : (
                    syncChanges.map((item) => (
                      <div key={`${item.cursor}:${item.path}`} className="px-4 py-2.5 text-xs space-y-0.5">
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            disabled={item.deleted}
                            onClick={() => void handleOpenVfsFile(item.path)}
                            className={`font-mono truncate text-left ${
                              item.deleted
                                ? 'text-slate-400 line-through cursor-default'
                                : 'text-slate-900 hover:text-blue-700'
                            }`}
                          >
                            {item.path}
                          </button>
                          <span
                            className={`inline-flex items-center gap-1 text-[11px] font-medium shrink-0 ${
                              item.deleted ? 'text-red-700' : 'text-emerald-700'
                            }`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${
                                item.deleted ? 'bg-red-600' : 'bg-emerald-600'
                              }`}
                              aria-hidden="true"
                            />
                            <span>{item.deleted ? 'Deleted' : 'Active'}</span>
                          </span>
                        </div>
                        <div className="font-mono tabular-nums text-[11px] text-slate-500">
                          {item.cursor}
                          {!item.deleted && typeof item.size === 'number' && <> · {formatBytes(item.size)}</>}
                          {item.sha256 && <> · sha:{item.sha256.slice(0, 8)}</>}
                          {(item.deleted_at || item.updated_at || item.mtime) && (
                            <> · {formatShortTime(item.deleted_at || item.updated_at || item.mtime || '')}</>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            ) : (
              <>

            {/* Direct Multi-File Upload & Drag-and-Drop Zone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingFiles(true);
              }}
              onDragLeave={() => setIsDraggingFiles(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDraggingFiles(false);
                if (e.dataTransfer.files?.length) {
                  void handleUploadMediaFiles(e.dataTransfer.files);
                }
              }}
              className={`p-3 border-b border-slate-200 space-y-2 transition-colors ${
                isDraggingFiles ? 'bg-blue-50' : 'bg-slate-50/70'
              }`}
            >
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  aria-label="Target folder for uploaded files"
                  value={uploadFolder}
                  onChange={(e) => setUploadFolder(e.target.value)}
                  placeholder="Target folder (e.g. media)"
                  className="flex-1 h-8 px-2.5 font-mono text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
                />
                <button
                  type="button"
                  disabled={uploadingFiles}
                  onClick={() => mediaUploadInputRef.current?.click()}
                  className="h-8 px-3 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>{uploadingFiles ? 'Uploading...' : 'Upload Files'}</span>
                </button>
                <input
                  ref={mediaUploadInputRef}
                  type="file"
                  multiple
                  aria-label="Upload images, videos, audio, PDFs, or files to workspace"
                  accept="image/*,video/*,audio/*,application/pdf,.txt,.md,.json,.csv"
                  onChange={(e) => {
                    const files = e.target.files;
                    if (files?.length) void handleUploadMediaFiles(files);
                    e.target.value = '';
                  }}
                  className="hidden"
                />
              </div>
              <p className="text-[11px] text-slate-500">
                {uploadProgressLabel ||
                  `Drag & drop images, videos, audio, or PDFs here (max ${formatBytes(
                    quota?.max_single_file_bytes ?? DEFAULT_MAX_WORKSPACE_FILE_BYTES
                  )} per file).`}
              </p>
            </div>

            <div className="p-3 border-b border-slate-200 space-y-2.5">
              <div className="flex items-center gap-2">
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
                    setInspectorMode('editor');
                  }}
                  className="h-8 px-2.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-md inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>New Text</span>
                </button>
              </div>

              <div className="flex items-center gap-0.5 p-1 bg-slate-100 rounded-lg overflow-x-auto">
                {VFS_CATEGORY_TABS.map((tab) => {
                  const active = vfsCategory === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setVfsCategory(tab.id)}
                      className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1 ${
                        active
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <span>{tab.label}</span>
                      <span className="font-mono tabular-nums text-[10px] text-slate-400">
                        {vfsCategoryCounts[tab.id]}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="divide-y divide-slate-100 max-h-[420px] overflow-y-auto">
              {filteredVfsEntries.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  {vfsEntries.length === 0 ? (
                    <>
                      No files inside <span className="font-mono">workspace.zip</span> yet. Upload
                      media above or create a text file.
                    </>
                  ) : (
                    'No files match the active media filter.'
                  )}
                </div>
              ) : (
                filteredVfsEntries.map((entry) => {
                  const meta = classifyWorkspaceFile(entry.path);
                  return (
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
                        {renderVfsEntryIcon(entry.path)}
                        <div className="min-w-0">
                          <div className="font-mono truncate">{entry.path}</div>
                          <div className="font-mono tabular-nums text-[11px] text-slate-500">
                            {meta.label} · {formatBytes(entry.size)} raw · {formatBytes(entry.compressed_size)} zip
                            {(entry.sha256 || entry.etag) && (
                              <> · etag:{String(entry.sha256 || entry.etag).replace(/^"|"$/g, '').slice(0, 8)}</>
                            )}
                            {entry.expires_at && <> · exp {formatShortTime(entry.expires_at)}</>}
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
                          aria-label={`Delete ${entry.path}`}
                          title={`Delete ${entry.path}`}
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
              </>
            )}
          </section>

          <section className="lg:col-span-7 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="inline-flex items-center p-1 bg-slate-200/70 rounded-lg">
                <button
                  type="button"
                  onClick={() => setInspectorMode('preview')}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    inspectorMode === 'preview'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Media Player &amp; Preview
                </button>
                <button
                  type="button"
                  onClick={() => setInspectorMode('editor')}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    inspectorMode === 'editor'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Text / Code Editor
                </button>
              </div>

              <button
                type="button"
                onClick={() => onNavigate('media-player')}
                className="text-xs font-medium text-blue-700 hover:text-blue-900 hover:underline underline-offset-4 whitespace-nowrap"
              >
                Open Full Media Player &rarr;
              </button>
            </div>

            {selectedVfsPath && (
              <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-slate-800 truncate">{selectedVfsPath}</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {supportsSafeInlinePreview(selectedVfsPath) && (
                      <label className="inline-flex items-center gap-1.5 h-7 px-2 bg-slate-50 border border-slate-200 rounded-md text-[11px] text-slate-700 cursor-pointer select-none whitespace-nowrap">
                        <input
                          type="checkbox"
                          checked={presignInline}
                          onChange={(e) => setPresignInline(e.target.checked)}
                          className="rounded border-slate-300 text-blue-600"
                        />
                        <span>Inline preview</span>
                      </label>
                    )}
                    <button
                      type="button"
                      disabled={presigningVfs}
                      onClick={() => void handlePresignVfsFile()}
                      className="h-7 px-2.5 bg-slate-100 hover:bg-slate-200 text-slate-800 text-[11px] font-medium rounded-md inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      <Link2 className="w-3 h-3" />
                      <span>{presigningVfs ? 'Signing...' : 'Presign URL'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShareInitialPath(selectedVfsPath);
                        setSubTab('shares');
                      }}
                      className="h-7 px-2.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-[11px] font-medium rounded-md inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      <Share2 className="w-3 h-3" />
                      <span>Share</span>
                    </button>
                  </div>
                </div>

                {presignedUrl && (
                  <div className="flex items-start gap-2 bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5">
                    <div className="flex-1 font-mono text-[11px] text-slate-700 break-all">
                      {presignedUrl}
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCopyPresignedUrl()}
                      className="h-6 px-2 bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 text-[11px] font-medium rounded inline-flex items-center gap-1 shrink-0 whitespace-nowrap"
                    >
                      {copiedPresignUrl ? (
                        <>
                          <Check className="w-3 h-3 text-emerald-600" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          <span>Copy</span>
                        </>
                      )}
                    </button>
                  </div>
                )}

                <form onSubmit={handleMoveVfsFile} className="flex items-center gap-2">
                  <input
                    type="text"
                    aria-label="Move VFS file destination path"
                    value={moveTargetPath}
                    onChange={(e) => setMoveTargetPath(e.target.value)}
                    placeholder={`Move to new path (e.g. archive/${extractFileName(selectedVfsPath)})`}
                    className="flex-1 h-8 px-2.5 font-mono text-xs bg-slate-50 border border-slate-300 rounded-md focus:outline-none focus:bg-white focus:border-blue-600"
                  />
                  <button
                    type="submit"
                    disabled={movingVfs || !moveTargetPath.trim()}
                    className="h-8 px-2.5 bg-white hover:bg-slate-50 border border-slate-300 disabled:opacity-50 text-slate-800 text-xs font-medium rounded-md inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <MoveRight className="w-3.5 h-3.5" />
                    <span>{movingVfs ? 'Moving...' : 'Move'}</span>
                  </button>
                </form>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleCopyVfsFile(false);
                  }}
                  className="flex flex-wrap items-center gap-2"
                >
                  <input
                    type="text"
                    aria-label="Copy VFS file destination path"
                    value={copyTargetPath}
                    onChange={(e) => setCopyTargetPath(e.target.value)}
                    placeholder={`Server-side copy to (e.g. copies/${extractFileName(selectedVfsPath)})`}
                    className="flex-1 min-w-[180px] h-8 px-2.5 font-mono text-xs bg-slate-50 border border-slate-300 rounded-md focus:outline-none focus:bg-white focus:border-blue-600"
                  />
                  <input
                    type="number"
                    min={1}
                    aria-label="Optional TTL seconds for copied file"
                    value={copyTtlSeconds}
                    onChange={(e) => setCopyTtlSeconds(e.target.value)}
                    placeholder="TTL (s)"
                    className="w-24 h-8 px-2 font-mono tabular-nums text-xs bg-slate-50 border border-slate-300 rounded-md focus:outline-none focus:bg-white focus:border-blue-600"
                  />
                  <button
                    type="button"
                    disabled={copyingVfs || !copyTargetPath.trim()}
                    onClick={() => void handleCopyVfsFile(true)}
                    className="h-8 px-2.5 bg-white hover:bg-slate-50 border border-slate-300 disabled:opacity-50 text-slate-700 text-xs font-medium rounded-md whitespace-nowrap"
                  >
                    Dry Run
                  </button>
                  <button
                    type="submit"
                    disabled={copyingVfs || !copyTargetPath.trim()}
                    className="h-8 px-2.5 bg-white hover:bg-slate-50 border border-slate-300 disabled:opacity-50 text-slate-800 text-xs font-medium rounded-md inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>{copyingVfs ? 'Copying...' : 'Copy'}</span>
                  </button>
                </form>
              </div>
            )}

            {inspectorMode === 'preview' ? (
              <WorkspaceMediaPlayer
                item={activeMediaItem}
                loading={loadingVfsFile}
                hasPrev={activeVfsIndex > 0}
                hasNext={activeVfsIndex >= 0 && activeVfsIndex < filteredVfsEntries.length - 1}
                playlistPosition={
                  activeVfsIndex >= 0
                    ? { current: activeVfsIndex + 1, total: filteredVfsEntries.length }
                    : null
                }
                onPrev={() => handleStepVfsMedia(-1)}
                onNext={() => handleStepVfsMedia(1)}
                onDownload={activeMediaItem?.blobUrl ? handleDownloadActiveFile : undefined}
                onEditText={
                  activeMediaItem?.kind === 'text' ? () => setInspectorMode('editor') : undefined
                }
                emptyTitle="Select a media file or upload images, videos, or PDFs"
                emptyDescription="Click any image, video, audio file, or PDF in workspace.zip to play it directly here."
              />
            ) : (
              <div className="bg-white border border-slate-200 rounded-xl p-5">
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
                    placeholder="Select a text file from workspace.zip or enter a virtual path above to create one..."
                    className="w-full p-3.5 font-mono text-xs bg-slate-950 text-slate-100 rounded-lg focus:outline-none leading-relaxed"
                  />
                </form>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
