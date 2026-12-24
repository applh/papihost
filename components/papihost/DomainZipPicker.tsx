'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import JSZip from 'jszip';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Download,
  FileJson,
  Folder,
  FolderArchive,
  FolderOpen,
  GitBranch,
  Globe,
  RefreshCw,
  Search,
  Sparkles,
  Upload,
} from 'lucide-react';
import SampleSiteGallery from '../forms/SampleSiteGallery';
import {
  buildZipFolderTree,
  DEFAULT_MAX_ZIP_BYTES,
  DEFAULT_MAX_ZIP_FILES,
  DEFAULT_MAX_ZIP_SINGLE_FILE_BYTES,
  DEFAULT_MAX_ZIP_UNCOMPRESSED_BYTES,
  normalizeHostname,
  normalizeZipDocroot,
  parseAliasesInput,
  parseGitHubOrZipUrl,
  ZIP_STAGE_CHUNK_BYTES,
  type ZipSourceType,
} from '@/lib/domainValidation';
import type {
  HostItem,
  ManagedDomainRecord,
  StagedZipInfo,
  ZipFetchUrlResult,
  ZipFolderEntry,
  ZipInspectResult,
} from './types';
import { formatBytes, formatShortTime } from './types';

interface DomainZipPickerProps {
  activeHost: HostItem | null;
  editingRecord: ManagedDomainRecord | null;
  primaryHost: string;
  aliasesText: string;
  zipDocroot: string;
  zipSpaFallback: boolean;
  maxZipBytes?: number;
  maxZipUncompressedBytes?: number;
  maxZipSingleFileBytes?: number;
  maxZipFiles?: number;
  allowedZipHosts?: string[];
  proxyCall: (
    action: string,
    payload?: Record<string, unknown>
  ) => Promise<{ ok?: boolean; data?: unknown; error?: string }>;
  onDocrootChange: (nextDocroot: string) => void;
  onSpaFallbackChange: (enabled: boolean) => void;
  onStagedChange: (staged: StagedZipInfo | null) => void;
  onQuickDocrootSaved?: (updatedDomain?: ManagedDomainRecord) => void;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(parts.join(''));
}

async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    return '';
  }
  try {
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return '';
  }
}

function readJsZipEntrySize(entry: unknown): number {
  if (!entry || typeof entry !== 'object') return 0;
  const internal = entry as { _data?: { uncompressedSize?: unknown } };
  const size = internal._data?.uncompressedSize;
  return typeof size === 'number' && Number.isFinite(size) && size >= 0 ? size : 0;
}

export default function DomainZipPicker({
  activeHost,
  editingRecord,
  primaryHost,
  aliasesText,
  zipDocroot,
  zipSpaFallback,
  maxZipBytes = DEFAULT_MAX_ZIP_BYTES,
  maxZipUncompressedBytes = DEFAULT_MAX_ZIP_UNCOMPRESSED_BYTES,
  maxZipSingleFileBytes = DEFAULT_MAX_ZIP_SINGLE_FILE_BYTES,
  maxZipFiles = DEFAULT_MAX_ZIP_FILES,
  allowedZipHosts = [],
  proxyCall,
  onDocrootChange,
  onSpaFallbackChange,
  onStagedChange,
  onQuickDocrootSaved,
}: DomainZipPickerProps) {
  const hasExistingLiveZip = Boolean(
    editingRecord && editingRecord.mode === 'zip_site' && editingRecord.zip_present !== false && editingRecord.zip_sha256
  );

  const initialTab: ZipSourceType =
    editingRecord?.zip_source_type === 'github'
      ? 'github'
      : editingRecord?.zip_source_type === 'url'
        ? 'url'
        : 'upload';

  const [sourceTab, setSourceTab] = useState<ZipSourceType | 'samples'>(initialTab);
  const [showReplaceSource, setShowReplaceSource] = useState<boolean>(!hasExistingLiveZip);
  const [hostEmailAliases, setHostEmailAliases] = useState<string[]>([]);
  const [capabilitiesLoaded, setCapabilitiesLoaded] = useState<boolean>(false);

  // Remote URL fields
  const [githubUrl, setGithubUrl] = useState<string>(
    editingRecord?.zip_source_type === 'github' ? editingRecord.zip_source_url ?? '' : ''
  );
  const [githubBranch, setGithubBranch] = useState<string>('');
  const [directZipUrl, setDirectZipUrl] = useState<string>(
    editingRecord?.zip_source_type === 'url' ? editingRecord.zip_source_url ?? '' : ''
  );
  const [directExpectedSha, setDirectExpectedSha] = useState<string>('');

  // Staging & inspection state
  const [stagedInfo, setStagedInfo] = useState<StagedZipInfo | null>(null);
  const [inspection, setInspection] = useState<ZipInspectResult | null>(null);
  const [folderFilter, setFolderFilter] = useState<string>('');
  const [dragActive, setDragActive] = useState<boolean>(false);

  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<{ current: number; total: number } | null>(
    null
  );
  const [zipError, setZipError] = useState<string | null>(null);
  const [zipNotice, setZipNotice] = useState<string | null>(null);
  const [switchingDocroot, setSwitchingDocroot] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const inspectedLiveHostRef = useRef<string | null>(null);
  const loadedCapabilitiesHostRef = useRef<string | null>(null);

  const activeHostId = activeHost?.id ?? '';
  const isSamplesTab = sourceTab === 'samples';
  useEffect(() => {
    if (!isSamplesTab || !activeHostId) return;
    if (loadedCapabilitiesHostRef.current === activeHostId) return;
    loadedCapabilitiesHostRef.current = activeHostId;

    let cancelled = false;
    void (async () => {
      try {
        const res = await proxyCall('domains.forms.capabilities', {});
        if (cancelled) return;
        const data = res?.data as { email_aliases?: unknown } | undefined;
        if (res?.ok && Array.isArray(data?.email_aliases)) {
          setHostEmailAliases(data.email_aliases.map((a) => String(a)).filter(Boolean));
          setCapabilitiesLoaded(true);
        }
      } catch {
        // Fallback to default save_db without blocking sample staging
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeHostId, isSamplesTab, proxyCall]);

  const blockedHosts = useMemo(() => {
    const primary = normalizeHostname(primaryHost);
    const { aliases } = parseAliasesInput(aliasesText, primary);
    return primary ? [primary, ...aliases] : aliases;
  }, [primaryHost, aliasesText]);

  const parsedGithubHint = useMemo(() => {
    if (!githubUrl.trim()) return null;
    return parseGitHubOrZipUrl(githubUrl, githubBranch, blockedHosts);
  }, [githubUrl, githubBranch, blockedHosts]);

  const parsedDirectUrlHint = useMemo(() => {
    if (!directZipUrl.trim()) return null;
    return parseGitHubOrZipUrl(directZipUrl, '', blockedHosts);
  }, [directZipUrl, blockedHosts]);

  const docrootCheck = useMemo(() => normalizeZipDocroot(zipDocroot), [zipDocroot]);

  const loadExistingArchiveTree = useCallback(
    async (host: string, currentDocroot: string) => {
      if (!activeHost) return;
      setBusyMessage(`Inspecting folders in ${host}/site.zip...`);
      setZipError(null);
      try {
        const res = await proxyCall('domains.zip.inspect', {
          host,
          zip_docroot: currentDocroot,
        });
        if (!res?.ok || !res.data) {
          setZipError(res?.error || 'Could not inspect the currently published site.zip archive.');
          return;
        }
        setInspection(res.data as ZipInspectResult);
      } catch (err) {
        setZipError(err instanceof Error ? err.message : 'Network error inspecting site.zip.');
      } finally {
        setBusyMessage(null);
      }
    },
    [activeHost, proxyCall]
  );

  // Auto-inspect existing published site.zip when opening edit mode for a zip_site domain
  useEffect(() => {
    const targetHost = editingRecord?.host ?? null;
    if (!hasExistingLiveZip || !targetHost || !activeHost) {
      return;
    }
    if (inspectedLiveHostRef.current === targetHost) {
      return;
    }
    inspectedLiveHostRef.current = targetHost;
    void loadExistingArchiveTree(targetHost, editingRecord?.zip_docroot ?? '');
  }, [activeHost, editingRecord?.host, editingRecord?.zip_docroot, hasExistingLiveZip, loadExistingArchiveTree]);

  const handleLocalFile = useCallback(
    async (file: File) => {
      setZipError(null);
      setZipNotice(null);

      if (!file.name.toLowerCase().endsWith('.zip')) {
        setZipError('Select a .zip archive containing your static site files.');
        return;
      }

      if (file.size === 0) {
        setZipError('Selected .zip file is empty.');
        return;
      }

      if (file.size > maxZipBytes) {
        setZipError(
          `Archive size (${formatBytes(file.size)}) exceeds the ${formatBytes(maxZipBytes)} host limit.`
        );
        return;
      }

      setBusyMessage(`Inspecting ${file.name} in browser...`);
      setUploadProgress(null);

      try {
        const buffer = await file.arrayBuffer();
        const zip = await JSZip.loadAsync(buffer);
        const entries = Object.values(zip.files).map((entry) => ({
          path: entry.name,
          dir: entry.dir,
          size: entry.dir ? 0 : readJsZipEntrySize(entry),
        }));

        const localTree = buildZipFolderTree(entries, {
          maxFiles: maxZipFiles,
          maxSingleFileBytes: maxZipSingleFileBytes,
          maxUncompressedBytes: maxZipUncompressedBytes,
        });

        if (!localTree.ok) {
          setZipError(localTree.errors[0] || 'Archive failed safety inspection.');
          setInspection(null);
          setStagedInfo(null);
          onStagedChange(null);
          return;
        }

        const localInspection: ZipInspectResult = {
          total_entries: localTree.total_entries,
          servable_files: localTree.servable_files,
          servable_bytes: localTree.servable_bytes,
          total_uncompressed_bytes: localTree.total_uncompressed_bytes,
          folders: localTree.folders,
          candidate_docroots: localTree.candidate_docroots,
          suggested_docroot: localTree.suggested_docroot,
          warnings: localTree.warnings,
          skipped_executables: localTree.skipped_executables,
          skipped_executables_count: localTree.skipped_executables_count,
          skipped_dotfiles_count: localTree.skipped_dotfiles_count,
          skipped_macos_count: localTree.skipped_macos_count,
          detected_forms: localTree.detected_forms,
          detected_forms_count: localTree.detected_forms_count,
          source_type: 'upload',
          source_url: null,
          zip_size_bytes: file.size,
        };

        setInspection(localInspection);
        onDocrootChange(localTree.suggested_docroot);

        const sha256 = await computeSha256Hex(buffer);

        // Offline / no host / read-only preview mode
        if (!activeHost || activeHost.readOnly) {
          const previewStaged: StagedZipInfo = {
            uploadId: null,
            sourceType: 'upload',
            sourceUrl: null,
            sha256: sha256 || null,
            sizeBytes: file.size,
            fileName: file.name,
            servableFiles: localTree.servable_files,
            verifiedByServer: false,
          };
          setStagedInfo(previewStaged);
          onStagedChange(previewStaged);
          setZipNotice(
            activeHost?.readOnly
              ? `Inspected ${file.name} locally. Host is read-only, so staging is disabled.`
              : `Inspected ${file.name} locally (${localTree.servable_files} static files). Connect a PHP host to upload and publish.`
          );
          return;
        }

        // Chunked base64 staging to PHP host (1.5 MB raw chunks)
        const bytes = new Uint8Array(buffer);
        const totalChunks = Math.max(1, Math.ceil(bytes.length / ZIP_STAGE_CHUNK_BYTES));
        let uploadId = '';

        for (let idx = 0; idx < totalChunks; idx++) {
          const start = idx * ZIP_STAGE_CHUNK_BYTES;
          const end = Math.min(bytes.length, start + ZIP_STAGE_CHUNK_BYTES);
          const slice = bytes.subarray(start, end);
          const chunkBase64 = uint8ArrayToBase64(slice);

          setUploadProgress({ current: idx + 1, total: totalChunks });
          setBusyMessage(`Staging ${file.name} (chunk ${idx + 1} of ${totalChunks})...`);

          const stagePayload: Record<string, unknown> = {
            chunk_index: idx,
            total_chunks: totalChunks,
            chunk_base64: chunkBase64,
          };
          if (uploadId) {
            stagePayload.upload_id = uploadId;
          }
          if (idx === totalChunks - 1 && sha256) {
            stagePayload.sha256 = sha256;
          }

          const stageRes = await proxyCall('domains.zip.stage', stagePayload);
          if (!stageRes?.ok || !stageRes.data) {
            setZipError(stageRes?.error || `Chunk ${idx + 1} upload failed.`);
            setStagedInfo(null);
            onStagedChange(null);
            return;
          }

          const stageData = stageRes.data as { upload_id?: string; sha256?: string };
          if (stageData.upload_id) {
            uploadId = stageData.upload_id;
          }
        }

        if (!uploadId) {
          setZipError('PHP host did not return a staged upload_id.');
          setStagedInfo(null);
          onStagedChange(null);
          return;
        }

        setBusyMessage('Running authoritative server folder inspection...');
        const inspectRes = await proxyCall('domains.zip.inspect', {
          upload_id: uploadId,
          zip_docroot: localTree.suggested_docroot,
        });

        let finalInspection = localInspection;
        let finalSha = sha256 || null;
        if (inspectRes?.ok && inspectRes.data) {
          finalInspection = inspectRes.data as ZipInspectResult;
          setInspection(finalInspection);
          onDocrootChange(finalInspection.suggested_docroot ?? localTree.suggested_docroot);
          if (finalInspection.zip_sha256) {
            finalSha = finalInspection.zip_sha256;
          }
        } else if (inspectRes?.error) {
          setZipError(inspectRes.error);
          setStagedInfo(null);
          onStagedChange(null);
          return;
        }

        const nextStaged: StagedZipInfo = {
          uploadId,
          sourceType: 'upload',
          sourceUrl: null,
          sha256: finalSha,
          sizeBytes: file.size,
          fileName: file.name,
          servableFiles: finalInspection.servable_files,
          verifiedByServer: true,
        };
        setStagedInfo(nextStaged);
        onStagedChange(nextStaged);
        setZipNotice(
          `Staged ${file.name} (${formatBytes(file.size)}, ${finalInspection.servable_files} static files). Select a folder below and save to publish.`
        );
      } catch (err) {
        setZipError(
          err instanceof Error ? err.message : 'Failed to read or stage the selected .zip archive.'
        );
        setStagedInfo(null);
        onStagedChange(null);
      } finally {
        setBusyMessage(null);
        setUploadProgress(null);
      }
    },
    [
      activeHost,
      maxZipBytes,
      maxZipFiles,
      maxZipSingleFileBytes,
      maxZipUncompressedBytes,
      onDocrootChange,
      onStagedChange,
      proxyCall,
    ]
  );

  const handleFetchRemoteUrl = useCallback(
    async (
      rawUrl: string,
      branch = '',
      expectedSha = '',
      preserveDocroot?: string
    ) => {
      setZipError(null);
      setZipNotice(null);

      const parsed = parseGitHubOrZipUrl(rawUrl, branch, blockedHosts);
      if (!parsed.ok) {
        setZipError(parsed.error);
        return;
      }

      const trimmedSha = expectedSha.trim().toLowerCase();
      if (trimmedSha && !/^[a-f0-9]{64}$/.test(trimmedSha)) {
        setZipError('Expected SHA-256 must be a 64-character lowercase hexadecimal digest.');
        return;
      }

      if (!activeHost) {
        setZipError('Connect a PHP host in PHP Hosts to fetch and inspect remote ZIP archives.');
        return;
      }

      if (activeHost.readOnly) {
        setZipError('Active PHP host is marked Read-Only in this console.');
        return;
      }

      setBusyMessage(
        parsed.sourceType === 'github'
          ? `Fetching GitHub archive (${parsed.displayLabel}) on PHP host...`
          : `Downloading HTTPS ZIP from ${parsed.hostname} on PHP host...`
      );
      setUploadProgress(null);

      try {
        const payload: Record<string, unknown> = { url: parsed.normalizedUrl };
        if (branch.trim()) {
          payload.branch = branch.trim();
        }
        if (trimmedSha) {
          payload.sha256 = trimmedSha;
        }

        const res = await proxyCall('domains.zip.fetch_url', payload);
        if (!res?.ok || !res.data) {
          setZipError(res?.error || 'Failed to fetch remote ZIP archive on PHP host.');
          return;
        }

        const fetched = res.data as ZipFetchUrlResult;
        setInspection(fetched.inspection);

        // Preserve existing docroot on 1-click re-sync if it still exists and has files
        let nextDocroot = fetched.suggested_docroot ?? fetched.inspection.suggested_docroot ?? '';
        if (preserveDocroot !== undefined) {
          const matchingFolder = fetched.inspection.folders.find(
            (f) => f.path === preserveDocroot && f.total_files > 0
          );
          if (matchingFolder) {
            nextDocroot = preserveDocroot;
          }
        }
        onDocrootChange(nextDocroot);

        const nextStaged: StagedZipInfo = {
          uploadId: fetched.upload_id,
          sourceType: fetched.source_type,
          sourceUrl: fetched.source_url,
          sha256: fetched.sha256,
          sizeBytes: fetched.size_bytes,
          fileName: parsed.displayLabel,
          servableFiles: fetched.inspection.servable_files,
          verifiedByServer: true,
        };
        setStagedInfo(nextStaged);
        onStagedChange(nextStaged);
        setZipNotice(
          `Fetched ${formatBytes(fetched.size_bytes)} (${fetched.inspection.servable_files} static files) from ${fetched.source_type === 'github' ? 'GitHub' : parsed.hostname}. Review the selected document root and publish.`
        );
      } catch (err) {
        setZipError(
          err instanceof Error ? err.message : 'Network error fetching remote ZIP archive.'
        );
      } finally {
        setBusyMessage(null);
      }
    },
    [activeHost, blockedHosts, onDocrootChange, onStagedChange, proxyCall]
  );

  const handleQuickSwitchDocroot = useCallback(async () => {
    if (!activeHost || activeHost.readOnly || !editingRecord) return;
    const check = normalizeZipDocroot(zipDocroot);
    if (!check.ok) {
      setZipError(check.error);
      return;
    }

    setSwitchingDocroot(true);
    setZipError(null);
    setZipNotice(null);
    try {
      const res = await proxyCall('domains.zip.docroot', {
        host: editingRecord.host,
        zip_docroot: check.normalized,
        zip_spa_fallback: zipSpaFallback,
      });
      if (!res?.ok) {
        setZipError(res?.error || 'Failed to switch document root.');
        return;
      }
      const data = res.data as { domain?: ManagedDomainRecord; purged_cache_files?: number } | undefined;
      setZipNotice(
        `Switched document root to ${check.normalized ? `/${check.normalized}` : '/ (Archive Root)'} and purged ${data?.purged_cache_files ?? 0} cached file(s).`
      );
      onQuickDocrootSaved?.(data?.domain);
    } catch (err) {
      setZipError(err instanceof Error ? err.message : 'Network error switching document root.');
    } finally {
      setSwitchingDocroot(false);
    }
  }, [activeHost, editingRecord, onQuickDocrootSaved, proxyCall, zipDocroot, zipSpaFallback]);

  const filteredFolders = useMemo(() => {
    if (!inspection) return [];
    const q = folderFilter.trim().toLowerCase();
    if (!q) return inspection.folders;
    return inspection.folders.filter((f) => {
      const label = f.name || f.path.split('/').pop() || '/ (Archive Root)';
      return (
        f.path.toLowerCase().includes(q) ||
        label.toLowerCase().includes(q) ||
        f.sample_files.some((s) => s.toLowerCase().includes(q))
      );
    });
  }, [inspection, folderFilter]);

  const selectedFolderInfo: ZipFolderEntry | null = useMemo(() => {
    if (!inspection || !docrootCheck.ok) return null;
    return inspection.folders.find((f) => f.path === docrootCheck.normalized) ?? null;
  }, [inspection, docrootCheck]);

  const isDocrootChangedFromLive =
    hasExistingLiveZip &&
    !stagedInfo?.uploadId &&
    (docrootCheck.ok ? docrootCheck.normalized : zipDocroot) !== (editingRecord?.zip_docroot ?? '') ||
    (hasExistingLiveZip &&
      !stagedInfo?.uploadId &&
      zipSpaFallback !== Boolean(editingRecord?.zip_spa_fallback));

  return (
    <div className="space-y-4 border border-slate-200 rounded-lg p-4 bg-slate-50/50">
      {/* Existing Published Archive Summary (Edit Mode) */}
      {hasExistingLiveZip && editingRecord && (
        <div className="bg-white border border-slate-200 rounded-lg p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="text-xs font-semibold text-slate-900">
                Published ZIP Archive
              </div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600 tabular-nums">
                <span className="font-mono text-slate-900">
                  {editingRecord.zip_docroot ? `/${editingRecord.zip_docroot}` : '/ (Archive Root)'}
                </span>
                <span className="text-slate-300" aria-hidden="true">·</span>
                <span>{editingRecord.zip_file_count ?? 0} files</span>
                <span className="text-slate-300" aria-hidden="true">·</span>
                <span className="font-mono">{formatBytes(editingRecord.zip_size_bytes)}</span>
                {editingRecord.zip_sha256 && (
                  <>
                    <span className="text-slate-300" aria-hidden="true">·</span>
                    <span className="font-mono text-slate-500">
                      sha256 {editingRecord.zip_sha256.slice(0, 10)}
                    </span>
                  </>
                )}
                {editingRecord.zip_updated_at && (
                  <>
                    <span className="text-slate-300" aria-hidden="true">·</span>
                    <span className="text-slate-500">
                      Updated {formatShortTime(editingRecord.zip_updated_at)}
                    </span>
                  </>
                )}
              </div>
              {editingRecord.zip_source_url && (
                <div className="text-[11px] text-slate-500 font-mono truncate max-w-2xl">
                  Source ({editingRecord.zip_source_type === 'github' ? 'GitHub' : 'HTTPS URL'}):{' '}
                  {editingRecord.zip_source_url}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {editingRecord.zip_source_url && activeHost && !activeHost.readOnly && (
                <button
                  type="button"
                  disabled={Boolean(busyMessage)}
                  onClick={() => {
                    setShowReplaceSource(true);
                    setSourceTab(editingRecord.zip_source_type === 'github' ? 'github' : 'url');
                    void handleFetchRemoteUrl(
                      editingRecord.zip_source_url!,
                      '',
                      '',
                      editingRecord.zip_docroot ?? ''
                    );
                  }}
                  className="h-8 px-2.5 bg-white hover:bg-slate-100 border border-slate-300 rounded-md text-xs font-medium text-slate-800 inline-flex items-center gap-1.5 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 text-blue-600 ${busyMessage ? 'animate-spin' : ''}`} />
                  <span>Re-Sync from URL</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowReplaceSource((v) => !v)}
                className="h-8 px-2.5 bg-white hover:bg-slate-100 border border-slate-300 rounded-md text-xs font-medium text-slate-700 whitespace-nowrap shrink-0"
              >
                {showReplaceSource ? 'Hide Replace Archive' : 'Replace Archive'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Archive Source Selector (Upload / GitHub Repo / Direct ZIP URL) */}
      {showReplaceSource && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="block text-xs font-semibold text-slate-800">
                Archive Source
              </span>
              <p className="text-xs text-slate-500">
                Stored as a single private <code className="font-mono">site.zip</code> (1 inode) with automatic Tier-1 Apache cache warm-up.
              </p>
            </div>

            <div className="inline-flex flex-wrap border border-slate-300 rounded-lg overflow-hidden bg-white">
              {(
                [
                  { id: 'upload', label: 'Upload .zip', icon: Upload },
                  { id: 'samples', label: 'Starter Samples', icon: Sparkles },
                  { id: 'github', label: 'GitHub Repo', icon: GitBranch },
                  { id: 'url', label: 'Direct ZIP URL', icon: Globe },
                ] as const
              ).map((tab, idx) => {
                const Icon = tab.icon;
                const active = sourceTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setSourceTab(tab.id);
                      setZipError(null);
                    }}
                    className={`h-8 px-3 text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                      idx > 0 ? 'border-l border-slate-300' : ''
                    } ${
                      active
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Tab 1: Upload .zip */}
          {sourceTab === 'upload' && (
            <div>
              <input
                ref={fileInputRef}
                type="file"
                accept=".zip,application/zip,application/x-zip-compressed"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    void handleLocalFile(file);
                  }
                  e.target.value = '';
                }}
                className="hidden"
              />
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragActive(false);
                  const file = e.dataTransfer.files?.[0];
                  if (file) {
                    void handleLocalFile(file);
                  }
                }}
                className={`border border-dashed rounded-lg p-5 text-center transition-colors ${
                  dragActive
                    ? 'border-blue-500 bg-blue-50/70'
                    : 'border-slate-300 bg-white hover:border-slate-400'
                }`}
              >
                <FolderArchive className="w-6 h-6 text-slate-400 mx-auto mb-2" />
                <p className="text-xs font-medium text-slate-900">
                  Drop a site <code className="font-mono">.zip</code> archive here or browse from your computer
                </p>
                <p className="mt-1 text-[11px] text-slate-500 tabular-nums">
                  Max {formatBytes(maxZipBytes)} compressed · {formatBytes(maxZipUncompressedBytes)} uncompressed · {maxZipFiles.toLocaleString()} static files · Uploaded in 1.5 MB SHA-256 chunks
                </p>
                <div className="mt-3">
                  <button
                    type="button"
                    disabled={Boolean(busyMessage)}
                    onClick={() => fileInputRef.current?.click()}
                    className="h-8 px-3.5 bg-white hover:bg-slate-50 border border-slate-300 rounded-md text-xs font-medium text-slate-800 inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Choose .zip File</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Tab 2: Starter Sample Sites with Embedded Forms */}
          {sourceTab === 'samples' && (
            <SampleSiteGallery
              compact
              emailAliases={hostEmailAliases}
              capabilitiesLoaded={capabilitiesLoaded}
              busy={Boolean(busyMessage)}
              onStageSampleFile={async (file, sample) => {
                onSpaFallbackChange(sample.recommendedSpaFallback);
                await handleLocalFile(file);
              }}
            />
          )}

          {/* Tab 3: GitHub Repository URL */}
          {sourceTab === 'github' && (
            <div className="bg-white border border-slate-200 rounded-lg p-3.5 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                <div className="sm:col-span-7">
                  <label
                    htmlFor="zip-github-url"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    GitHub Repository, Tree Folder, or Release ZIP URL
                  </label>
                  <input
                    id="zip-github-url"
                    type="url"
                    value={githubUrl}
                    onChange={(e) => setGithubUrl(e.target.value)}
                    placeholder="https://github.com/owner/repo or .../tree/main/dist"
                    className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label
                    htmlFor="zip-github-branch"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Branch / Tag (optional)
                  </label>
                  <input
                    id="zip-github-branch"
                    type="text"
                    value={githubBranch}
                    onChange={(e) => setGithubBranch(e.target.value)}
                    placeholder="HEAD (auto)"
                    className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
                  />
                </div>
                <div className="sm:col-span-2">
                  <button
                    type="button"
                    disabled={Boolean(busyMessage) || !githubUrl.trim()}
                    onClick={() => void handleFetchRemoteUrl(githubUrl, githubBranch)}
                    className="w-full h-9 px-3 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-50 whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Fetch</span>
                  </button>
                </div>
              </div>

              {parsedGithubHint && (
                <div
                  className={`text-[11px] flex flex-wrap items-center gap-x-2 gap-y-1 ${
                    parsedGithubHint.ok ? 'text-slate-600' : 'text-red-700'
                  }`}
                >
                  {parsedGithubHint.ok ? (
                    <>
                      <span className="font-medium text-slate-800">Detected:</span>
                      <span className="font-mono">{parsedGithubHint.displayLabel}</span>
                      {parsedGithubHint.suggestedSubpath && (
                        <>
                          <span className="text-slate-300" aria-hidden="true">·</span>
                          <span>
                            Folder hint:{' '}
                            <code className="font-mono text-blue-700">
                              /{parsedGithubHint.suggestedSubpath}
                            </code>
                          </span>
                        </>
                      )}
                    </>
                  ) : (
                    <span>{parsedGithubHint.error}</span>
                  )}
                </div>
              )}

              <p className="text-[11px] text-slate-500">
                Supports public GitHub repositories (<code className="font-mono">github.com/owner/repo</code>), branch/subfolder links (<code className="font-mono">/tree/main/dist</code>), and release <code className="font-mono">.zip</code> assets. Downloaded directly by the PHP host over HTTPS.
              </p>
            </div>
          )}

          {/* Tab 3: Direct HTTPS ZIP URL */}
          {sourceTab === 'url' && (
            <div className="bg-white border border-slate-200 rounded-lg p-3.5 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                <div className="sm:col-span-7">
                  <label
                    htmlFor="zip-direct-url"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Direct HTTPS .zip URL
                  </label>
                  <input
                    id="zip-direct-url"
                    type="url"
                    value={directZipUrl}
                    onChange={(e) => setDirectZipUrl(e.target.value)}
                    placeholder="https://cdn.example.org/releases/site.zip"
                    className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label
                    htmlFor="zip-direct-sha"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Expected SHA-256 (optional)
                  </label>
                  <input
                    id="zip-direct-sha"
                    type="text"
                    value={directExpectedSha}
                    onChange={(e) => setDirectExpectedSha(e.target.value)}
                    placeholder="64 hex chars"
                    className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
                  />
                </div>
                <div className="sm:col-span-2">
                  <button
                    type="button"
                    disabled={Boolean(busyMessage) || !directZipUrl.trim()}
                    onClick={() => void handleFetchRemoteUrl(directZipUrl, '', directExpectedSha)}
                    className="w-full h-9 px-3 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-50 whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Fetch</span>
                  </button>
                </div>
              </div>

              {parsedDirectUrlHint && !parsedDirectUrlHint.ok && (
                <p className="text-[11px] text-red-700">{parsedDirectUrlHint.error}</p>
              )}

              <p className="text-[11px] text-slate-500">
                {allowedZipHosts.length > 0
                  ? `Host allowlist active: ${allowedZipHosts.join(', ')}.`
                  : 'Any public HTTPS host on port 443 is allowed. Private/metadata IPs are blocked and pinned per redirect hop.'}
              </p>
            </div>
          )}
        </div>
      )}

      {/* Progress & Feedback */}
      {busyMessage && (
        <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs text-slate-700">
            <span className="inline-flex items-center gap-2">
              <RefreshCw className="w-3.5 h-3.5 text-blue-600 animate-spin shrink-0" />
              <span>{busyMessage}</span>
            </span>
            {uploadProgress && (
              <span className="font-mono tabular-nums text-slate-500">
                {Math.round((uploadProgress.current / uploadProgress.total) * 100)}%
              </span>
            )}
          </div>
          {uploadProgress && (
            <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-blue-600 transition-all duration-150"
                style={{ width: `${Math.round((uploadProgress.current / uploadProgress.total) * 100)}%` }}
              />
            </div>
          )}
        </div>
      )}

      {zipError && (
        <div
          role="alert"
          className="bg-red-50 border border-red-200 rounded-lg px-3 py-2.5 text-xs text-red-800 flex items-start gap-2"
        >
          <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
          <span>{zipError}</span>
        </div>
      )}

      {zipNotice && (
        <div
          role="status"
          className="bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2.5 text-xs text-emerald-900 flex items-start gap-2"
        >
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          <span>{zipNotice}</span>
        </div>
      )}

      {/* Staged Archive Summary Strip */}
      {stagedInfo && (
        <div className="bg-white border border-slate-200 rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 tabular-nums">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
            <span className="font-medium text-slate-900 truncate max-w-xs">
              {stagedInfo.fileName || 'Staged ZIP archive'}
            </span>
            <span className="text-slate-300" aria-hidden="true">·</span>
            <span className="font-mono">{formatBytes(stagedInfo.sizeBytes)}</span>
            <span className="text-slate-300" aria-hidden="true">·</span>
            <span>{stagedInfo.servableFiles} static files</span>
            <span className="text-slate-300" aria-hidden="true">·</span>
            <span className={stagedInfo.verifiedByServer ? 'text-emerald-700 font-medium' : 'text-amber-700'}>
              {stagedInfo.verifiedByServer
                ? `Staged (${stagedInfo.uploadId})`
                : 'Local browser preview'}
            </span>
          </div>
          {stagedInfo.sha256 && (
            <span className="font-mono text-[11px] text-slate-400">
              sha256 {stagedInfo.sha256.slice(0, 12)}
            </span>
          )}
        </div>
      )}

      {/* Security Warnings (Static-Only Skip & Warn) */}
      {inspection && inspection.warnings.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2.5 text-xs text-amber-900 space-y-1">
          <div className="font-medium inline-flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
            <span>Static-Only Archive Filter Notices</span>
          </div>
          <ul className="list-disc pl-5 space-y-0.5 text-[11px] text-amber-800">
            {inspection.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Detected PapiHost Forms (.papihost/forms/*.json) */}
      {inspection && (inspection.detected_forms?.length ?? 0) > 0 && (
        <div className="bg-emerald-50/70 border border-emerald-200 rounded-lg px-3.5 py-2.5 text-xs space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-semibold text-emerald-950 inline-flex items-center gap-1.5">
              <FileJson className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span>
                Detected PapiHost Forms ({inspection.detected_forms!.length})
              </span>
            </div>
            <span className="text-[11px] font-mono text-emerald-800">
              .papihost/forms/*.json · Private backend config stays outside public/
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {inspection.detected_forms!.map((form) => (
              <div
                key={form.path}
                className="bg-white border border-emerald-200/80 rounded-md px-2.5 py-2 flex flex-col gap-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-semibold text-slate-900 truncate">
                    {form.id}
                  </span>
                  {form.valid === false ? (
                    <span className="text-[10px] font-medium text-rose-700 shrink-0">
                      Schema error
                    </span>
                  ) : (
                    <span className="text-[10px] font-medium text-emerald-700 shrink-0">
                      {form.valid === true ? 'Valid v1.0' : 'Ready'}
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-slate-600 truncate">
                  {form.title && form.title !== form.id ? form.title : form.path}
                </div>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] font-mono text-slate-500">
                  <span>{form.docroot ? `/${form.docroot}` : '/ (root)'}</span>
                  {form.actions && form.actions.length > 0 && (
                    <>
                      <span className="text-slate-300" aria-hidden="true">·</span>
                      <span>{form.actions.join(', ')}</span>
                    </>
                  )}
                </div>
                {form.errors && form.errors.length > 0 && (
                  <p className="text-[11px] text-rose-700">{form.errors[0]}</p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Document Root Folder Picker */}
      {inspection && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-3.5 py-2.5 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-slate-900">
                Select Document Root Inside Archive
              </div>
              <div className="text-[11px] text-slate-500 tabular-nums">
                {inspection.folders.length} folder(s) · {inspection.servable_files} static files ·{' '}
                {formatBytes(inspection.servable_bytes)} uncompressed
              </div>
            </div>

            {inspection.folders.length > 8 && (
              <div className="relative w-full sm:w-52">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={folderFilter}
                  onChange={(e) => setFolderFilter(e.target.value)}
                  placeholder="Filter folders..."
                  aria-label="Filter folders inside archive"
                  className="w-full h-7 pl-8 pr-2 text-xs bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
                />
              </div>
            )}
          </div>

          {/* Candidate index.html quick picks */}
          {inspection.candidate_docroots.length > 0 && (
            <div className="px-3.5 py-2 border-b border-slate-200 bg-slate-50/40 flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="text-slate-500 mr-1">Detected index.html roots:</span>
              {inspection.candidate_docroots.slice(0, 6).map((candidate) => {
                const isSelected = docrootCheck.ok && docrootCheck.normalized === candidate;
                return (
                  <button
                    key={candidate || '__root__'}
                    type="button"
                    onClick={() => onDocrootChange(candidate)}
                    className={`h-6 px-2 rounded border font-mono transition-colors ${
                      isSelected
                        ? 'bg-blue-600 border-blue-600 text-white'
                        : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {candidate ? `/${candidate}` : '/'}
                  </button>
                );
              })}
            </div>
          )}

          {/* Folder Tree List */}
          <div className="max-h-60 overflow-y-auto divide-y divide-slate-100">
            {filteredFolders.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-slate-500">
                No folders match &ldquo;{folderFilter}&rdquo;.
              </div>
            ) : (
              filteredFolders.map((folder) => {
                const isSelected = docrootCheck.ok && docrootCheck.normalized === folder.path;
                const isSuggested = inspection.suggested_docroot === folder.path;
                const hasNoFiles = folder.total_files === 0;
                const indentPx = Math.min(folder.depth, 6) * 16;

                return (
                  <button
                    key={folder.path || '__root__'}
                    type="button"
                    disabled={hasNoFiles}
                    onClick={() => onDocrootChange(folder.path)}
                    className={`w-full px-3.5 py-2 text-left flex items-center justify-between gap-3 text-xs transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
                      isSelected
                        ? 'bg-blue-50/90 text-blue-950'
                        : 'hover:bg-slate-50 text-slate-800'
                    }`}
                  >
                    <div
                      className="flex items-center gap-2 min-w-0"
                      style={{ paddingLeft: `${indentPx}px` }}
                    >
                      {isSelected ? (
                        <FolderOpen className="w-4 h-4 text-blue-600 shrink-0" />
                      ) : (
                        <Folder className="w-4 h-4 text-slate-400 shrink-0" />
                      )}
                      <span className="font-mono truncate">
                        {folder.path === ''
                          ? '/ (Archive Root)'
                          : folder.name || folder.path.split('/').pop() || folder.path}
                      </span>
                      {folder.has_index_html && (
                        <span className="text-[11px] font-medium text-emerald-700 shrink-0">
                          index.html
                        </span>
                      )}
                      {isSuggested && (
                        <span className="text-[11px] text-blue-700 font-medium shrink-0">
                          · Recommended
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2 text-[11px] text-slate-500 font-mono tabular-nums shrink-0">
                      <span>{folder.total_files} files</span>
                      <span className="text-slate-300" aria-hidden="true">·</span>
                      <span>{formatBytes(folder.total_bytes)}</span>
                      {isSelected && <Check className="w-3.5 h-3.5 text-blue-600" />}
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {selectedFolderInfo && selectedFolderInfo.sample_files.length > 0 && (
            <div className="px-3.5 py-2 border-t border-slate-200 bg-slate-50/50 text-[11px] text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-medium text-slate-700">Files in selected root:</span>
              <span className="font-mono">{selectedFolderInfo.sample_files.join(', ')}</span>
            </div>
          )}
        </div>
      )}

      {/* Manual Document Root Input + Quick Switch + SPA Fallback */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
        <div className={hasExistingLiveZip && !stagedInfo?.uploadId ? 'md:col-span-6' : 'md:col-span-7'}>
          <label
            htmlFor="domain-zip-docroot"
            className="block text-xs font-medium text-slate-700 mb-1"
          >
            Document Root Inside ZIP (empty = archive root)
          </label>
          <input
            id="domain-zip-docroot"
            type="text"
            value={zipDocroot}
            onChange={(e) => onDocrootChange(e.target.value)}
            placeholder="dist or site/public (leave empty for /)"
            className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
          />
          {!docrootCheck.ok && (
            <p className="mt-1 text-[11px] text-red-700">{docrootCheck.error}</p>
          )}
        </div>

        <div className={hasExistingLiveZip && !stagedInfo?.uploadId ? 'md:col-span-3 pb-1.5' : 'md:col-span-5 pb-1.5'}>
          <label className="inline-flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={zipSpaFallback}
              onChange={(e) => onSpaFallbackChange(e.target.checked)}
              className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
            />
            <span>SPA fallback (route unknown paths to index.html)</span>
          </label>
        </div>

        {hasExistingLiveZip && !stagedInfo?.uploadId && activeHost && !activeHost.readOnly && (
          <div className="md:col-span-3">
            <button
              type="button"
              disabled={switchingDocroot || !docrootCheck.ok || !isDocrootChangedFromLive}
              onClick={() => void handleQuickSwitchDocroot()}
              className="w-full h-9 px-3 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-medium disabled:opacity-45 whitespace-nowrap"
            >
              {switchingDocroot ? 'Switching...' : 'Switch Docroot Now'}
            </button>
          </div>
        )}
      </div>

      <p className="text-[11px] text-slate-500">
        Sibling folders outside the selected document root are strictly unreachable (404). Executables (
        <code className="font-mono">.php</code>, <code className="font-mono">.htaccess</code>,{' '}
        <code className="font-mono">.env</code>) are never served or cached.
      </p>
    </div>
  );
}
