'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ClipboardList,
  Copy,
  Eye,
  FileCode2,
  FolderArchive,
  Globe,
  Link2,
  Pencil,
  Plus,
  Power,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import {
  DEFAULT_MAX_HTML_BYTES,
  DEFAULT_MAX_ZIP_BYTES,
  DEFAULT_MAX_ZIP_FILES,
  DEFAULT_MAX_ZIP_SINGLE_FILE_BYTES,
  DEFAULT_MAX_ZIP_UNCOMPRESSED_BYTES,
  filterDomainsList,
  utf8ByteLength,
  validateDomainForm,
  validateProxyTargetUrl,
  type DomainFormInput,
  type ManagedDomainMode,
  type ProxyPathMode,
} from '@/lib/domainValidation';
import { callHostProxy } from '@/lib/client/hostProxy';
import { useHostProxy } from '@/hooks/use-host-proxy';
import type {
  HostItem,
  InstalledPluginRecord,
  ManagedDomainRecord,
  ManagedDomainsSummary,
  NavSection,
  ProxyProbeResult,
  StagedZipInfo,
} from './types';
import { formatBytes, formatShortTime } from './types';
import DomainZipPicker from './DomainZipPicker';
import DomainPluginSiteSection, {
  createEmptyPluginSiteDeployDraft,
  type PluginSiteDeployDraft,
  type PluginSiteSourceMode,
} from './DomainPluginSiteSection';

interface DomainsPanelProps {
  token: string;
  activeHost: HostItem | null;
  onNavigate: (section: NavSection) => void;
  onOpenForms?: (domainHost: string) => void;
}

const STARTER_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Welcome</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: system-ui, -apple-system, sans-serif;
      background: #f8fafc;
      color: #0f172a;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 2rem;
    }
    main {
      max-width: 38rem;
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      padding: 2.5rem;
    }
    h1 { font-size: 1.75rem; line-height: 1.2; margin-bottom: 0.75rem; }
    p { color: #475569; line-height: 1.6; }
  </style>
</head>
<body>
  <main>
    <h1>Domain is live</h1>
    <p>Served directly from a shared IONOS DocumentRoot via PapiHost Single HTML mode.</p>
  </main>
</body>
</html>
`;

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function createEmptyForm(mode: ManagedDomainMode = 'single_html'): DomainFormInput {
  return {
    host: '',
    mode,
    enabled: true,
    aliasesText: '',
    canonicalRedirect: true,
    cachePublic: true,
    cacheTtlSec:
      mode === 'zip_site' || mode === 'plugin_site'
        ? 3600
        : mode === 'single_html'
          ? 300
          : 120,
    seoAllowBots: false,
    html: '',
    proxyTargetUrl: '',
    proxyPathMode: 'passthrough',
    proxyRewriteRedirects: true,
    proxyTimeoutSec: 8,
    proxyMaxBytes: 5 * 1024 * 1024,
    zipDocroot: '',
    zipSpaFallback: false,
    zipSourceType: 'upload',
    zipSourceUrl: '',
    pluginSlug: '',
    pluginVersion: '',
    pluginMountPrefix: '/api',
    pluginDynamicFallback: false,
    pluginCacheHtml: false,
    pluginIsolatedStorage: 'per_domain',
    pluginSafeModeStaticFallback: false,
    notes: '',
  };
}

export default function DomainsPanel({
  token,
  activeHost,
  onNavigate,
  onOpenForms,
}: DomainsPanelProps) {
  const [domains, setDomains] = useState<ManagedDomainRecord[]>([]);
  const [summary, setSummary] = useState<ManagedDomainsSummary>({
    total: 0,
    enabled: 0,
    single_html: 0,
    proxy: 0,
    zip_site: 0,
    plugin_site: 0,
  });
  const [installedSiteApps, setInstalledSiteApps] = useState<InstalledPluginRecord[]>([]);
  const [maxHtmlBytes, setMaxHtmlBytes] = useState<number>(DEFAULT_MAX_HTML_BYTES);
  const [maxZipBytes, setMaxZipBytes] = useState<number>(DEFAULT_MAX_ZIP_BYTES);
  const [maxZipUncompressedBytes, setMaxZipUncompressedBytes] = useState<number>(
    DEFAULT_MAX_ZIP_UNCOMPRESSED_BYTES
  );
  const [maxZipSingleFileBytes, setMaxZipSingleFileBytes] = useState<number>(
    DEFAULT_MAX_ZIP_SINGLE_FILE_BYTES
  );
  const [maxZipFiles, setMaxZipFiles] = useState<number>(DEFAULT_MAX_ZIP_FILES);
  const [allowedZipHosts, setAllowedZipHosts] = useState<string[]>([]);
  const [managementHosts, setManagementHosts] = useState<string[]>([]);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [modeFilter, setModeFilter] = useState<'all' | ManagedDomainMode>('all');

  // Editor state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingHost, setEditingHost] = useState<string | null>(null);
  const [editingRecord, setEditingRecord] = useState<ManagedDomainRecord | null>(null);
  const [form, setForm] = useState<DomainFormInput>(() => createEmptyForm('single_html'));
  const [formErrors, setFormErrors] = useState<string[]>([]);
  const [loadingHtml, setLoadingHtml] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showHtmlPreview, setShowHtmlPreview] = useState(false);

  // ZIP Site staging state
  const [stagedZip, setStagedZip] = useState<StagedZipInfo | null>(null);

  // Plugin Site (Site App) editor state
  const [pluginSiteSourceMode, setPluginSiteSourceMode] = useState<PluginSiteSourceMode>('bind');
  const [pluginSiteDeployDraft, setPluginSiteDeployDraft] = useState<PluginSiteDeployDraft>(() =>
    createEmptyPluginSiteDeployDraft()
  );

  // Proxy probe state
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<ProxyProbeResult | null>(null);

  // Row actions
  const [busyHost, setBusyHost] = useState<string | null>(null);
  const [purgingAll, setPurgingAll] = useState(false);
  const [confirmDeleteHost, setConfirmDeleteHost] = useState<string | null>(null);
  const [copiedPayload, setCopiedPayload] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const proxyCall = useHostProxy(activeHost?.id, token, {
    missingHostMessage: 'No active PHP host selected.',
  });

  const applyDomainsListData = useCallback((data: Record<string, unknown>) => {
    const items = Array.isArray(data.domains) ? (data.domains as ManagedDomainRecord[]) : [];
    const sum = (data.summary && typeof data.summary === 'object'
      ? data.summary
      : {}) as Partial<ManagedDomainsSummary>;

    setDomains(items);
    setSummary({
      total: Number(sum.total ?? items.length),
      enabled: Number(sum.enabled ?? items.filter((d) => d.enabled).length),
      single_html: Number(
        sum.single_html ?? items.filter((d) => d.mode === 'single_html').length
      ),
      proxy: Number(sum.proxy ?? items.filter((d) => d.mode === 'proxy').length),
      zip_site: Number(sum.zip_site ?? items.filter((d) => d.mode === 'zip_site').length),
      plugin_site: Number(
        sum.plugin_site ?? items.filter((d) => d.mode === 'plugin_site').length
      ),
    });

    const htmlLimit = Number(sum.max_html_bytes ?? data.max_html_bytes ?? 0);
    if (htmlLimit > 0) setMaxHtmlBytes(htmlLimit);

    const zipLimit = Number(sum.max_zip_bytes ?? data.max_zip_bytes ?? 0);
    if (zipLimit > 0) setMaxZipBytes(zipLimit);

    const zipUncompLimit = Number(sum.max_zip_uncompressed_bytes ?? 0);
    if (zipUncompLimit > 0) setMaxZipUncompressedBytes(zipUncompLimit);

    const zipSingleLimit = Number(sum.max_zip_single_file_bytes ?? 0);
    if (zipSingleLimit > 0) setMaxZipSingleFileBytes(zipSingleLimit);

    const zipFilesLimit = Number(sum.max_zip_files ?? 0);
    if (zipFilesLimit > 0) setMaxZipFiles(zipFilesLimit);

    if (Array.isArray(sum.allowed_zip_hosts)) {
      setAllowedZipHosts(sum.allowed_zip_hosts.map(String));
    }

    const mgmtHosts = Array.isArray(sum.management_hosts)
      ? sum.management_hosts
      : Array.isArray(data.management_hosts)
        ? data.management_hosts
        : null;
    if (mgmtHosts) {
      setManagementHosts(mgmtHosts.map(String));
    }
  }, []);

  const loadDomains = useCallback(async () => {
    if (!activeHost) return;
    setLoading(true);
    setError(null);
    try {
      const res = await proxyCall('domains.list', {});
      if (!res?.ok) {
        setError(res?.error || 'Failed to load managed domains from PHP host.');
        return;
      }
      applyDomainsListData((res.data || {}) as Record<string, unknown>);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error loading domains.');
    } finally {
      setLoading(false);
    }
  }, [activeHost, applyDomainsListData, proxyCall]);

  const activeHostId = activeHost?.id || '';
  useEffect(() => {
    if (!activeHostId) return;
    let cancelled = false;
    const controller = new AbortController();

    callHostProxy({
      hostId: activeHostId,
      token,
      action: 'domains.list',
      payload: {},
      signal: controller.signal,
    })
      .then((res) => {
        if (cancelled) return;
        if (!res?.ok) {
          setError(res?.error || 'Failed to load managed domains from PHP host.');
          return;
        }
        applyDomainsListData((res.data || {}) as Record<string, unknown>);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Network error loading domains.');
        }
      });

    callHostProxy({
      hostId: activeHostId,
      token,
      action: 'plugins.list',
      payload: { status: 'all' },
      signal: controller.signal,
    })
      .then((res) => {
        if (cancelled || !res?.ok) return;
        const list = Array.isArray((res.data as { plugins?: InstalledPluginRecord[] })?.plugins)
          ? ((res.data as { plugins: InstalledPluginRecord[] }).plugins)
          : [];
        setInstalledSiteApps(list.filter((p) => Boolean(p.manifest?.site)));
      })
      .catch(() => {
        // Optional helper list; ignore errors
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [activeHostId, applyDomainsListData, token]);

  const filteredDomains = useMemo(
    () => filterDomainsList(domains, searchQuery, modeFilter),
    [domains, searchQuery, modeFilter]
  );

  const htmlBytes = useMemo(() => utf8ByteLength(form.html), [form.html]);

  const hasExistingLiveZip = Boolean(
    editingRecord &&
      editingRecord.mode === 'zip_site' &&
      editingRecord.zip_present !== false &&
      editingRecord.zip_sha256
  );

  function openCreateEditor(initialMode: ManagedDomainMode = 'single_html') {
    setEditingHost(null);
    setEditingRecord(null);
    setStagedZip(null);
    setPluginSiteSourceMode('bind');
    setPluginSiteDeployDraft(createEmptyPluginSiteDeployDraft());
    setForm(createEmptyForm(initialMode));
    setFormErrors([]);
    setProbeResult(null);
    setShowHtmlPreview(false);
    setNotice(null);
    setEditorOpen(true);
  }

  async function openEditEditor(record: ManagedDomainRecord) {
    setEditingHost(record.host);
    setEditingRecord(record);
    setStagedZip(null);
    setPluginSiteSourceMode('bind');
    setPluginSiteDeployDraft(createEmptyPluginSiteDeployDraft());
    setForm({
      host: record.host,
      mode: record.mode,
      enabled: record.enabled,
      aliasesText: record.aliases.join(', '),
      canonicalRedirect: record.canonical_redirect,
      cachePublic: record.cache_public,
      cacheTtlSec: record.cache_ttl_sec,
      seoAllowBots: record.seo_allow_bots,
      html: '',
      proxyTargetUrl: record.proxy_target_url ?? '',
      proxyPathMode: record.proxy_path_mode,
      proxyRewriteRedirects: record.proxy_rewrite_redirects,
      proxyTimeoutSec: record.proxy_timeout_sec,
      proxyMaxBytes: record.proxy_max_bytes,
      zipDocroot: record.zip_docroot ?? '',
      zipSpaFallback: Boolean(record.zip_spa_fallback),
      zipSourceType: record.zip_source_type ?? 'upload',
      zipSourceUrl: record.zip_source_url ?? '',
      pluginSlug: record.plugin_slug ?? '',
      pluginVersion: record.plugin_version ?? '',
      pluginMountPrefix: record.plugin_mount_prefix ?? '/api',
      pluginDynamicFallback: Boolean(record.plugin_dynamic_fallback),
      pluginCacheHtml: Boolean(record.plugin_cache_html),
      pluginIsolatedStorage: record.plugin_isolated_storage ?? 'per_domain',
      pluginSafeModeStaticFallback: Boolean(record.plugin_safe_mode_static_fallback),
      notes: record.notes,
    });
    setFormErrors([]);
    setProbeResult(null);
    setShowHtmlPreview(false);
    setNotice(null);
    setEditorOpen(true);

    if (record.mode === 'single_html' && activeHost) {
      setLoadingHtml(true);
      try {
        const res = await proxyCall<{ html?: string }>('domains.html.get', { host: record.host });
        const html = res.data?.html;
        if (res?.ok && typeof html === 'string') {
          setForm((prev) => ({ ...prev, html }));
        }
      } finally {
        setLoadingHtml(false);
      }
    }
  }

  function closeEditor() {
    setEditorOpen(false);
    setEditingHost(null);
    setEditingRecord(null);
    setStagedZip(null);
    setPluginSiteDeployDraft(createEmptyPluginSiteDeployDraft());
    setFormErrors([]);
    setProbeResult(null);
  }

  function handleModeSwitch(nextMode: ManagedDomainMode) {
    setForm((prev) => {
      const isDefaultTtl =
        prev.cacheTtlSec === 120 || prev.cacheTtlSec === 300 || prev.cacheTtlSec === 3600;
      return {
        ...prev,
        mode: nextMode,
        cacheTtlSec: isDefaultTtl
          ? nextMode === 'zip_site' || nextMode === 'plugin_site'
            ? 3600
            : nextMode === 'single_html'
              ? 300
              : 120
          : prev.cacheTtlSec,
      };
    });
    if (nextMode !== 'zip_site') {
      setStagedZip(null);
    }
    setFormErrors([]);
    setProbeResult(null);
  }

  async function handleHtmlFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > maxHtmlBytes) {
      setFormErrors([
        `Selected file (${formatBytes(file.size)}) exceeds the ${formatBytes(maxHtmlBytes)} Single HTML limit.`,
      ]);
      e.target.value = '';
      return;
    }
    const text = await file.text();
    setForm((prev) => ({ ...prev, html: text }));
    setFormErrors([]);
    e.target.value = '';
  }

  function buildUpsertPayload(validated: ReturnType<typeof validateDomainForm>) {
    const payload: Record<string, unknown> = {
      host: validated.normalizedHost,
      mode: form.mode,
      enabled: form.enabled,
      aliases: validated.normalizedAliases,
      canonical_redirect: form.canonicalRedirect,
      cache_public: form.cachePublic,
      cache_ttl_sec: Math.max(0, Math.round(form.cacheTtlSec)),
      seo_allow_bots: form.seoAllowBots,
      notes: form.notes.trim(),
    };

    if (form.mode === 'single_html') {
      if (form.html.length > 0 || !editingHost) {
        payload.html = form.html;
      }
    } else if (form.mode === 'proxy') {
      payload.proxy_target_url = validated.normalizedProxyUrl;
      payload.proxy_path_mode = form.proxyPathMode;
      payload.proxy_rewrite_redirects = form.proxyRewriteRedirects;
      payload.proxy_timeout_sec = Math.min(25, Math.max(1, Math.round(form.proxyTimeoutSec)));
      payload.proxy_max_bytes = form.proxyMaxBytes;
    } else if (form.mode === 'plugin_site') {
      payload.plugin_slug = validated.normalizedPluginSlug;
      if ((form.pluginVersion ?? '').trim()) {
        payload.plugin_version = (form.pluginVersion ?? '').trim();
      }
      payload.plugin_mount_prefix = validated.normalizedPluginMountPrefix;
      payload.plugin_dynamic_fallback = Boolean(form.pluginDynamicFallback);
      payload.plugin_cache_html = Boolean(form.pluginCacheHtml);
      payload.plugin_isolated_storage = form.pluginIsolatedStorage ?? 'per_domain';
      payload.plugin_safe_mode_static_fallback = Boolean(form.pluginSafeModeStaticFallback);
      payload.zip_spa_fallback = Boolean(form.zipSpaFallback);
    } else {
      payload.zip_spa_fallback = Boolean(form.zipSpaFallback);
    }

    return payload;
  }

  function buildPluginSiteBindPayload(validated: ReturnType<typeof validateDomainForm>) {
    const payload: Record<string, unknown> = {
      host: validated.normalizedHost,
      plugin_slug: validated.normalizedPluginSlug,
      mount_prefix: validated.normalizedPluginMountPrefix,
      isolated_storage: form.pluginIsolatedStorage ?? 'per_domain',
      dynamic_fallback: Boolean(form.pluginDynamicFallback),
      cache_html: Boolean(form.pluginCacheHtml),
      zip_spa_fallback: Boolean(form.zipSpaFallback),
      safe_mode_static_fallback: Boolean(form.pluginSafeModeStaticFallback),
      enabled: form.enabled,
      aliases: validated.normalizedAliases,
      canonical_redirect: form.canonicalRedirect,
      cache_public: form.cachePublic,
      cache_ttl_sec: Math.max(0, Math.round(form.cacheTtlSec)),
      seo_allow_bots: form.seoAllowBots,
      notes: form.notes.trim(),
    };
    if ((form.pluginVersion ?? '').trim()) {
      payload.plugin_version = (form.pluginVersion ?? '').trim();
    }
    return payload;
  }

  function buildPluginSiteDeployPayload(
    validated: ReturnType<typeof validateDomainForm>,
    uploadId?: string
  ) {
    const payload: Record<string, unknown> = {
      host: validated.normalizedHost,
      mount_prefix: validated.normalizedPluginMountPrefix,
      isolated_storage: form.pluginIsolatedStorage ?? 'per_domain',
      dynamic_fallback: Boolean(form.pluginDynamicFallback),
      cache_html: Boolean(form.pluginCacheHtml),
      zip_spa_fallback: Boolean(form.zipSpaFallback),
      safe_mode_static_fallback: Boolean(form.pluginSafeModeStaticFallback),
      enabled: form.enabled,
      aliases: validated.normalizedAliases,
      canonical_redirect: form.canonicalRedirect,
      cache_public: form.cachePublic,
      cache_ttl_sec: Math.max(0, Math.round(form.cacheTtlSec)),
      seo_allow_bots: form.seoAllowBots,
      notes: form.notes.trim(),
    };
    if (uploadId) {
      payload.upload_id = uploadId;
    } else if (pluginSiteDeployDraft.sourceKind === 'upload') {
      payload.upload_id = '<staged_plugin_upload_id>';
    } else if (pluginSiteDeployDraft.sourceKind === 'git') {
      payload.git_url = pluginSiteDeployDraft.remoteUrl.trim();
      if (pluginSiteDeployDraft.ref.trim()) payload.ref = pluginSiteDeployDraft.ref.trim();
      if (pluginSiteDeployDraft.subpath.trim()) {
        payload.subpath = pluginSiteDeployDraft.subpath.trim();
      }
    } else {
      payload.url = pluginSiteDeployDraft.remoteUrl.trim();
    }
    if (pluginSiteDeployDraft.sha256.trim()) {
      payload.sha256 = pluginSiteDeployDraft.sha256.trim();
    }
    if (pluginSiteDeployDraft.credentialId.trim()) {
      payload.credential_id = pluginSiteDeployDraft.credentialId.trim();
    }
    if (pluginSiteDeployDraft.signature.trim()) {
      payload.signature = pluginSiteDeployDraft.signature.trim();
    }
    if (pluginSiteDeployDraft.signatureKeyId.trim()) {
      payload.signature_key_id = pluginSiteDeployDraft.signatureKeyId.trim();
    }
    return payload;
  }

  function buildZipPublishPayload(validated: ReturnType<typeof validateDomainForm>) {
    const payload: Record<string, unknown> = {
      host: validated.normalizedHost,
      upload_id: stagedZip?.uploadId || '<staged_upload_id>',
      zip_docroot: validated.normalizedZipDocroot,
      zip_spa_fallback: Boolean(form.zipSpaFallback),
      enabled: form.enabled,
      aliases: validated.normalizedAliases,
      canonical_redirect: form.canonicalRedirect,
      cache_public: form.cachePublic,
      cache_ttl_sec: Math.max(0, Math.round(form.cacheTtlSec)),
      seo_allow_bots: form.seoAllowBots,
      notes: form.notes.trim(),
    };
    if (stagedZip?.sourceType) {
      payload.zip_source_type = stagedZip.sourceType;
    }
    if (stagedZip?.sourceUrl) {
      payload.zip_source_url = stagedZip.sourceUrl;
    }
    return payload;
  }

  async function handleSubmitDomain(e: React.FormEvent) {
    e.preventDefault();
    const hasZipArchive = Boolean(
      stagedZip?.uploadId || (!activeHost && stagedZip) || hasExistingLiveZip
    );
    const isPluginSiteDeploy = form.mode === 'plugin_site' && pluginSiteSourceMode === 'deploy';
    const validation = validateDomainForm(form, {
      maxHtmlBytes,
      requireHtml: !editingHost,
      requireZipArchive: true,
      hasZipArchive,
      requirePluginSlug: !isPluginSiteDeploy,
    });

    const extraErrors: string[] = [];
    if (isPluginSiteDeploy) {
      if (pluginSiteDeployDraft.sourceKind === 'upload') {
        if (!pluginSiteDeployDraft.zipFile) {
          extraErrors.push('Select a Site App .zip archive before deploying.');
        } else {
          if (pluginSiteDeployDraft.preflight?.error) {
            extraErrors.push(pluginSiteDeployDraft.preflight.error);
          }
          if (
            pluginSiteDeployDraft.preflight?.manifestValidation &&
            !pluginSiteDeployDraft.preflight.manifestValidation.ok
          ) {
            extraErrors.push(...pluginSiteDeployDraft.preflight.manifestValidation.errors);
          }
          if (
            pluginSiteDeployDraft.preflight?.siteAppValidation &&
            !pluginSiteDeployDraft.preflight.siteAppValidation.ok
          ) {
            extraErrors.push(...pluginSiteDeployDraft.preflight.siteAppValidation.errors);
          }
          if (pluginSiteDeployDraft.preflight?.securityScan?.blocked) {
            extraErrors.push('PHP static security scan blocked unsafe primitives in this ZIP.');
          }
        }
      } else if (!pluginSiteDeployDraft.remoteUrl.trim()) {
        extraErrors.push('Enter an HTTPS .zip or Git repository URL for the Site App.');
      }
    }

    if (!validation.ok || extraErrors.length > 0) {
      setFormErrors([...validation.errors, ...extraErrors]);
      return;
    }

    setFormErrors([]);
    if (!activeHost) {
      setNotice(
        `Configuration for ${validation.normalizedHost} passed validation. Connect a PHP host or copy the MCP payload to apply it.`
      );
      return;
    }

    if (activeHost.readOnly) {
      setFormErrors(['Active PHP host is set to Read-Only mode in this console.']);
      return;
    }

    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      if (form.mode === 'plugin_site') {
        if (pluginSiteSourceMode === 'deploy') {
          let uploadId = '';
          if (pluginSiteDeployDraft.sourceKind === 'upload' && pluginSiteDeployDraft.zipFile) {
            const buf = new Uint8Array(await pluginSiteDeployDraft.zipFile.arrayBuffer());
            const CHUNK_SIZE = 512 * 1024;
            const totalChunks = Math.max(1, Math.ceil(buf.byteLength / CHUNK_SIZE));
            for (let i = 0; i < totalChunks; i++) {
              const slice = buf.subarray(
                i * CHUNK_SIZE,
                Math.min(buf.byteLength, (i + 1) * CHUNK_SIZE)
              );
              const stageRes = await proxyCall<{ upload_id?: string }>('plugins.zip.stage', {
                upload_id: uploadId || undefined,
                chunk_index: i,
                total_chunks: totalChunks,
                chunk_base64: uint8ToBase64(slice),
              });
              if (!stageRes?.ok || !stageRes.data?.upload_id) {
                setFormErrors([stageRes?.error || 'Failed to stage Site App ZIP on PHP host.']);
                return;
              }
              uploadId = stageRes.data.upload_id;
            }
          }

          const deployPayload = buildPluginSiteDeployPayload(validation, uploadId || undefined);
          const deployRes = await proxyCall('domains.plugin_site.deploy', deployPayload);
          if (!deployRes?.ok) {
            setFormErrors([deployRes?.error || 'Failed to deploy Site App on PHP host.']);
            return;
          }
          setNotice(
            `Deployed Site App to ${validation.normalizedHost} (mount ${validation.normalizedPluginMountPrefix}) and recompiled OPcache registry.`
          );
          closeEditor();
          await loadDomains();
          return;
        }

        const bindPayload = buildPluginSiteBindPayload(validation);
        const bindRes = await proxyCall('domains.plugin_site.bind', bindPayload);
        if (!bindRes?.ok) {
          setFormErrors([bindRes?.error || 'Failed to bind Site App to domain on PHP host.']);
          return;
        }
        setNotice(
          `Bound Site App "${validation.normalizedPluginSlug}" to ${validation.normalizedHost} (${validation.normalizedPluginMountPrefix}) and recompiled OPcache registry.`
        );
        closeEditor();
        await loadDomains();
        return;
      }

      if (form.mode === 'zip_site') {
        if (stagedZip?.uploadId) {
          const pubPayload = buildZipPublishPayload(validation);
          const res = await proxyCall('domains.zip.publish', pubPayload);
          if (!res?.ok) {
            setFormErrors([res?.error || 'Failed to publish ZIP archive on PHP host.']);
            return;
          }
          const docLabel = validation.normalizedZipDocroot
            ? `/${validation.normalizedZipDocroot}`
            : '/ (Archive Root)';
          setNotice(
            `Published ZIP site for ${validation.normalizedHost} (docroot ${docLabel}) and recompiled OPcache registry.`
          );
          closeEditor();
          await loadDomains();
          return;
        }

        if (!hasExistingLiveZip) {
          setFormErrors([
            'Stage a .zip archive (Upload, GitHub Repo, or Direct HTTPS URL) before publishing.',
          ]);
          return;
        }

        // Update domain metadata on existing zip_site
        const upsertRes = await proxyCall('domains.upsert', buildUpsertPayload(validation));
        if (!upsertRes?.ok) {
          setFormErrors([upsertRes?.error || 'Failed to update ZIP domain settings.']);
          return;
        }

        const docrootChanged =
          validation.normalizedZipDocroot !== (editingRecord?.zip_docroot ?? '') ||
          Boolean(form.zipSpaFallback) !== Boolean(editingRecord?.zip_spa_fallback);

        if (docrootChanged) {
          const docRes = await proxyCall('domains.zip.docroot', {
            host: validation.normalizedHost,
            zip_docroot: validation.normalizedZipDocroot,
            zip_spa_fallback: Boolean(form.zipSpaFallback),
          });
          if (!docRes?.ok) {
            setFormErrors([docRes?.error || 'Saved metadata, but switching zip_docroot failed.']);
            return;
          }
        }

        setNotice(
          `Saved ${validation.normalizedHost} (ZIP Site) and recompiled OPcache registry.`
        );
        closeEditor();
        await loadDomains();
        return;
      }

      const payload = buildUpsertPayload(validation);
      const res = await proxyCall('domains.upsert', payload);
      if (!res?.ok) {
        setFormErrors([res?.error || 'Failed to save domain configuration on PHP host.']);
        return;
      }
      setNotice(
        `Saved ${validation.normalizedHost} (${form.mode === 'single_html' ? 'Single HTML' : 'Site Proxy'}) and recompiled OPcache registry.`
      );
      closeEditor();
      await loadDomains();
    } catch (err) {
      setFormErrors([err instanceof Error ? err.message : 'Network error saving domain.']);
    } finally {
      setSaving(false);
    }
  }

  async function handleTestProxy() {
    const check = validateProxyTargetUrl(form.proxyTargetUrl, [form.host]);
    if (!check.ok) {
      setFormErrors([check.error]);
      setProbeResult(null);
      return;
    }
    setFormErrors([]);

    if (!activeHost) {
      setNotice('URL passed client-side safety checks. Connect a PHP host to run a live upstream probe.');
      return;
    }

    setProbing(true);
    setProbeResult(null);
    try {
      const res = await proxyCall<ProxyProbeResult>('domains.test_proxy', {
        url: check.normalizedUrl,
        timeout_sec: Math.min(25, Math.max(1, Math.round(form.proxyTimeoutSec))),
      });
      if (res?.ok && res.data) {
        setProbeResult(res.data);
      } else {
        setProbeResult({
          ok: false,
          status: 0,
          url: check.normalizedUrl,
          latency_ms: 0,
          error: res?.error || 'Upstream test request failed.',
        });
      }
    } catch (err) {
      setProbeResult({
        ok: false,
        status: 0,
        url: check.normalizedUrl,
        latency_ms: 0,
        error: err instanceof Error ? err.message : 'Upstream test error.',
      });
    } finally {
      setProbing(false);
    }
  }

  async function handleCopyMcpPayload() {
    const isPluginSiteDeploy = form.mode === 'plugin_site' && pluginSiteSourceMode === 'deploy';
    const validation = validateDomainForm(form, {
      maxHtmlBytes,
      requireHtml: !editingHost,
      requireZipArchive: false,
      requirePluginSlug: !isPluginSiteDeploy,
    });
    if (!validation.ok) {
      setFormErrors(validation.errors);
      return;
    }
    setFormErrors([]);

    let mcpObject: Record<string, unknown>;
    if (form.mode === 'plugin_site') {
      if (pluginSiteSourceMode === 'deploy') {
        mcpObject = {
          tool: 'papihost_domains_plugin_site_deploy',
          arguments: buildPluginSiteDeployPayload(validation),
        };
      } else {
        mcpObject = {
          tool: 'papihost_domains_plugin_site_bind',
          arguments: buildPluginSiteBindPayload(validation),
        };
      }
    } else if (form.mode === 'zip_site') {
      if (hasExistingLiveZip && !stagedZip?.uploadId) {
        mcpObject = {
          tool: 'papihost_domains_zip_set_docroot',
          arguments: {
            host: validation.normalizedHost,
            zip_docroot: validation.normalizedZipDocroot,
            zip_spa_fallback: Boolean(form.zipSpaFallback),
          },
        };
      } else {
        mcpObject = {
          tool: 'papihost_domains_zip_publish',
          arguments: buildZipPublishPayload(validation),
        };
      }
    } else {
      mcpObject = {
        tool: 'papihost_domains_upsert',
        arguments: buildUpsertPayload(validation),
      };
    }

    const mcpBlock = JSON.stringify(mcpObject, null, 2);
    try {
      await navigator.clipboard.writeText(mcpBlock);
      setCopiedPayload(true);
      setTimeout(() => setCopiedPayload(false), 1800);
    } catch {
      setNotice('Clipboard unavailable in this browser context.');
    }
  }

  async function handleToggleEnabled(record: ManagedDomainRecord) {
    if (!activeHost || activeHost.readOnly) return;
    setBusyHost(record.host);
    setError(null);
    setNotice(null);
    try {
      const payload: Record<string, unknown> = {
        host: record.host,
        mode: record.mode,
        enabled: !record.enabled,
        aliases: record.aliases,
        canonical_redirect: record.canonical_redirect,
        cache_public: record.cache_public,
        cache_ttl_sec: record.cache_ttl_sec,
        seo_allow_bots: record.seo_allow_bots,
        proxy_target_url: record.proxy_target_url,
        proxy_path_mode: record.proxy_path_mode,
        proxy_rewrite_redirects: record.proxy_rewrite_redirects,
        proxy_timeout_sec: record.proxy_timeout_sec,
        proxy_max_bytes: record.proxy_max_bytes,
        zip_spa_fallback: Boolean(record.zip_spa_fallback),
        notes: record.notes,
      };
      if (record.mode === 'plugin_site') {
        payload.plugin_slug = record.plugin_slug;
        payload.plugin_version = record.plugin_version;
        payload.plugin_mount_prefix = record.plugin_mount_prefix ?? '/api';
        payload.plugin_dynamic_fallback = Boolean(record.plugin_dynamic_fallback);
        payload.plugin_cache_html = Boolean(record.plugin_cache_html);
        payload.plugin_isolated_storage = record.plugin_isolated_storage ?? 'per_domain';
        payload.plugin_safe_mode_static_fallback = Boolean(
          record.plugin_safe_mode_static_fallback
        );
      }
      const res = await proxyCall('domains.upsert', payload);
      if (!res?.ok) {
        setError(res?.error || `Could not update status for ${record.host}.`);
        return;
      }
      setNotice(`${record.host} is now ${!record.enabled ? 'active' : 'disabled'}.`);
      await loadDomains();
    } finally {
      setBusyHost(null);
    }
  }

  async function handleRollbackPluginSite(record: ManagedDomainRecord) {
    if (!activeHost || activeHost.readOnly || !record.plugin_previous_version) return;
    setBusyHost(record.host);
    setError(null);
    setNotice(null);
    try {
      const res = await proxyCall('domains.plugin_site.rollback', {
        host: record.host,
        target_version: record.plugin_previous_version,
      });
      if (!res?.ok) {
        setError(res?.error || `Failed to roll back ${record.host}.`);
        return;
      }
      setNotice(
        `Rolled back ${record.host} to ${record.plugin_slug}@${record.plugin_previous_version} and recompiled DomainRegistry.`
      );
      await loadDomains();
    } finally {
      setBusyHost(null);
    }
  }

  async function handlePurgeHostCache(host: string) {
    if (!activeHost || activeHost.readOnly) return;
    setBusyHost(host);
    setError(null);
    setNotice(null);
    try {
      const res = await proxyCall('domains.cache.purge', { host });
      if (!res?.ok) {
        setError(res?.error || `Cache purge failed for ${host}.`);
        return;
      }
      setNotice(`Purged cached pages for ${host}.`);
    } finally {
      setBusyHost(null);
    }
  }

  async function handlePurgeAllCache() {
    if (!activeHost || activeHost.readOnly) return;
    setPurgingAll(true);
    setError(null);
    setNotice(null);
    try {
      const res = await proxyCall('domains.cache.purge', { all: true });
      if (!res?.ok) {
        setError(res?.error || 'Failed to purge public cache.');
        return;
      }
      setNotice('Purged public page cache across all managed domains.');
    } finally {
      setPurgingAll(false);
    }
  }

  async function handleDeleteDomain(host: string) {
    if (!activeHost || activeHost.readOnly) return;
    setBusyHost(host);
    setError(null);
    setNotice(null);
    try {
      const res = await proxyCall('domains.delete', { host });
      if (!res?.ok) {
        setError(res?.error || `Failed to delete ${host}.`);
        return;
      }
      setConfirmDeleteHost(null);
      setNotice(`Removed ${host}, purged cache, and recompiled OPcache domain registry.`);
      await loadDomains();
    } finally {
      setBusyHost(null);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display text-xl font-semibold tracking-tight text-slate-900">
            Multi-Domain Routing
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Serve Single HTML pages, ZIP archive static sites, Plugin Site Apps, or hardened read-only proxies from one shared{' '}
            <code className="font-mono text-xs text-slate-800">public/index.php</code>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {activeHost && (
            <>
              <button
                type="button"
                onClick={loadDomains}
                disabled={loading}
                className="h-9 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
              <button
                type="button"
                onClick={handlePurgeAllCache}
                disabled={purgingAll || activeHost.readOnly}
                className="h-9 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
              >
                <Zap className="w-3.5 h-3.5 text-amber-600" />
                <span>{purgingAll ? 'Purging...' : 'Purge All Cache'}</span>
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => openCreateEditor('single_html')}
            disabled={Boolean(activeHost?.readOnly)}
            className="h-9 px-3.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
          >
            <Plus className="w-4 h-4" />
            <span>{activeHost ? 'Add Domain' : 'Draft & Validate Domain'}</span>
          </button>
        </div>
      </div>

      {/* Host Context & Summary Strip (Zero-pill metadata) */}
      <div className="bg-white border border-slate-200 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium text-slate-900">
            {activeHost ? activeHost.name : 'No PHP host connected'}
          </span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span className="tabular-nums">
            <strong className="font-semibold text-slate-900">{summary.total}</strong> domains
          </span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span className="tabular-nums">
            <strong className="font-semibold text-slate-900">{summary.single_html}</strong> single HTML
          </span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span className="tabular-nums">
            <strong className="font-semibold text-slate-900">{summary.proxy}</strong> site proxy
          </span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span className="tabular-nums">
            <strong className="font-semibold text-slate-900">{summary.zip_site}</strong> ZIP sites
          </span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span className="tabular-nums">
            <strong className="font-semibold text-violet-700">{summary.plugin_site ?? 0}</strong> Site Apps
          </span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span className="tabular-nums">
            <strong className="font-semibold text-emerald-700">{summary.enabled}</strong> active
          </span>
        </div>

        <div className="flex items-center gap-2 text-slate-500">
          <ShieldCheck className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <span>
            {managementHosts.length > 0
              ? `Management gate: ${managementHosts.join(', ')}`
              : 'Management gate: unrestricted (set management_hosts in config.php)'}
          </span>
        </div>
      </div>

      {/* Alerts */}
      {error && (
        <div
          role="alert"
          className="bg-red-50 border border-red-200 rounded-lg px-4 py-3 flex items-start gap-2.5 text-sm text-red-800"
        >
          <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1">{error}</div>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-red-500 hover:text-red-700 p-0.5"
            aria-label="Dismiss error"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3 flex items-start gap-2.5 text-sm text-emerald-900"
        >
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1">{notice}</div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-emerald-600 hover:text-emerald-800 p-0.5"
            aria-label="Dismiss notice"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Domain Editor Panel */}
      {editorOpen && (
        <section
          aria-label={editingHost ? `Edit domain ${editingHost}` : 'Add managed domain'}
          className="bg-white border border-slate-200 rounded-lg overflow-hidden"
        >
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3 bg-slate-50/70">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-slate-900">
                {editingHost ? `Edit ${editingHost}` : activeHost ? 'Add Managed Domain' : 'Draft & Validate Domain Configuration'}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {activeHost
                  ? 'Changes persist in SQLite and atomically recompile config/domains.cache.php.'
                  : 'Validate rules locally, preview Single HTML safely, or copy the Root Admin MCP payload.'}
              </p>
            </div>
            <button
              type="button"
              onClick={closeEditor}
              className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-200/60"
              aria-label="Close domain editor"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <form onSubmit={handleSubmitDomain} className="p-5 space-y-5">
            {formErrors.length > 0 && (
              <div
                role="alert"
                className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-800 space-y-1"
              >
                {formErrors.map((msg) => (
                  <div key={msg} className="flex items-start gap-2">
                    <AlertCircle className="w-3.5 h-3.5 text-red-600 shrink-0 mt-0.5" />
                    <span>{msg}</span>
                  </div>
                ))}
              </div>
            )}

            {/* Mode Segmented Switch */}
            <div>
              <span className="block text-xs font-medium text-slate-700 mb-1.5">Routing Mode</span>
              <div className="inline-grid grid-cols-2 sm:grid-cols-4 border border-slate-300 rounded-lg overflow-hidden bg-slate-50">
                <button
                  type="button"
                  onClick={() => handleModeSwitch('single_html')}
                  className={`h-9 px-3.5 text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                    form.mode === 'single_html'
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <FileCode2 className="w-3.5 h-3.5 shrink-0" />
                  <span>Single HTML</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleModeSwitch('proxy')}
                  className={`h-9 px-3.5 text-xs font-medium inline-flex items-center justify-center gap-1.5 border-l border-slate-300 transition-colors whitespace-nowrap ${
                    form.mode === 'proxy'
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <Link2 className="w-3.5 h-3.5 shrink-0" />
                  <span>Site Proxy</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleModeSwitch('zip_site')}
                  className={`h-9 px-3.5 text-xs font-medium inline-flex items-center justify-center gap-1.5 border-t sm:border-t-0 sm:border-l border-slate-300 transition-colors whitespace-nowrap ${
                    form.mode === 'zip_site'
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <FolderArchive className="w-3.5 h-3.5 shrink-0" />
                  <span>ZIP Site</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleModeSwitch('plugin_site')}
                  className={`h-9 px-3.5 text-xs font-medium inline-flex items-center justify-center gap-1.5 border-t sm:border-t-0 border-l border-slate-300 transition-colors whitespace-nowrap ${
                    form.mode === 'plugin_site'
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <Puzzle className="w-3.5 h-3.5 shrink-0" />
                  <span>Plugin Site</span>
                </button>
              </div>
            </div>

            {/* Hostname & Aliases */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="domain-host-input"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Primary Hostname
                </label>
                <input
                  id="domain-host-input"
                  type="text"
                  value={form.host}
                  disabled={Boolean(editingHost)}
                  onChange={(e) => setForm((prev) => ({ ...prev, host: e.target.value }))}
                  placeholder="launch.example.com"
                  className="w-full h-9 px-3 text-sm font-mono bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 disabled:bg-slate-100 disabled:text-slate-600"
                />
              </div>

              <div>
                <label
                  htmlFor="domain-aliases-input"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Aliases (optional, comma-separated)
                </label>
                <input
                  id="domain-aliases-input"
                  type="text"
                  value={form.aliasesText}
                  onChange={(e) => setForm((prev) => ({ ...prev, aliasesText: e.target.value }))}
                  placeholder="www.launch.example.com"
                  className="w-full h-9 px-3 text-sm font-mono bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
                />
              </div>
            </div>

            {/* Mode-Specific Section */}
            {form.mode === 'single_html' ? (
              <div className="space-y-3 border border-slate-200 rounded-lg p-4 bg-slate-50/50">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <label
                      htmlFor="domain-html-textarea"
                      className="text-xs font-semibold text-slate-800"
                    >
                      Single HTML Document
                    </label>
                    <p className="text-xs text-slate-500">
                      Stored outside <code className="font-mono">public/</code> and served at{' '}
                      <code className="font-mono">/</code> and <code className="font-mono">/index.html</code>.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".html,.htm,text/html"
                      onChange={handleHtmlFileUpload}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="h-8 px-2.5 bg-white hover:bg-slate-100 border border-slate-300 rounded-md text-xs font-medium text-slate-700 inline-flex items-center gap-1.5"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Upload .html</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setForm((prev) => ({ ...prev, html: STARTER_HTML }));
                        setFormErrors([]);
                      }}
                      className="h-8 px-2.5 bg-white hover:bg-slate-100 border border-slate-300 rounded-md text-xs font-medium text-slate-700 inline-flex items-center gap-1.5"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>Insert Starter</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowHtmlPreview((v) => !v)}
                      className={`h-8 px-2.5 border rounded-md text-xs font-medium inline-flex items-center gap-1.5 ${
                        showHtmlPreview
                          ? 'bg-slate-900 border-slate-900 text-white'
                          : 'bg-white hover:bg-slate-100 border-slate-300 text-slate-700'
                      }`}
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>{showHtmlPreview ? 'Hide Preview' : 'Preview'}</span>
                    </button>
                  </div>
                </div>

                {loadingHtml ? (
                  <div className="h-44 bg-white border border-slate-200 rounded-lg flex items-center justify-center text-xs text-slate-500">
                    Loading current HTML document from PHP host...
                  </div>
                ) : (
                  <div className={showHtmlPreview ? 'grid grid-cols-1 lg:grid-cols-2 gap-3' : ''}>
                    <textarea
                      id="domain-html-textarea"
                      rows={10}
                      value={form.html}
                      onChange={(e) => setForm((prev) => ({ ...prev, html: e.target.value }))}
                      placeholder="<!DOCTYPE html><html>...</html>"
                      spellCheck={false}
                      className="w-full p-3 font-mono text-xs leading-relaxed bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
                    />
                    {showHtmlPreview && (
                      <div className="border border-slate-300 rounded-lg overflow-hidden bg-white flex flex-col">
                        <div className="px-3 py-1.5 border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-600 flex items-center justify-between">
                          <span>Sandboxed Preview (scripts disabled)</span>
                          <span className="font-mono text-slate-400">sandbox=&quot;&quot;</span>
                        </div>
                        <iframe
                          title="Single HTML sandbox preview"
                          sandbox=""
                          srcDoc={form.html || '<p style="font-family:sans-serif;padding:16px;color:#64748b">Empty HTML document</p>'}
                          className="w-full flex-1 min-h-[220px] bg-white"
                        />
                      </div>
                    )}
                  </div>
                )}

                <div className="flex items-center justify-between text-xs text-slate-500 tabular-nums">
                  <span>
                    {editingHost && form.html.length === 0
                      ? 'Leave empty while editing to keep the existing HTML file unchanged.'
                      : 'UTF-8 encoded HTML written atomically to storage/domains/<host>/index.html.'}
                  </span>
                  <span
                    className={`font-mono ${
                      htmlBytes > maxHtmlBytes ? 'text-red-600 font-semibold' : 'text-slate-700'
                    }`}
                  >
                    {formatBytes(htmlBytes)} / {formatBytes(maxHtmlBytes)}
                  </span>
                </div>
              </div>
            ) : form.mode === 'proxy' ? (
              <div className="space-y-4 border border-slate-200 rounded-lg p-4 bg-slate-50/50">
                <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-end">
                  <div className="flex-1 min-w-0">
                    <label
                      htmlFor="domain-proxy-url"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      Upstream Target URL (read-only GET/HEAD)
                    </label>
                    <input
                      id="domain-proxy-url"
                      type="url"
                      value={form.proxyTargetUrl}
                      onChange={(e) => setForm((prev) => ({ ...prev, proxyTargetUrl: e.target.value }))}
                      placeholder="https://docs.example.org"
                      className="w-full h-9 px-3 text-sm font-mono bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleTestProxy}
                    disabled={probing}
                    className="h-9 px-3.5 bg-white hover:bg-slate-100 border border-slate-300 rounded-lg text-xs font-medium text-slate-800 inline-flex items-center justify-center gap-1.5 shrink-0 disabled:opacity-50"
                  >
                    <Globe className="w-3.5 h-3.5 text-blue-600" />
                    <span>{probing ? 'Testing...' : 'Test Upstream'}</span>
                  </button>
                </div>

                {probeResult && (
                  <div
                    className={`rounded-lg border px-3 py-2.5 text-xs flex flex-wrap items-center gap-x-3 gap-y-1 ${
                      probeResult.ok
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : 'bg-red-50 border-red-200 text-red-800'
                    }`}
                  >
                    <span className="font-semibold">
                      {probeResult.ok ? `HTTP ${probeResult.status}` : 'Probe failed'}
                    </span>
                    {probeResult.resolved_ip && (
                      <span className="font-mono">IP: {probeResult.resolved_ip}</span>
                    )}
                    {probeResult.content_type && (
                      <span className="font-mono">{probeResult.content_type}</span>
                    )}
                    <span className="font-mono tabular-nums">{probeResult.latency_ms} ms</span>
                    {probeResult.location && (
                      <span className="font-mono truncate max-w-full">
                        Location: {probeResult.location}
                      </span>
                    )}
                    {probeResult.error && <span>{probeResult.error}</span>}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label
                      htmlFor="domain-proxy-path-mode"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      Path Forwarding
                    </label>
                    <select
                      id="domain-proxy-path-mode"
                      value={form.proxyPathMode}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          proxyPathMode: e.target.value as ProxyPathMode,
                        }))
                      }
                      className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                    >
                      <option value="passthrough">Passthrough (all paths &amp; query)</option>
                      <option value="root_only">Root only (map all to target URL)</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="domain-proxy-timeout"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      Timeout (seconds, 1–25)
                    </label>
                    <input
                      id="domain-proxy-timeout"
                      type="number"
                      min={1}
                      max={25}
                      value={form.proxyTimeoutSec}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          proxyTimeoutSec: Number(e.target.value || 8),
                        }))
                      }
                      className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                    />
                  </div>

                  <div className="flex items-end pb-1.5">
                    <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={form.proxyRewriteRedirects}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            proxyRewriteRedirects: e.target.checked,
                          }))
                        }
                        className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                      />
                      <span>Rewrite upstream Location redirects</span>
                    </label>
                  </div>
                </div>

                <p className="text-xs text-slate-500">
                  Private/loopback/metadata IPs are blocked at DNS resolution and pinned via cURL.
                  Upstream cookies and hop-by-hop headers are stripped automatically.
                </p>
              </div>
            ) : form.mode === 'plugin_site' ? (
              <DomainPluginSiteSection
                form={form}
                editingRecord={editingRecord}
                installedSiteApps={installedSiteApps}
                sourceMode={pluginSiteSourceMode}
                deployDraft={pluginSiteDeployDraft}
                onSourceModeChange={(nextSource) => {
                  setPluginSiteSourceMode(nextSource);
                  setFormErrors([]);
                }}
                onFormPatch={(patch) => setForm((prev) => ({ ...prev, ...patch }))}
                onDeployDraftChange={setPluginSiteDeployDraft}
              />
            ) : (
              <DomainZipPicker
                key={editingRecord?.host ?? 'new-zip-domain'}
                activeHost={activeHost}
                editingRecord={editingRecord}
                primaryHost={form.host}
                aliasesText={form.aliasesText}
                zipDocroot={form.zipDocroot ?? ''}
                zipSpaFallback={Boolean(form.zipSpaFallback)}
                maxZipBytes={maxZipBytes}
                maxZipUncompressedBytes={maxZipUncompressedBytes}
                maxZipSingleFileBytes={maxZipSingleFileBytes}
                maxZipFiles={maxZipFiles}
                allowedZipHosts={allowedZipHosts}
                proxyCall={proxyCall}
                onDocrootChange={(nextDocroot) =>
                  setForm((prev) => ({ ...prev, zipDocroot: nextDocroot }))
                }
                onSpaFallbackChange={(enabled) =>
                  setForm((prev) => ({ ...prev, zipSpaFallback: enabled }))
                }
                onStagedChange={setStagedZip}
                onQuickDocrootSaved={(updated) => {
                  if (updated) {
                    setEditingRecord(updated);
                  }
                  void loadDomains();
                }}
              />
            )}

            {/* Shared Cache, Redirect, SEO & Notes Settings */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-1">
              <div>
                <label
                  htmlFor="domain-cache-ttl"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Public Cache TTL (seconds)
                </label>
                <input
                  id="domain-cache-ttl"
                  type="number"
                  min={0}
                  max={2592000}
                  value={form.cacheTtlSec}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, cacheTtlSec: Number(e.target.value || 0) }))
                  }
                  className="w-full h-9 px-3 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                />
              </div>

              <div className="md:col-span-2">
                <label
                  htmlFor="domain-notes-input"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Internal Notes (optional)
                </label>
                <input
                  id="domain-notes-input"
                  type="text"
                  value={form.notes}
                  onChange={(e) => setForm((prev) => ({ ...prev, notes: e.target.value }))}
                  placeholder="Campaign landing page or docs mirror"
                  className="w-full h-9 px-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-6 gap-y-2.5 text-xs text-slate-700">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.enabled}
                  onChange={(e) => setForm((prev) => ({ ...prev, enabled: e.target.checked }))}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                />
                <span>Enabled (route live traffic)</span>
              </label>

              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.canonicalRedirect}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, canonicalRedirect: e.target.checked }))
                  }
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                />
                <span>301 redirect aliases to primary host</span>
              </label>

              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.cachePublic}
                  onChange={(e) => setForm((prev) => ({ ...prev, cachePublic: e.target.checked }))}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                />
                <span>Enable PublicPageCache acceleration</span>
              </label>

              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.seoAllowBots}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, seoAllowBots: e.target.checked }))
                  }
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                />
                <span>Allow search engine indexing</span>
              </label>
            </div>

            {/* Footer Actions */}
            <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={handleCopyMcpPayload}
                className="h-9 px-3 bg-white hover:bg-slate-50 border border-slate-300 rounded-lg text-xs font-medium text-slate-700 inline-flex items-center gap-1.5"
              >
                {copiedPayload ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                ) : (
                  <Copy className="w-3.5 h-3.5 text-slate-500" />
                )}
                <span>{copiedPayload ? 'Copied MCP Payload' : 'Copy MCP JSON'}</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={closeEditor}
                  className="h-9 px-3.5 bg-white hover:bg-slate-50 border border-slate-300 rounded-lg text-xs font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="h-9 px-4 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  <span>
                    {saving
                      ? form.mode === 'zip_site' && stagedZip?.uploadId
                        ? 'Publishing ZIP...'
                        : form.mode === 'plugin_site' && pluginSiteSourceMode === 'deploy'
                          ? 'Deploying Site App...'
                          : 'Saving...'
                      : activeHost
                        ? form.mode === 'zip_site' && stagedZip?.uploadId
                          ? 'Publish ZIP Site'
                          : form.mode === 'plugin_site'
                            ? pluginSiteSourceMode === 'deploy'
                              ? 'Deploy Site App'
                              : 'Bind Site App'
                            : editingHost
                              ? 'Save Domain'
                              : 'Create Domain'
                        : 'Validate Configuration'}
                  </span>
                </button>
              </div>
            </div>
          </form>
        </section>
      )}

      {/* Main Domain List or Connect Host Empty State */}
      {!activeHost ? (
        <div className="bg-white border border-slate-200 rounded-lg p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-slate-900">Connect an IONOS PHP Host</h2>
            <p className="text-xs text-slate-600 max-w-xl">
              Add your deployed PapiHost PHP agent in <strong className="font-medium text-slate-800">PHP Hosts</strong> to
              list live domains, publish Single HTML pages, probe proxy targets, and purge per-domain cache. You can also
              use <strong className="font-medium text-slate-800">Draft &amp; Validate Domain</strong> above to prepare and
              verify routing rules now.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('hosts')}
            className="h-9 px-4 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 shrink-0"
          >
            <Server className="w-3.5 h-3.5" />
            <span>Open PHP Hosts</span>
          </button>
        </div>
      ) : (
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {/* Toolbar */}
          <div className="px-4 py-3 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-sm">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by hostname, alias, plugin slug, docroot, or URL..."
                aria-label="Filter managed domains"
                className="w-full h-9 pl-9 pr-3 text-xs bg-slate-50 border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-blue-600"
              />
            </div>

            <div className="inline-flex flex-wrap border border-slate-300 rounded-lg overflow-hidden bg-slate-50 self-start sm:self-auto">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'single_html', label: 'Single HTML' },
                  { id: 'proxy', label: 'Site Proxy' },
                  { id: 'zip_site', label: 'ZIP Site' },
                  { id: 'plugin_site', label: 'Plugin Site' },
                ] as const
              ).map((tab, idx) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setModeFilter(tab.id)}
                  className={`h-8 px-3 text-xs font-medium transition-colors whitespace-nowrap ${
                    idx > 0 ? 'border-l border-slate-300' : ''
                  } ${
                    modeFilter === tab.id
                      ? 'bg-white text-slate-900'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {/* Data Table */}
          {loading && domains.length === 0 ? (
            <div className="px-4 py-12 text-center text-xs text-slate-500">
              Loading managed domains from {activeHost.name}...
            </div>
          ) : filteredDomains.length === 0 ? (
            <div className="px-4 py-12 text-center space-y-2">
              <p className="text-sm font-medium text-slate-900">
                {domains.length === 0 ? 'No managed domains configured yet' : 'No domains match this filter'}
              </p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                {domains.length === 0
                  ? 'Create your first domain in Single HTML, ZIP Site, Plugin Site App, or Site Proxy mode. All domains share the same IONOS DocumentRoot.'
                  : 'Try clearing the search term or switching the mode filter.'}
              </p>
              {domains.length === 0 && !activeHost.readOnly && (
                <div className="pt-2 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => openCreateEditor('single_html')}
                    className="h-8 px-3 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg"
                  >
                    New Single HTML Domain
                  </button>
                  <button
                    type="button"
                    onClick={() => openCreateEditor('zip_site')}
                    className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg"
                  >
                    New ZIP Site
                  </button>
                  <button
                    type="button"
                    onClick={() => openCreateEditor('plugin_site')}
                    className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg"
                  >
                    New Plugin Site
                  </button>
                  <button
                    type="button"
                    onClick={() => openCreateEditor('proxy')}
                    className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg"
                  >
                    New Site Proxy
                  </button>
                </div>
              )}
            </div>
          ) : (
            <>
              {/* Mobile Stacked List (< md) */}
              <div className="md:hidden divide-y divide-slate-200">
                {filteredDomains.map((record) => {
                  const isBusy = busyHost === record.host;
                  const confirmingDelete = confirmDeleteHost === record.host;

                  return (
                    <div key={record.host} className="p-4 space-y-2.5 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-mono font-medium text-slate-900 break-all">
                            {record.host}
                          </div>
                          {record.aliases.length > 0 && (
                            <div className="mt-0.5 text-[11px] text-slate-500 font-mono break-all">
                              {record.aliases.join(', ')}
                              {record.canonical_redirect ? ' (301)' : ''}
                            </div>
                          )}
                        </div>
                        <span
                          className={`font-medium shrink-0 ${
                            record.enabled ? 'text-emerald-700' : 'text-slate-500'
                          }`}
                        >
                          {record.enabled ? 'Active' : 'Disabled'}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-600">
                        <span className="inline-flex items-center gap-1 font-medium text-slate-800">
                          {record.mode === 'single_html' ? (
                            <>
                              <FileCode2 className="w-3.5 h-3.5 text-blue-600" />
                              <span>Single HTML</span>
                            </>
                          ) : record.mode === 'zip_site' ? (
                            <>
                              <FolderArchive className="w-3.5 h-3.5 text-teal-600" />
                              <span>ZIP Site</span>
                            </>
                          ) : record.mode === 'plugin_site' ? (
                            <>
                              <Puzzle className="w-3.5 h-3.5 text-violet-600" />
                              <span>Plugin Site</span>
                            </>
                          ) : (
                            <>
                              <Link2 className="w-3.5 h-3.5 text-indigo-600" />
                              <span>Site Proxy</span>
                            </>
                          )}
                        </span>
                        <span className="text-slate-300" aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums break-all">
                          {record.mode === 'single_html'
                            ? formatBytes(record.html_size_bytes ?? record.html_bytes)
                            : record.mode === 'zip_site'
                              ? `${record.zip_docroot ? `/${record.zip_docroot}` : '/'} · ${record.zip_file_count ?? 0} files · ${formatBytes(record.zip_size_bytes)}`
                              : record.mode === 'plugin_site'
                                ? `${record.plugin_slug || '—'}@${record.plugin_version || 'active'} · ${record.plugin_mount_prefix || '/api'} · ${record.plugin_isolated_storage || 'per_domain'}`
                                : record.proxy_target_url || '—'}
                        </span>
                        {record.mode === 'zip_site' && record.zip_source_type && (
                          <>
                            <span className="text-slate-300" aria-hidden="true">·</span>
                            <span>
                              {record.zip_source_type === 'github'
                                ? 'GitHub'
                                : record.zip_source_type === 'url'
                                  ? 'HTTPS URL'
                                  : 'Upload'}
                            </span>
                          </>
                        )}
                        <span className="text-slate-300" aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          {record.cache_public ? `Cache ${record.cache_ttl_sec}s` : 'Cache off'}
                        </span>
                        <span className="text-slate-300" aria-hidden="true">·</span>
                        <span>{record.seo_allow_bots ? 'Bots allowed' : 'Noindex'}</span>
                      </div>

                      {record.notes && (
                        <p className="text-[11px] text-slate-500">{record.notes}</p>
                      )}

                      <div className="pt-1 flex flex-wrap items-center gap-1.5">
                        {confirmingDelete ? (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleDeleteDomain(record.host)}
                              className="h-8 px-2.5 bg-red-600 hover:bg-red-700 text-white rounded text-[11px] font-medium disabled:opacity-50"
                            >
                              Confirm Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteHost(null)}
                              className="h-8 px-2.5 bg-white border border-slate-300 text-slate-700 rounded text-[11px] font-medium"
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => openEditEditor(record)}
                              className="h-8 px-2.5 bg-white hover:bg-slate-100 border border-slate-300 rounded text-slate-700 inline-flex items-center gap-1"
                            >
                              <Pencil className="w-3 h-3" />
                              <span>Edit</span>
                            </button>
                            {record.mode === 'plugin_site' && record.plugin_previous_version && (
                              <button
                                type="button"
                                disabled={isBusy || activeHost.readOnly}
                                onClick={() => handleRollbackPluginSite(record)}
                                className="h-8 px-2.5 bg-white hover:bg-amber-50 border border-amber-300 rounded text-amber-800 inline-flex items-center gap-1 disabled:opacity-50"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>Rollback ({record.plugin_previous_version})</span>
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                onOpenForms ? onOpenForms(record.host) : onNavigate('forms')
                              }
                              className="h-8 px-2.5 bg-white hover:bg-blue-50 border border-slate-300 hover:border-blue-300 rounded text-blue-700 inline-flex items-center gap-1"
                            >
                              <ClipboardList className="w-3 h-3" />
                              <span>Forms</span>
                            </button>
                            <button
                              type="button"
                              disabled={isBusy || activeHost.readOnly}
                              onClick={() => handlePurgeHostCache(record.host)}
                              className="h-8 px-2.5 bg-white hover:bg-slate-100 border border-slate-300 rounded text-slate-700 inline-flex items-center gap-1 disabled:opacity-50"
                            >
                              <Zap className="w-3 h-3 text-amber-600" />
                              <span>Purge</span>
                            </button>
                            <button
                              type="button"
                              disabled={isBusy || activeHost.readOnly}
                              onClick={() => handleToggleEnabled(record)}
                              className="h-8 px-2.5 bg-white hover:bg-slate-100 border border-slate-300 rounded text-slate-700 inline-flex items-center gap-1 disabled:opacity-50"
                            >
                              <Power
                                className={`w-3 h-3 ${
                                  record.enabled ? 'text-emerald-600' : 'text-slate-400'
                                }`}
                              />
                              <span>{record.enabled ? 'Disable' : 'Enable'}</span>
                            </button>
                            <button
                              type="button"
                              disabled={isBusy || activeHost.readOnly}
                              onClick={() => setConfirmDeleteHost(record.host)}
                              className="h-8 px-2.5 bg-white hover:bg-red-50 border border-slate-300 hover:border-red-300 rounded text-red-600 inline-flex items-center gap-1 disabled:opacity-50"
                            >
                              <Trash2 className="w-3 h-3" />
                              <span>Delete</span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Desktop Data Table (>= md) */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      <th className="py-2.5 px-4">Hostname &amp; Aliases</th>
                      <th className="py-2.5 px-3">Mode</th>
                      <th className="py-2.5 px-3">Target / Size</th>
                      <th className="py-2.5 px-3">Cache &amp; SEO</th>
                      <th className="py-2.5 px-3">Status</th>
                      <th className="py-2.5 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-xs">
                    {filteredDomains.map((record) => {
                      const isBusy = busyHost === record.host;
                      const confirmingDelete = confirmDeleteHost === record.host;

                      return (
                        <tr key={record.host} className="hover:bg-slate-50/70 transition-colors">
                          <td className="py-3 px-4 align-top">
                            <div className="font-mono font-medium text-slate-900">{record.host}</div>
                            {record.aliases.length > 0 && (
                              <div className="mt-0.5 text-[11px] text-slate-500 font-mono">
                                {record.aliases.join(', ')}
                                {record.canonical_redirect ? ' (301)' : ''}
                              </div>
                            )}
                            {record.notes && (
                              <div className="mt-0.5 text-[11px] text-slate-500 truncate max-w-xs">
                                {record.notes}
                              </div>
                            )}
                          </td>

                          <td className="py-3 px-3 align-top whitespace-nowrap">
                            <span className="inline-flex items-center gap-1.5 font-medium text-slate-800">
                              {record.mode === 'single_html' ? (
                                <>
                                  <FileCode2 className="w-3.5 h-3.5 text-blue-600" />
                                  <span>Single HTML</span>
                                </>
                              ) : record.mode === 'zip_site' ? (
                                <>
                                  <FolderArchive className="w-3.5 h-3.5 text-teal-600" />
                                  <span>ZIP Site</span>
                                </>
                              ) : record.mode === 'plugin_site' ? (
                                <>
                                  <Puzzle className="w-3.5 h-3.5 text-violet-600" />
                                  <span>Plugin Site</span>
                                </>
                              ) : (
                                <>
                                  <Link2 className="w-3.5 h-3.5 text-indigo-600" />
                                  <span>Site Proxy</span>
                                </>
                              )}
                            </span>
                          </td>

                          <td className="py-3 px-3 align-top">
                            {record.mode === 'single_html' ? (
                              <div className="font-mono tabular-nums text-slate-700">
                                {formatBytes(record.html_size_bytes ?? record.html_bytes)}
                              </div>
                            ) : record.mode === 'zip_site' ? (
                              <div className="space-y-0.5">
                                <div
                                  className="font-mono text-slate-800 truncate max-w-[240px]"
                                  title={record.zip_docroot ? `/${record.zip_docroot}` : '/ (Archive Root)'}
                                >
                                  {record.zip_docroot ? `/${record.zip_docroot}` : '/ (Archive Root)'}
                                </div>
                                <div className="text-[11px] text-slate-500 tabular-nums">
                                  {record.zip_file_count ?? 0} files · {formatBytes(record.zip_size_bytes)} ·{' '}
                                  {record.zip_source_type === 'github'
                                    ? 'GitHub'
                                    : record.zip_source_type === 'url'
                                      ? 'HTTPS URL'
                                      : 'Upload'}
                                  {record.zip_spa_fallback ? ' · SPA' : ''}
                                </div>
                              </div>
                            ) : record.mode === 'plugin_site' ? (
                              <div className="space-y-0.5">
                                <div
                                  className="font-mono text-slate-800 truncate max-w-[240px]"
                                  title={`${record.plugin_slug || '—'}@${record.plugin_version || 'active'}`}
                                >
                                  {record.plugin_slug || '—'}@{record.plugin_version || 'active'}
                                </div>
                                <div className="text-[11px] text-slate-500 font-mono">
                                  {record.plugin_mount_prefix || '/api'} ·{' '}
                                  {record.plugin_isolated_storage || 'per_domain'}
                                  {record.plugin_dynamic_fallback ? ' · SSR' : ''}
                                </div>
                              </div>
                            ) : (
                              <div className="font-mono text-slate-700 truncate max-w-[240px]" title={record.proxy_target_url || ''}>
                                {record.proxy_target_url || '—'}
                              </div>
                            )}
                            <div className="mt-0.5 text-[11px] text-slate-400">
                              Updated {formatShortTime(record.updated_at)}
                            </div>
                          </td>

                          <td className="py-3 px-3 align-top whitespace-nowrap text-slate-600 tabular-nums">
                            <div>
                              {record.cache_public ? `Cache ${record.cache_ttl_sec}s` : 'Cache off'}
                            </div>
                            <div className="mt-0.5 text-[11px] text-slate-500">
                              {record.seo_allow_bots ? 'Bots allowed' : 'Noindex'}
                            </div>
                          </td>

                          <td className="py-3 px-3 align-top whitespace-nowrap">
                            <span
                              className={`font-medium ${
                                record.enabled ? 'text-emerald-700' : 'text-slate-500'
                              }`}
                            >
                              {record.enabled ? 'Active' : 'Disabled'}
                            </span>
                          </td>

                          <td className="py-3 px-4 align-top text-right whitespace-nowrap">
                            {confirmingDelete ? (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleDeleteDomain(record.host)}
                                  className="h-7 px-2.5 bg-red-600 hover:bg-red-700 text-white rounded text-[11px] font-medium disabled:opacity-50"
                                >
                                  Confirm Delete
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteHost(null)}
                                  className="h-7 px-2 bg-white border border-slate-300 text-slate-700 rounded text-[11px] font-medium"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => openEditEditor(record)}
                                  className="h-7 px-2 bg-white hover:bg-slate-100 border border-slate-300 rounded text-slate-700 inline-flex items-center gap-1"
                                  title={`Edit ${record.host}`}
                                >
                                  <Pencil className="w-3 h-3" />
                                  <span>Edit</span>
                                </button>
                                {record.mode === 'plugin_site' && record.plugin_previous_version && (
                                  <button
                                    type="button"
                                    disabled={isBusy || activeHost.readOnly}
                                    onClick={() => handleRollbackPluginSite(record)}
                                    className="h-7 px-2 bg-white hover:bg-amber-50 border border-amber-300 rounded text-amber-800 inline-flex items-center gap-1 disabled:opacity-50"
                                    title={`Rollback ${record.host} to ${record.plugin_previous_version}`}
                                  >
                                    <RotateCcw className="w-3 h-3" />
                                    <span>Rollback</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    onOpenForms ? onOpenForms(record.host) : onNavigate('forms')
                                  }
                                  className="h-7 px-2 bg-white hover:bg-blue-50 border border-slate-300 hover:border-blue-300 rounded text-blue-700 inline-flex items-center gap-1"
                                  title={`Manage forms for ${record.host}`}
                                >
                                  <ClipboardList className="w-3 h-3" />
                                  <span>Forms</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy || activeHost.readOnly}
                                  onClick={() => handlePurgeHostCache(record.host)}
                                  className="h-7 px-2 bg-white hover:bg-slate-100 border border-slate-300 rounded text-slate-700 inline-flex items-center disabled:opacity-50"
                                  title={`Purge cache for ${record.host}`}
                                  aria-label={`Purge cache for ${record.host}`}
                                >
                                  <Zap className="w-3 h-3 text-amber-600" />
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy || activeHost.readOnly}
                                  onClick={() => handleToggleEnabled(record)}
                                  className="h-7 px-2 bg-white hover:bg-slate-100 border border-slate-300 rounded text-slate-700 inline-flex items-center disabled:opacity-50"
                                  title={record.enabled ? `Disable ${record.host}` : `Enable ${record.host}`}
                                  aria-label={record.enabled ? `Disable ${record.host}` : `Enable ${record.host}`}
                                >
                                  <Power
                                    className={`w-3 h-3 ${
                                      record.enabled ? 'text-emerald-600' : 'text-slate-400'
                                    }`}
                                  />
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy || activeHost.readOnly}
                                  onClick={() => setConfirmDeleteHost(record.host)}
                                  className="h-7 px-2 bg-white hover:bg-red-50 border border-slate-300 hover:border-red-300 rounded text-red-600 inline-flex items-center disabled:opacity-50"
                                  title={`Delete ${record.host}`}
                                  aria-label={`Delete ${record.host}`}
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      )}

      {/* IONOS Shared Hosting Setup Checklist */}
      <section className="bg-white border border-slate-200 rounded-lg p-5">
        <h2 className="text-sm font-semibold text-slate-900">
          IONOS Shared Hosting Checklist
        </h2>
        <ol className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs text-slate-600">
          <li className="border border-slate-200 rounded-lg p-3.5 bg-slate-50/50 space-y-1">
            <div className="font-semibold text-slate-900">1. Point Domains to public/</div>
            <p>
              In the IONOS Domain Center, assign every managed domain and alias to the exact same{' '}
              <code className="font-mono text-slate-800">public/</code> webspace folder.
            </p>
          </li>
          <li className="border border-slate-200 rounded-lg p-3.5 bg-slate-50/50 space-y-1">
            <div className="font-semibold text-slate-900">2. Enable Per-Domain SSL</div>
            <p>
              Activate an IONOS SSL certificate on each primary domain and alias so HTTPS terminates
              cleanly before requests reach <code className="font-mono text-slate-800">index.php</code>.
            </p>
          </li>
          <li className="border border-slate-200 rounded-lg p-3.5 bg-slate-50/50 space-y-1">
            <div className="font-semibold text-slate-900">3. Lock management_hosts</div>
            <p>
              Set <code className="font-mono text-slate-800">&apos;management_hosts&apos; =&gt; [&apos;control.example.com&apos;]</code>{' '}
              in <code className="font-mono text-slate-800">config/config.php</code> so{' '}
              <code className="font-mono text-slate-800">/api</code> and <code className="font-mono text-slate-800">/mcp</code>{' '}
              return 404 on customer domains.
            </p>
          </li>
        </ol>
      </section>
    </div>
  );
}
