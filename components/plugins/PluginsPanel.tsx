'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import JSZip from 'jszip';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Code2,
  Download,
  ExternalLink,
  Eye,
  FileArchive,
  FolderGit2,
  Globe,
  History,
  KeyRound,
  Layers,
  PackageSearch,
  Play,
  Power,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import {
  resolveRemotePluginUrl,
  scanPhpPluginFiles,
  SITE_APP_STARTER_MANIFEST,
  STARTER_PLUGIN_MANIFEST,
  validatePluginManifest,
  validateSiteAppArchiveFiles,
  type ManifestValidationResult,
  type PhpSecurityScanResult,
  type SiteAppArchiveValidationResult,
} from '@/lib/pluginManifest';
import {
  isUpdateAvailable,
  validateEd25519KeyOrSignatureFormat,
  type PluginRegistryEntry,
  type PluginRegistryFeed,
} from '@/lib/pluginRegistry';
import type {
  ExamplePluginItem,
  HostItem,
  InstalledPluginRecord,
  NavSection,
  PluginCapabilitiesInfo,
  PluginEventRecord,
  PluginMcpToolInfo,
} from '@/components/papihost/types';
import { formatShortTime } from '@/components/papihost/types';
import { ECOSYSTEM_SHOWCASES } from '@/lib/ecosystemShowcases';
import EcosystemShowcasePanel from './EcosystemShowcasePanel';

interface PluginsPanelProps {
  token: string;
  activeHost: HostItem | null;
  onNavigate: (section: NavSection) => void;
  initialTab?: string;
  onTabChange?: (tab: SubTab) => void;
}

type SubTab = 'installed' | 'install' | 'registry' | 'ecosystems' | 'examples' | 'validator';
type InstallMode = 'upload' | 'url' | 'git';

const PLUGIN_SUB_TABS: readonly SubTab[] = [
  'installed',
  'install',
  'registry',
  'ecosystems',
  'examples',
  'validator',
];

function normalizePluginSubTab(tab?: string): SubTab {
  return tab && PLUGIN_SUB_TABS.includes(tab as SubTab) ? (tab as SubTab) : 'installed';
}

const STARTER_PHP_CODE = `<?php
declare(strict_types=1);

use PapiHost\\Plugins\\PluginContext;

return static function (PluginContext $ctx): void {
    $ctx->on('http.response_headers', static function (array $headers, array $req, PluginContext $c): array {
        $val = trim((string) $c->getSetting('header_value', 'hello-from-plugin'));
        if ($val !== '') {
            $headers['X-PapiHost-Plugin'] = $val;
        }
        return $headers;
    });

    $ctx->registerMcpTool(
        'plugin_hello_headers_status',
        'Inspect the active custom header value configured for Hello Headers.',
        ['type' => 'object', 'properties' => new \\stdClass()],
        static function (array $args, PluginContext $c): array {
            return [
                'plugin' => $c->slug(),
                'header_value' => (string) $c->getSetting('header_value', 'hello-from-plugin'),
            ];
        },
        true
    );
};
`;

const UNSAFE_SAMPLE_PHP = `<?php
declare(strict_types=1);

use PapiHost\\Plugins\\PluginContext;

return static function (PluginContext $ctx): void {
    // Deliberately unsafe primitives to demonstrate static scanner blocking
    $out = shell_exec('whoami');
    eval('$x = 1;');
    $ctx->log('info', (string) $out);
};
`;

const BEST_PRACTICES = [
  {
    title: 'Install Disabled First, Test Boot, Then Enable',
    detail:
      'Keep activate: false during install so you can review the static scan report, run papihost_plugins_test, and set initial configuration before exposing hooks or routes.',
  },
  {
    title: 'Pin Git Releases to Tags + SHA-256 + Ed25519 Signatures',
    detail:
      'Pin URL/Git installs to immutable release tags (e.g. v1.2.0), supply a SHA-256 digest, and sign release ZIPs with php-src/bin/plugin_sign.php (ext-sodium Ed25519) before enabling require_signature = true.',
  },
  {
    title: 'Use Named Server-Side Git Credential Profiles',
    detail:
      'Never paste raw GitHub/GitLab PATs in the browser or MCP payloads. Define named profiles in config.php plugins.git_credentials and reference only credential_id.',
  },
  {
    title: 'Roll Out Gradually with Per-Domain Scoping',
    detail:
      'Restrict new plugins to a staging or canary domain via domain_scope_mode: allowlist before opening host-wide, and override settings per domain in plugin_domain_overrides.',
  },
  {
    title: 'Publish a Static registry.json for Curated Updates',
    detail:
      'Host a papihost.plugin_registry/v1 JSON feed with SHA-256 digests and detached Ed25519 signatures to track SemVer updates via papihost_plugins_check_updates.',
  },
  {
    title: 'Keep Emergency Safe Mode & Version Rollback Ready',
    detail:
      'The runtime circuit breaker auto-disables crashing plugins after 5 errors. For immediate global isolation, set plugins.safe_mode = true or PAPIHOST_PLUGINS_SAFE_MODE=1.',
  },
  {
    title: 'Separate Static Site Assets from PHP in Site App ZIPs (v1.1)',
    detail:
      'For domain Site Apps (plugin_site), keep HTML/CSS/JS inside site.docroot (packed into 1-inode site.zip) and PHP outside it. Use isolated_storage: per_domain so every domain gets its own SQLite database and pre-upgrade snapshots.',
  },
];

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export default function PluginsPanel({
  token,
  activeHost,
  onNavigate,
  initialTab,
  onTabChange,
}: PluginsPanelProps) {
  const [uncontrolledTab, setUncontrolledTab] = useState<SubTab>(() =>
    normalizePluginSubTab(initialTab)
  );
  const subTab: SubTab = onTabChange ? normalizePluginSubTab(initialTab) : uncontrolledTab;

  const setSubTab = useCallback(
    (next: SubTab) => {
      if (onTabChange) {
        onTabChange(next);
      } else {
        setUncontrolledTab(next);
      }
    },
    [onTabChange]
  );
  const [notice, setNotice] = useState<{ kind: 'success' | 'error' | 'info'; message: string } | null>(null);

  // Remote host plugin state
  const [loading, setLoading] = useState(false);
  const [plugins, setPlugins] = useState<InstalledPluginRecord[]>([]);
  const [safeMode, setSafeMode] = useState(false);
  const [capabilities, setCapabilities] = useState<PluginCapabilitiesInfo | null>(null);
  const [activeMcpTools, setActiveMcpTools] = useState<PluginMcpToolInfo[]>([]);
  const [events, setEvents] = useState<PluginEventRecord[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'enabled' | 'disabled'>('all');
  const [busySlug, setBusySlug] = useState<string | null>(null);
  const [editingSettingsSlug, setEditingSettingsSlug] = useState<string | null>(null);
  const [settingsDraft, setSettingsDraft] = useState<Record<string, unknown>>({});
  const [editingScopeSlug, setEditingScopeSlug] = useState<string | null>(null);
  const [scopeModeDraft, setScopeModeDraft] = useState<'all' | 'allowlist'>('all');
  const [scopedDomainsText, setScopedDomainsText] = useState('');
  const [overrideDomain, setOverrideDomain] = useState('');
  const [overrideEnabled, setOverrideEnabled] = useState<'inherit' | 'true' | 'false'>('inherit');
  const [overrideSettingsJson, setOverrideSettingsJson] = useState('{}');
  const [bindingDomainSlug, setBindingDomainSlug] = useState<string | null>(null);
  const [bindDomainHost, setBindDomainHost] = useState('');
  const [bindMountPrefix, setBindMountPrefix] = useState('/api');
  const [testOutput, setTestOutput] = useState<{ slug: string; data: unknown } | null>(null);
  const [purgeOnUninstall, setPurgeOnUninstall] = useState(false);

  // Custom MCP tool runner state
  const [selectedToolName, setSelectedToolName] = useState('');
  const [toolArgsJson, setToolArgsJson] = useState('{}');
  const [toolRunResult, setToolRunResult] = useState<string | null>(null);
  const [toolRunning, setToolRunning] = useState(false);

  // Install tab state
  const [installMode, setInstallMode] = useState<InstallMode>('upload');
  const [activateAfterInstall, setActivateAfterInstall] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [ed25519Signature, setEd25519Signature] = useState('');
  const [ed25519KeyId, setEd25519KeyId] = useState('');

  // Direct ZIP upload state
  const [selectedZipFile, setSelectedZipFile] = useState<File | null>(null);
  const [zipPreflight, setZipPreflight] = useState<{
    fileCount: number;
    manifestValidation: ManifestValidationResult | null;
    siteAppValidation: SiteAppArchiveValidationResult | null;
    securityScan: PhpSecurityScanResult | null;
    error?: string;
  } | null>(null);

  // Remote URL / Git state
  const [remoteUrl, setRemoteUrl] = useState('');
  const [gitRef, setGitRef] = useState('');
  const [gitSubpath, setGitSubpath] = useState('');
  const [gitCredentialId, setGitCredentialId] = useState('');
  const [expectedSha256, setExpectedSha256] = useState('');
  const [remoteInspection, setRemoteInspection] = useState<unknown | null>(null);

  // Catalog & Registry tab state
  const [registryFeed, setRegistryFeed] = useState<PluginRegistryFeed | null>(null);
  const [registryLoading, setRegistryLoading] = useState(true);
  const [registrySearch, setRegistrySearch] = useState('');
  const [registryCategory, setRegistryCategory] = useState<string>('all');
  const [showRegistryJson, setShowRegistryJson] = useState(false);
  const [remoteRegistryUrl, setRemoteRegistryUrl] = useState('');
  const [hostUpdateReport, setHostUpdateReport] = useState<unknown | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [installingRegistrySlug, setInstallingRegistrySlug] = useState<string | null>(null);

  // Example plugins state
  const [examples, setExamples] = useState<ExamplePluginItem[]>([]);
  const [examplesLoading, setExamplesLoading] = useState(true);
  const [exampleTypeFilter, setExampleTypeFilter] = useState<'all' | 'site-app' | 'plugin'>('all');
  const [previewExampleId, setPreviewExampleId] = useState<string | null>(null);
  const [previewFileTab, setPreviewFileTab] = useState<string>('plugin.json');
  const [installingExampleId, setInstallingExampleId] = useState<string | null>(null);

  // Validator workbench state
  const [manifestText, setManifestText] = useState(JSON.stringify(STARTER_PLUGIN_MANIFEST, null, 2));
  const [phpCodeText, setPhpCodeText] = useState(STARTER_PHP_CODE);
  const [serverValidateResult, setServerValidateResult] = useState<unknown | null>(null);
  const [serverValidating, setServerValidating] = useState(false);
  const [pubKeyCheckInput, setPubKeyCheckInput] = useState('');
  const [sigCheckInput, setSigCheckInput] = useState('');

  const proxyCall = useCallback(
    async (action: string, payload: Record<string, unknown> = {}) => {
      if (!activeHost) {
        throw new Error('Select a connected PHP host first.');
      }
      const res = await fetch(`/api/hosts/${encodeURIComponent(activeHost.id)}/proxy`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ action, payload }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || `Action ${action} failed (HTTP ${res.status}).`);
      }
      return json.data;
    },
    [activeHost, token]
  );

  const loadHostPlugins = useCallback(async () => {
    if (!activeHost) return;
    setLoading(true);
    try {
      const [listData, capData, evData] = await Promise.all([
        proxyCall('plugins.list', { status: 'all' }),
        proxyCall('plugins.capabilities', {}).catch(() => null),
        proxyCall('plugins.events', { limit: 20 }).catch(() => null),
      ]);
      const listObj = listData as {
        plugins?: InstalledPluginRecord[];
        safe_mode?: boolean;
        active_mcp_tools?: PluginMcpToolInfo[];
      };
      setPlugins(Array.isArray(listObj?.plugins) ? listObj.plugins : []);
      setSafeMode(Boolean(listObj?.safe_mode));
      const tools = Array.isArray(listObj?.active_mcp_tools) ? listObj.active_mcp_tools : [];
      setActiveMcpTools(tools);
      if (tools.length > 0) {
        setSelectedToolName((curr) => curr || tools[0].name);
      }
      if (capData) {
        setCapabilities(capData as PluginCapabilitiesInfo);
      }
      if (evData && Array.isArray((evData as { events?: PluginEventRecord[] }).events)) {
        setEvents((evData as { events: PluginEventRecord[] }).events);
      }
    } catch (err) {
      setNotice({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Unable to load plugins from host.',
      });
    } finally {
      setLoading(false);
    }
  }, [activeHost, proxyCall]);

  const activeHostId = activeHost?.id ?? '';

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      if (activeHostId) {
        void loadHostPlugins();
      } else {
        setPlugins([]);
        setCapabilities(null);
        setActiveMcpTools([]);
        setEvents([]);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeHostId, loadHostPlugins]);

  useEffect(() => {
    let active = true;
    fetch('/api/plugins/examples')
      .then((r) => r.json())
      .then((data) => {
        if (active && data?.ok && Array.isArray(data.examples)) {
          setExamples(data.examples as ExamplePluginItem[]);
        }
      })
      .catch(() => {
        // Ignore transient load error
      })
      .finally(() => {
        if (active) setExamplesLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    fetch('/api/plugins/registry')
      .then((r) => r.json())
      .then((data) => {
        if (active && data?.schema === 'papihost.plugin_registry/v1' && Array.isArray(data.plugins)) {
          setRegistryFeed(data as PluginRegistryFeed);
        }
      })
      .catch(() => {
        // Ignore transient registry load error
      })
      .finally(() => {
        if (active) setRegistryLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Client-side live validation for Validator workbench
  const localValidation = useMemo(() => validatePluginManifest(manifestText), [manifestText]);
  const localPhpScan = useMemo(
    () => scanPhpPluginFiles({ 'plugin.php': phpCodeText }),
    [phpCodeText]
  );

  // Live Ed25519 signature & public key wire-format checks
  const installSignatureCheck = useMemo(
    () => (ed25519Signature.trim() ? validateEd25519KeyOrSignatureFormat(ed25519Signature, 64) : null),
    [ed25519Signature]
  );
  const pubKeyFormatCheck = useMemo(
    () => (pubKeyCheckInput.trim() ? validateEd25519KeyOrSignatureFormat(pubKeyCheckInput, 32) : null),
    [pubKeyCheckInput]
  );
  const sigFormatCheck = useMemo(
    () => (sigCheckInput.trim() ? validateEd25519KeyOrSignatureFormat(sigCheckInput, 64) : null),
    [sigCheckInput]
  );

  const filteredRegistryPlugins = useMemo(() => {
    const items = registryFeed?.plugins || [];
    const q = registrySearch.trim().toLowerCase();
    return items.filter((entry) => {
      if (registryCategory !== 'all' && (entry.category || '') !== registryCategory) return false;
      if (!q) return true;
      return (
        entry.slug.toLowerCase().includes(q) ||
        entry.name.toLowerCase().includes(q) ||
        entry.description.toLowerCase().includes(q)
      );
    });
  }, [registryFeed, registrySearch, registryCategory]);

  const installedBySlug = useMemo(() => {
    const map = new Map<string, InstalledPluginRecord>();
    for (const p of plugins) map.set(p.slug, p);
    return map;
  }, [plugins]);

  // Live preview of resolved URL/Git archive
  const resolvedRemotePreview = useMemo(() => {
    if (!remoteUrl.trim()) return null;
    return resolveRemotePluginUrl(remoteUrl, gitRef, gitSubpath);
  }, [remoteUrl, gitRef, gitSubpath]);

  const filteredPlugins = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return plugins.filter((p) => {
      if (statusFilter === 'enabled' && !p.enabled) return false;
      if (statusFilter === 'disabled' && p.enabled) return false;
      if (!q) return true;
      return (
        p.slug.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q) ||
        (p.manifest?.description || '').toLowerCase().includes(q)
      );
    });
  }, [plugins, searchQuery, statusFilter]);

  const previewExample = useMemo(
    () => examples.find((e) => e.id === previewExampleId) || null,
    [examples, previewExampleId]
  );

  async function handleZipFileSelected(file: File | null) {
    setSelectedZipFile(file);
    setZipPreflight(null);
    if (!file) return;

    try {
      const zip = await JSZip.loadAsync(file);
      const entries = Object.values(zip.files).filter((e) => !e.dir);
      const filePaths: string[] = [];
      const phpFiles: Record<string, string> = {};
      let manifestRaw: string | null = null;
      let manifestPrefix = '';

      for (const entry of entries) {
        const cleanName = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
        if (!cleanName) continue;
        filePaths.push(cleanName);
        if (cleanName === 'plugin.json' || cleanName.endsWith('/plugin.json')) {
          if (manifestRaw === null || cleanName === 'plugin.json') {
            manifestRaw = await entry.async('string');
            manifestPrefix =
              cleanName === 'plugin.json'
                ? ''
                : cleanName.slice(0, cleanName.length - 'plugin.json'.length);
          }
        }
        if (/\.(php|phtml|inc)$/i.test(cleanName)) {
          phpFiles[cleanName] = await entry.async('string');
        }
      }

      if (manifestRaw === null) {
        setZipPreflight({
          fileCount: entries.length,
          manifestValidation: null,
          siteAppValidation: null,
          securityScan: scanPhpPluginFiles(phpFiles),
          error: 'No plugin.json manifest found inside ZIP archive.',
        });
        return;
      }

      const manifestValidation = validatePluginManifest(manifestRaw);
      const relativePaths = manifestPrefix
        ? filePaths
            .filter((p) => p.startsWith(manifestPrefix))
            .map((p) => p.slice(manifestPrefix.length))
            .filter(Boolean)
        : filePaths;
      const siteAppValidation =
        manifestValidation.ok && manifestValidation.normalized?.site
          ? validateSiteAppArchiveFiles(manifestValidation.normalized, relativePaths)
          : null;

      setZipPreflight({
        fileCount: entries.length,
        manifestValidation,
        siteAppValidation,
        securityScan: scanPhpPluginFiles(phpFiles),
      });
    } catch (err) {
      setZipPreflight({
        fileCount: 0,
        manifestValidation: null,
        siteAppValidation: null,
        securityScan: null,
        error: err instanceof Error ? err.message : 'Unable to parse ZIP archive.',
      });
    }
  }

  async function handleUploadZipInstall(dryRun: boolean) {
    if (!selectedZipFile || !activeHost) return;
    setInstalling(true);
    setNotice(null);
    try {
      const buf = new Uint8Array(await selectedZipFile.arrayBuffer());
      const CHUNK_SIZE = 512 * 1024; // 512 KB chunks
      const totalChunks = Math.max(1, Math.ceil(buf.byteLength / CHUNK_SIZE));
      let uploadId = '';

      for (let i = 0; i < totalChunks; i++) {
        const slice = buf.subarray(i * CHUNK_SIZE, Math.min(buf.byteLength, (i + 1) * CHUNK_SIZE));
        const res = (await proxyCall('plugins.zip.stage', {
          upload_id: uploadId || undefined,
          chunk_index: i,
          total_chunks: totalChunks,
          chunk_base64: uint8ToBase64(slice),
        })) as { upload_id: string };
        uploadId = res.upload_id;
      }

      const installPayload: Record<string, unknown> = {
        upload_id: uploadId,
        activate: dryRun ? false : activateAfterInstall,
        dry_run: dryRun,
      };
      if (ed25519Signature.trim()) installPayload.signature = ed25519Signature.trim();
      if (ed25519KeyId.trim()) installPayload.signature_key_id = ed25519KeyId.trim();

      const result = await proxyCall('plugins.install', installPayload);

      if (dryRun) {
        setRemoteInspection(result);
        setNotice({ kind: 'info', message: 'Dry-run inspection passed on remote PHP host.' });
      } else {
        setNotice({
          kind: 'success',
          message: `Installed plugin from ${selectedZipFile.name}${activateAfterInstall ? ' and enabled it' : ' (disabled by default)'}.`,
        });
        setSelectedZipFile(null);
        setZipPreflight(null);
        await loadHostPlugins();
        setSubTab('installed');
      }
    } catch (err) {
      setNotice({ kind: 'error', message: err instanceof Error ? err.message : 'ZIP install failed.' });
    } finally {
      setInstalling(false);
    }
  }

  async function handleRemoteInstall(dryRun: boolean) {
    if (!activeHost) return;
    if (!resolvedRemotePreview?.ok) {
      setNotice({
        kind: 'error',
        message: resolvedRemotePreview?.error || 'Enter a valid HTTPS .zip or Git repository URL.',
      });
      return;
    }

    setInstalling(true);
    setNotice(null);
    try {
      if (dryRun) {
        const fetched = await proxyCall('plugins.zip.fetch_url', {
          url: remoteUrl.trim(),
          ref: gitRef.trim() || undefined,
          subpath: gitSubpath.trim() || undefined,
          sha256: expectedSha256.trim() || undefined,
          credential_id: gitCredentialId.trim() || undefined,
        });
        setRemoteInspection(fetched);
        setNotice({ kind: 'info', message: 'Fetched and inspected remote plugin archive in private staging.' });
      } else {
        const payload: Record<string, unknown> = {
          activate: activateAfterInstall,
          dry_run: false,
        };
        if (installMode === 'git') {
          payload.git_url = remoteUrl.trim();
        } else {
          payload.url = remoteUrl.trim();
        }
        if (gitRef.trim()) payload.ref = gitRef.trim();
        if (gitSubpath.trim()) payload.subpath = gitSubpath.trim();
        if (expectedSha256.trim()) payload.sha256 = expectedSha256.trim();
        if (gitCredentialId.trim()) payload.credential_id = gitCredentialId.trim();
        if (ed25519Signature.trim()) payload.signature = ed25519Signature.trim();
        if (ed25519KeyId.trim()) payload.signature_key_id = ed25519KeyId.trim();

        await proxyCall('plugins.install', payload);
        setNotice({
          kind: 'success',
          message: `Installed plugin from ${installMode === 'git' ? 'Git repository' : 'ZIP URL'}.`,
        });
        setRemoteInspection(null);
        await loadHostPlugins();
        setSubTab('installed');
      }
    } catch (err) {
      setNotice({ kind: 'error', message: err instanceof Error ? err.message : 'Remote install failed.' });
    } finally {
      setInstalling(false);
    }
  }

  async function handleInstallExampleToHost(example: ExamplePluginItem) {
    if (!activeHost) {
      setNotice({ kind: 'error', message: 'Select a PHP host before installing an example plugin.' });
      return;
    }
    setInstallingExampleId(example.id);
    setNotice(null);
    try {
      const zipRes = await fetch(example.zipUrl);
      if (!zipRes.ok) throw new Error('Failed to build example plugin ZIP.');
      const bytes = new Uint8Array(await zipRes.arrayBuffer());
      await proxyCall('plugins.install', {
        zip_base64: uint8ToBase64(bytes),
        activate: false,
      });
      setNotice({
        kind: 'success',
        message: `Installed "${example.name}" (${example.version}) disabled on ${activeHost.name}. Run Test Boot or Enable from the Installed tab.`,
      });
      await loadHostPlugins();
      setSubTab('installed');
    } catch (err) {
      setNotice({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Example plugin installation failed.',
      });
    } finally {
      setInstallingExampleId(null);
    }
  }

  async function handleTogglePlugin(plugin: InstalledPluginRecord) {
    setBusySlug(plugin.slug);
    setNotice(null);
    try {
      await proxyCall(plugin.enabled ? 'plugins.disable' : 'plugins.enable', { slug: plugin.slug });
      setNotice({
        kind: 'success',
        message: `${plugin.enabled ? 'Disabled' : 'Enabled'} plugin "${plugin.name}".`,
      });
      await loadHostPlugins();
    } catch (err) {
      setNotice({ kind: 'error', message: err instanceof Error ? err.message : 'Action failed.' });
    } finally {
      setBusySlug(null);
    }
  }

  async function handleTestPlugin(slug: string) {
    setBusySlug(slug);
    setNotice(null);
    try {
      const data = await proxyCall('plugins.test', { slug });
      setTestOutput({ slug, data });
      setNotice({ kind: 'success', message: `Boot diagnostic passed for "${slug}".` });
    } catch (err) {
      setNotice({ kind: 'error', message: err instanceof Error ? err.message : 'Boot test failed.' });
    } finally {
      setBusySlug(null);
    }
  }

  async function handleRollbackPlugin(slug: string) {
    setBusySlug(slug);
    setNotice(null);
    try {
      await proxyCall('plugins.rollback', { slug });
      setNotice({ kind: 'success', message: `Rolled back "${slug}" to its previous version.` });
      await loadHostPlugins();
    } catch (err) {
      setNotice({ kind: 'error', message: err instanceof Error ? err.message : 'Rollback failed.' });
    } finally {
      setBusySlug(null);
    }
  }

  async function handleUninstallPlugin(slug: string) {
    setBusySlug(slug);
    setNotice(null);
    try {
      await proxyCall('plugins.uninstall', { slug, purge_data: purgeOnUninstall });
      setNotice({ kind: 'success', message: `Uninstalled plugin "${slug}".` });
      await loadHostPlugins();
    } catch (err) {
      setNotice({ kind: 'error', message: err instanceof Error ? err.message : 'Uninstall failed.' });
    } finally {
      setBusySlug(null);
    }
  }

  async function handleSaveSettings(slug: string) {
    setBusySlug(slug);
    setNotice(null);
    try {
      await proxyCall('plugins.settings.set', { slug, settings: settingsDraft });
      setNotice({ kind: 'success', message: `Updated settings for "${slug}".` });
      setEditingSettingsSlug(null);
      await loadHostPlugins();
    } catch (err) {
      setNotice({ kind: 'error', message: err instanceof Error ? err.message : 'Saving settings failed.' });
    } finally {
      setBusySlug(null);
    }
  }

  async function handleSaveDomainScope(slug: string) {
    setBusySlug(slug);
    setNotice(null);
    try {
      const scopedDomains = scopedDomainsText
        .split(/[\n,]+/)
        .map((d) => d.trim().toLowerCase())
        .filter(Boolean);
      await proxyCall('plugins.scope.set', {
        slug,
        domain_scope_mode: scopeModeDraft,
        scoped_domains: scopedDomains,
      });
      setNotice({ kind: 'success', message: `Updated domain scope for "${slug}".` });
      await loadHostPlugins();
    } catch (err) {
      setNotice({ kind: 'error', message: err instanceof Error ? err.message : 'Saving domain scope failed.' });
    } finally {
      setBusySlug(null);
    }
  }

  async function handleSaveDomainOverride(slug: string, removeDomain?: string) {
    setBusySlug(slug);
    setNotice(null);
    try {
      if (removeDomain) {
        await proxyCall('plugins.scope.set', {
          slug,
          domain_override: { domain: removeDomain, remove: true },
        });
        setNotice({ kind: 'success', message: `Removed override for "${removeDomain}".` });
      } else {
        const cleanDomain = overrideDomain.trim().toLowerCase();
        if (!cleanDomain) throw new Error('Enter a domain hostname for the override.');
        const parsedSettings = overrideSettingsJson.trim() ? JSON.parse(overrideSettingsJson) : {};
        await proxyCall('plugins.scope.set', {
          slug,
          domain_override: {
            domain: cleanDomain,
            enabled: overrideEnabled === 'inherit' ? null : overrideEnabled === 'true',
            settings: parsedSettings,
          },
        });
        setNotice({ kind: 'success', message: `Saved domain override for "${cleanDomain}".` });
        setOverrideDomain('');
        setOverrideEnabled('inherit');
        setOverrideSettingsJson('{}');
      }
      await loadHostPlugins();
    } catch (err) {
      setNotice({ kind: 'error', message: err instanceof Error ? err.message : 'Saving domain override failed.' });
    } finally {
      setBusySlug(null);
    }
  }

  async function handleBindSiteAppToDomain(plugin: InstalledPluginRecord) {
    const cleanHost = bindDomainHost.trim().toLowerCase();
    if (!cleanHost) {
      setNotice({ kind: 'error', message: 'Enter a target domain hostname to bind this Site App.' });
      return;
    }
    setBusySlug(plugin.slug);
    setNotice(null);
    try {
      const siteCfg = plugin.manifest?.site;
      await proxyCall('domains.plugin_site.bind', {
        host: cleanHost,
        plugin_slug: plugin.slug,
        plugin_version: plugin.active_version || undefined,
        mount_prefix: bindMountPrefix.trim() || siteCfg?.mount_prefix || '/api',
        isolated_storage: siteCfg?.isolated_storage || 'per_domain',
        dynamic_fallback: Boolean(siteCfg?.dynamic_fallback),
        cache_html: Boolean(siteCfg?.cache_html),
        zip_spa_fallback: Boolean(siteCfg?.spa_fallback),
        enabled: true,
      });
      setNotice({
        kind: 'success',
        message: `Bound Site App "${plugin.slug}@${plugin.active_version}" to ${cleanHost}. Manage routing in the Domains tab.`,
      });
      setBindingDomainSlug(null);
      setBindDomainHost('');
    } catch (err) {
      setNotice({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Failed to bind Site App to domain.',
      });
    } finally {
      setBusySlug(null);
    }
  }

  async function handleInstallFromRegistry(entry: PluginRegistryEntry) {
    if (!activeHost) {
      setNotice({ kind: 'error', message: 'Select a PHP host first to install from the catalog.' });
      return;
    }
    setInstallingRegistrySlug(entry.slug);
    setNotice(null);
    try {
      if (entry.download_url.startsWith('/api/plugins/')) {
        const zipRes = await fetch(entry.download_url);
        if (!zipRes.ok) throw new Error('Failed to fetch catalog plugin ZIP.');
        const bytes = new Uint8Array(await zipRes.arrayBuffer());
        const payload: Record<string, unknown> = {
          zip_base64: uint8ToBase64(bytes),
          sha256: entry.sha256 || undefined,
          activate: false,
        };
        if (entry.signature) payload.signature = entry.signature;
        if (entry.signature_key_id) payload.signature_key_id = entry.signature_key_id;
        await proxyCall('plugins.install', payload);
      } else {
        const payload: Record<string, unknown> = {
          url: entry.download_url,
          sha256: entry.sha256 || undefined,
          activate: false,
        };
        if (entry.signature) payload.signature = entry.signature;
        if (entry.signature_key_id) payload.signature_key_id = entry.signature_key_id;
        await proxyCall('plugins.install', payload);
      }
      setNotice({
        kind: 'success',
        message: `Installed "${entry.name}" (${entry.version}) from catalog (disabled by default).`,
      });
      await loadHostPlugins();
      setSubTab('installed');
    } catch (err) {
      setNotice({ kind: 'error', message: err instanceof Error ? err.message : 'Catalog install failed.' });
    } finally {
      setInstallingRegistrySlug(null);
    }
  }

  async function handleCheckHostUpdates() {
    if (!activeHost) return;
    setCheckingUpdates(true);
    setHostUpdateReport(null);
    setNotice(null);
    try {
      const payload: Record<string, unknown> = { refresh: true };
      if (remoteRegistryUrl.trim()) payload.registry_url = remoteRegistryUrl.trim();
      const res = await proxyCall('plugins.updates.check', payload);
      setHostUpdateReport(res);
      setNotice({ kind: 'info', message: 'Checked installed plugins against configured static JSON registries.' });
    } catch (err) {
      setNotice({ kind: 'error', message: err instanceof Error ? err.message : 'Update check failed.' });
    } finally {
      setCheckingUpdates(false);
    }
  }

  async function handleRunPluginMcpTool() {
    if (!selectedToolName) return;
    setToolRunning(true);
    setToolRunResult(null);
    try {
      const parsedArgs = toolArgsJson.trim() ? JSON.parse(toolArgsJson) : {};
      const res = await proxyCall('plugins.mcp.call', {
        tool_name: selectedToolName,
        arguments: parsedArgs,
      });
      setToolRunResult(JSON.stringify(res, null, 2));
    } catch (err) {
      setToolRunResult(
        JSON.stringify({ ok: false, error: err instanceof Error ? err.message : 'Tool call failed.' }, null, 2)
      );
    } finally {
      setToolRunning(false);
    }
  }

  async function handleServerValidate() {
    setServerValidating(true);
    setServerValidateResult(null);
    try {
      const res = await proxyCall('plugins.validate', {
        manifest_json: manifestText,
        php_code: phpCodeText,
      });
      setServerValidateResult(res);
    } catch (err) {
      setServerValidateResult({ ok: false, error: err instanceof Error ? err.message : 'Server validation failed.' });
    } finally {
      setServerValidating(false);
    }
  }

  const enabledCount = plugins.filter((p) => p.enabled).length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight">
            PHP Plugins (ZIP Ecosystem)
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Install, scan, configure, and manage PHP plugins from ZIP uploads, HTTPS URLs, or Git repositories — plus invoke custom plugin MCP tools.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {activeHost && (
            <button
              type="button"
              onClick={loadHostPlugins}
              disabled={loading}
              className="h-9 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg inline-flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          )}
          <button
            type="button"
            onClick={() => onNavigate('mcp-docs')}
            className="h-9 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg inline-flex items-center gap-1.5"
          >
            <Terminal className="w-3.5 h-3.5" />
            MCP Tools Reference
          </button>
        </div>
      </div>

      {/* Notice banner */}
      {notice && (
        <div
          className={`rounded-lg border px-4 py-3 text-sm flex items-start justify-between gap-3 ${
            notice.kind === 'error'
              ? 'bg-red-50 border-red-200 text-red-800'
              : notice.kind === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-blue-50 border-blue-200 text-blue-800'
          }`}
        >
          <span>{notice.message}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-current opacity-70 hover:opacity-100"
            aria-label="Dismiss message"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Safe Mode warning */}
      {safeMode && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 flex items-center gap-2.5">
          <ShieldAlert className="w-4 h-4 shrink-0 text-amber-700" />
          <span>
            <strong>Plugins Safe Mode is active</strong> on this host (<code className="font-mono text-xs bg-amber-100 px-1 py-0.5 rounded">safe_mode = true</code>). All plugin hooks, routes, and custom MCP tools are bypassed until Safe Mode is cleared.
          </span>
        </div>
      )}

      {/* Sub-navigation Tabs */}
      <div className="border-b border-slate-200 flex items-center gap-1 overflow-x-auto">
        {(
          [
            { id: 'installed', label: 'Installed Plugins', icon: Puzzle, count: plugins.length },
            { id: 'install', label: 'Install Plugin', icon: Upload },
            {
              id: 'registry',
              label: 'Catalog & Registry',
              icon: PackageSearch,
              count: registryFeed?.plugins.length ?? 0,
            },
            {
              id: 'ecosystems',
              label: 'Ecosystem Stacks',
              icon: Layers,
              count: ECOSYSTEM_SHOWCASES.length,
            },
            { id: 'examples', label: 'Example Plugins', icon: Archive, count: examples.length },
            { id: 'validator', label: 'Validator & Best Practices', icon: ShieldCheck },
          ] as Array<{ id: SubTab; label: string; icon: React.ComponentType<{ className?: string }>; count?: number }>
        ).map((tab) => {
          const Icon = tab.icon;
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`px-3.5 py-2.5 text-sm font-medium border-b-2 transition-colors inline-flex items-center gap-2 whitespace-nowrap ${
                active
                  ? 'border-blue-600 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-300'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{tab.label}</span>
              {typeof tab.count === 'number' && (
                <span className="text-xs font-mono text-slate-500">({tab.count})</span>
              )}
            </button>
          );
        })}
      </div>

      {/* TAB 1: INSTALLED PLUGINS */}
      {subTab === 'installed' && (
        <div className="space-y-6">
          {!activeHost ? (
            <div className="bg-white border border-slate-200 rounded-xl p-6 text-center space-y-3">
              <Puzzle className="w-8 h-8 text-slate-400 mx-auto" />
              <div className="text-sm font-medium text-slate-900">No PHP host selected</div>
              <p className="text-xs text-slate-600 max-w-md mx-auto">
                Connect a PHP shared host to install and manage plugins remotely, or switch to{' '}
                <button
                  type="button"
                  onClick={() => setSubTab('ecosystems')}
                  className="text-blue-600 hover:underline font-medium"
                >
                  Ecosystem Stacks
                </button>
                ,{' '}
                <button
                  type="button"
                  onClick={() => setSubTab('examples')}
                  className="text-blue-600 hover:underline font-medium"
                >
                  Example Plugins
                </button>{' '}
                and{' '}
                <button
                  type="button"
                  onClick={() => setSubTab('validator')}
                  className="text-blue-600 hover:underline font-medium"
                >
                  Validator & Best Practices
                </button>{' '}
                to download archives and test manifests locally.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('hosts')}
                className="h-9 px-4 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg"
              >
                Configure PHP Hosts
              </button>
            </div>
          ) : (
            <>
              {/* KPI Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <div className="text-xs text-slate-500">Installed Plugins</div>
                  <div className="text-2xl font-semibold text-slate-900 mt-1 font-mono">
                    {plugins.length}
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <div className="text-xs text-slate-500">Active / Enabled</div>
                  <div className="text-2xl font-semibold text-emerald-700 mt-1 font-mono">
                    {enabledCount}
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <div className="text-xs text-slate-500">Active Plugin MCP Tools</div>
                  <div className="text-2xl font-semibold text-blue-700 mt-1 font-mono">
                    {activeMcpTools.length}
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <div className="text-xs text-slate-500">Security, Signing &amp; Profiles</div>
                  <div className="text-xs font-medium text-slate-900 mt-1.5 space-y-0.5">
                    {capabilities ? (
                      <>
                        <div>
                          {capabilities.max_zip_mb ?? 10} MB ZIP ·{' '}
                          {capabilities.block_high_risk_php ? 'Strict Scan' : 'Warn Only'}
                        </div>
                        <div className="text-slate-600">
                          Ed25519:{' '}
                          {capabilities.signing?.require_signature ? 'Required' : 'Dual-Mode'} ·{' '}
                          {capabilities.credential_profiles?.length ?? 0} Git profile(s)
                        </div>
                      </>
                    ) : (
                      'Loading...'
                    )}
                  </div>
                </div>
              </div>

              {/* Filter Bar */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter by slug, name, or description..."
                    className="h-9 w-64 px-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                  />
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value as 'all' | 'enabled' | 'disabled')}
                    className="h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-700"
                  >
                    <option value="all">All statuses</option>
                    <option value="enabled">Enabled only</option>
                    <option value="disabled">Disabled only</option>
                  </select>
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-slate-600">
                  <input
                    type="checkbox"
                    checked={purgeOnUninstall}
                    onChange={(e) => setPurgeOnUninstall(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Purge KV data when uninstalling
                </label>
              </div>

              {/* Installed Plugin List */}
              {filteredPlugins.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-3">
                  <FileArchive className="w-8 h-8 text-slate-400 mx-auto" />
                  <div className="text-sm font-medium text-slate-900">
                    {plugins.length === 0 ? 'No plugins installed on this host yet' : 'No plugins match your filter'}
                  </div>
                  <p className="text-xs text-slate-600 max-w-md mx-auto">
                    Upload a plugin or Site App ZIP, fetch one from a Git repo or HTTPS URL, or try one of the bundled Example Plugins.
                  </p>
                  <div className="flex items-center justify-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setSubTab('install')}
                      className="h-9 px-4 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg"
                    >
                      Install Plugin
                    </button>
                    <button
                      type="button"
                      onClick={() => setSubTab('examples')}
                      className="h-9 px-4 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg"
                    >
                      Browse Example Plugins
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredPlugins.map((plugin) => {
                    const isBusy = busySlug === plugin.slug;
                    const isEditing = editingSettingsSlug === plugin.slug;
                    const isEditingScope = editingScopeSlug === plugin.slug;
                    const schemaFields = plugin.manifest?.settings_schema || [];
                    const scopeMode = plugin.domain_scope_mode || 'all';
                    const scopedCount = plugin.scoped_domains?.length ?? 0;
                    const overrides = plugin.domain_overrides || [];

                    return (
                      <div
                        key={plugin.slug}
                        className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
                      >
                        <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
                          <div className="space-y-1.5 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="text-sm font-semibold text-slate-900">{plugin.name}</h3>
                              <code className="text-xs font-mono text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded">
                                {plugin.slug}@{plugin.active_version || '0.0.0'}
                              </code>
                              <span
                                className={`text-xs font-medium px-2 py-0.5 rounded border ${
                                  plugin.enabled
                                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                    : 'bg-slate-100 border-slate-200 text-slate-600'
                                }`}
                              >
                                {plugin.enabled ? 'Enabled' : 'Disabled'}
                              </span>
                              <span
                                className={`text-xs font-medium px-2 py-0.5 rounded border ${
                                  plugin.signature_status === 'verified'
                                    ? 'bg-blue-50 border-blue-200 text-blue-800'
                                    : 'bg-slate-50 border-slate-200 text-slate-600'
                                }`}
                              >
                                {plugin.signature_status === 'verified'
                                  ? `Ed25519 Verified${plugin.signature_key_id ? ` (${plugin.signature_key_id})` : ''}`
                                  : 'Unsigned'}
                              </span>
                              <span className="text-xs font-medium px-2 py-0.5 rounded border bg-slate-50 border-slate-200 text-slate-700">
                                {scopeMode === 'allowlist'
                                  ? `Allowlist (${scopedCount} domain${scopedCount === 1 ? '' : 's'})`
                                  : 'All Domains'}
                                {overrides.length > 0 ? ` · ${overrides.length} override(s)` : ''}
                              </span>
                              {plugin.manifest?.site && (
                                <span className="text-xs font-medium px-2 py-0.5 rounded border bg-violet-50 border-violet-200 text-violet-800">
                                  Site App · /{plugin.manifest.site.docroot} · {plugin.manifest.site.mount_prefix || '/api'}
                                </span>
                              )}
                              {plugin.error_count > 0 && (
                                <span className="text-xs font-medium px-2 py-0.5 rounded border bg-red-50 border-red-200 text-red-700">
                                  {plugin.error_count} runtime error(s)
                                </span>
                              )}
                            </div>

                            <p className="text-xs text-slate-600">{plugin.manifest?.description}</p>

                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 pt-1">
                              <span>
                                Source: <strong className="text-slate-700">{plugin.source_type}</strong>
                              </span>
                              <span>
                                Capabilities:{' '}
                                <code className="font-mono text-slate-700">
                                  {(plugin.manifest?.capabilities || []).join(', ') || 'none'}
                                </code>
                              </span>
                              <span>Installed: {formatShortTime(plugin.installed_at)}</span>
                            </div>

                            {plugin.last_error && (
                              <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-2.5 py-1.5 mt-2 font-mono">
                                Last error: {plugin.last_error}
                              </div>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleTogglePlugin(plugin)}
                              className={`h-8 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 border ${
                                plugin.enabled
                                  ? 'bg-white hover:bg-slate-50 border-slate-300 text-slate-700'
                                  : 'bg-blue-600 hover:bg-blue-700 border-blue-600 text-white'
                              }`}
                            >
                              <Power className="w-3.5 h-3.5" />
                              {plugin.enabled ? 'Disable' : 'Enable'}
                            </button>

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleTestPlugin(plugin.slug)}
                              className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 rounded-lg text-xs font-medium inline-flex items-center gap-1.5"
                            >
                              <Play className="w-3.5 h-3.5" />
                              Test Boot
                            </button>

                            {plugin.manifest?.site && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (bindingDomainSlug === plugin.slug) {
                                    setBindingDomainSlug(null);
                                  } else {
                                    setBindingDomainSlug(plugin.slug);
                                    setEditingScopeSlug(null);
                                    setEditingSettingsSlug(null);
                                    setBindMountPrefix(plugin.manifest?.site?.mount_prefix || '/api');
                                  }
                                }}
                                className="h-8 px-3 bg-violet-50 hover:bg-violet-100 border border-violet-300 text-violet-800 rounded-lg text-xs font-medium inline-flex items-center gap-1.5"
                              >
                                <Globe className="w-3.5 h-3.5" />
                                Bind to Domain
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => {
                                if (isEditingScope) {
                                  setEditingScopeSlug(null);
                                } else {
                                  setEditingScopeSlug(plugin.slug);
                                  setEditingSettingsSlug(null);
                                  setBindingDomainSlug(null);
                                  setScopeModeDraft(plugin.domain_scope_mode || 'all');
                                  setScopedDomainsText((plugin.scoped_domains || []).join(', '));
                                }
                              }}
                              className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 rounded-lg text-xs font-medium inline-flex items-center gap-1.5"
                            >
                              <Layers className="w-3.5 h-3.5" />
                              Domain Scope
                            </button>

                            {schemaFields.length > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (isEditing) {
                                    setEditingSettingsSlug(null);
                                  } else {
                                    setEditingSettingsSlug(plugin.slug);
                                    setEditingScopeSlug(null);
                                    setBindingDomainSlug(null);
                                    setSettingsDraft({ ...(plugin.settings || {}) });
                                  }
                                }}
                                className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 rounded-lg text-xs font-medium inline-flex items-center gap-1.5"
                              >
                                <Settings className="w-3.5 h-3.5" />
                                Settings
                              </button>
                            )}

                            {plugin.previous_version && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleRollbackPlugin(plugin.slug)}
                                className="h-8 px-3 bg-white hover:bg-amber-50 border border-amber-300 text-amber-800 rounded-lg text-xs font-medium inline-flex items-center gap-1.5"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                                Rollback ({plugin.previous_version})
                              </button>
                            )}

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleUninstallPlugin(plugin.slug)}
                              className="h-8 px-2.5 bg-white hover:bg-red-50 border border-slate-300 hover:border-red-300 text-red-700 rounded-lg text-xs font-medium inline-flex items-center gap-1"
                              title="Uninstall plugin"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {/* Inline Site App Bind-to-Domain Drawer */}
                        {bindingDomainSlug === plugin.slug && plugin.manifest?.site && (
                          <div className="border-t border-slate-200 pt-4 space-y-3">
                            <div className="flex items-center justify-between">
                              <div className="text-xs font-semibold text-violet-900 uppercase tracking-wide">
                                Bind Site App to Domain ({plugin.slug}@{plugin.active_version || plugin.manifest?.version || 'latest'})
                              </div>
                              <button
                                type="button"
                                onClick={() => setBindingDomainSlug(null)}
                                className="text-xs text-slate-500 hover:text-slate-800"
                              >
                                Close
                              </button>
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
                              <div>
                                <label className="block text-xs font-medium text-slate-700 mb-1">
                                  Target Domain Hostname
                                </label>
                                <input
                                  type="text"
                                  value={bindDomainHost}
                                  onChange={(e) => setBindDomainHost(e.target.value)}
                                  placeholder="notes.example.com"
                                  className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg"
                                />
                              </div>
                              <div>
                                <label className="block text-xs font-medium text-slate-700 mb-1">
                                  API Mount Prefix
                                </label>
                                <input
                                  type="text"
                                  value={bindMountPrefix}
                                  onChange={(e) => setBindMountPrefix(e.target.value)}
                                  placeholder="/api"
                                  className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg"
                                />
                              </div>
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  disabled={isBusy || !bindDomainHost.trim()}
                                  onClick={() => handleBindSiteAppToDomain(plugin)}
                                  className="h-9 px-3.5 bg-violet-700 hover:bg-violet-800 disabled:opacity-50 text-white text-xs font-medium rounded-lg whitespace-nowrap"
                                >
                                  Bind Domain
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onNavigate('domains')}
                                  className="h-9 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg whitespace-nowrap"
                                >
                                  Open Domains
                                </button>
                              </div>
                            </div>
                            <p className="text-[11px] text-slate-500">
                              Storage mode:{' '}
                              <code className="font-mono">
                                {plugin.manifest.site.isolated_storage || 'per_domain'}
                              </code>{' '}
                              · Static bundle: <code className="font-mono">/{plugin.manifest.site.docroot}</code>
                            </p>
                          </div>
                        )}

                        {/* Inline Per-Domain Scoping & Overrides Drawer */}
                        {isEditingScope && (
                          <div className="border-t border-slate-200 pt-4 space-y-4">
                            <div className="flex items-center justify-between">
                              <div className="text-xs font-semibold text-slate-700 uppercase tracking-wide">
                                Per-Domain Scoping &amp; Overrides ({plugin.slug})
                              </div>
                              <button
                                type="button"
                                onClick={() => setEditingScopeSlug(null)}
                                className="text-xs text-slate-500 hover:text-slate-800"
                              >
                                Close
                              </button>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
                              <div>
                                <label className="block text-xs font-medium text-slate-700 mb-1">
                                  Domain Scope Mode
                                </label>
                                <select
                                  value={scopeModeDraft}
                                  onChange={(e) =>
                                    setScopeModeDraft(e.target.value === 'allowlist' ? 'allowlist' : 'all')
                                  }
                                  className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg"
                                >
                                  <option value="all">All Domains (Host-Wide)</option>
                                  <option value="allowlist">Explicit Domain Allowlist</option>
                                </select>
                              </div>
                              <div className="md:col-span-2 flex gap-2">
                                <div className="flex-1">
                                  <label className="block text-xs font-medium text-slate-700 mb-1">
                                    Allowed Domains (comma-separated, used when mode is Allowlist)
                                  </label>
                                  <input
                                    type="text"
                                    value={scopedDomainsText}
                                    onChange={(e) => setScopedDomainsText(e.target.value)}
                                    placeholder="staging.example.com, launch.example.com"
                                    disabled={scopeModeDraft !== 'allowlist'}
                                    className="w-full h-9 px-3 text-xs font-mono bg-white disabled:bg-slate-50 border border-slate-300 rounded-lg"
                                  />
                                </div>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleSaveDomainScope(plugin.slug)}
                                  className="h-9 px-3.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg self-end whitespace-nowrap"
                                >
                                  Save Scope
                                </button>
                              </div>
                            </div>

                            {overrides.length > 0 && (
                              <div className="space-y-1.5">
                                <div className="text-xs font-medium text-slate-700">Active Domain Overrides</div>
                                <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
                                  {overrides.map((ov) => (
                                    <div
                                      key={ov.domain}
                                      className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                                    >
                                      <div className="flex flex-wrap items-center gap-2">
                                        <code className="font-mono font-semibold text-slate-900">
                                          {ov.domain}
                                        </code>
                                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                                          {ov.enabled === true
                                            ? 'Forced Enabled'
                                            : ov.enabled === false
                                              ? 'Forced Disabled'
                                              : 'Inherit State'}
                                        </span>
                                        <code className="font-mono text-[11px] text-slate-500">
                                          {JSON.stringify(ov.settings || {})}
                                        </code>
                                      </div>
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => handleSaveDomainOverride(plugin.slug, ov.domain)}
                                        className="text-red-700 hover:underline text-xs"
                                      >
                                        Remove
                                      </button>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}

                            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2.5">
                              <div className="text-xs font-medium text-slate-800">
                                Add / Update Per-Domain Override
                              </div>
                              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                                <input
                                  type="text"
                                  value={overrideDomain}
                                  onChange={(e) => setOverrideDomain(e.target.value)}
                                  placeholder="domain.example.com"
                                  className="h-8 px-2.5 text-xs font-mono bg-white border border-slate-300 rounded-lg"
                                />
                                <select
                                  value={overrideEnabled}
                                  onChange={(e) =>
                                    setOverrideEnabled(e.target.value as 'inherit' | 'true' | 'false')
                                  }
                                  className="h-8 px-2.5 text-xs bg-white border border-slate-300 rounded-lg"
                                >
                                  <option value="inherit">State: Inherit Scope</option>
                                  <option value="true">State: Force Enable</option>
                                  <option value="false">State: Force Disable</option>
                                </select>
                                <input
                                  type="text"
                                  value={overrideSettingsJson}
                                  onChange={(e) => setOverrideSettingsJson(e.target.value)}
                                  placeholder='{"message": "Domain banner"}'
                                  className="h-8 px-2.5 text-xs font-mono bg-white border border-slate-300 rounded-lg"
                                />
                              </div>
                              <button
                                type="button"
                                disabled={isBusy || !overrideDomain.trim()}
                                onClick={() => handleSaveDomainOverride(plugin.slug)}
                                className="h-8 px-3 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-medium rounded-lg"
                              >
                                Save Domain Override
                              </button>
                            </div>
                          </div>
                        )}

                        {/* Inline Settings Editor */}
                        {isEditing && schemaFields.length > 0 && (
                          <div className="border-t border-slate-200 pt-4 space-y-3">
                            <div className="text-xs font-semibold text-slate-700 uppercase tracking-wide">
                              Plugin Settings ({plugin.slug})
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                              {schemaFields.map((field) => {
                                const val = settingsDraft[field.key] ?? field.default ?? '';
                                return (
                                  <div key={field.key} className="space-y-1">
                                    <label className="block text-xs font-medium text-slate-700">
                                      {field.label}
                                    </label>
                                    {field.type === 'boolean' ? (
                                      <label className="inline-flex items-center gap-2 text-xs text-slate-600 pt-1">
                                        <input
                                          type="checkbox"
                                          checked={Boolean(val)}
                                          onChange={(e) =>
                                            setSettingsDraft((prev) => ({
                                              ...prev,
                                              [field.key]: e.target.checked,
                                            }))
                                          }
                                        />
                                        {field.description || 'Enabled'}
                                      </label>
                                    ) : field.type === 'select' && field.options ? (
                                      <select
                                        value={String(val)}
                                        onChange={(e) =>
                                          setSettingsDraft((prev) => ({
                                            ...prev,
                                            [field.key]: e.target.value,
                                          }))
                                        }
                                        className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg"
                                      >
                                        {field.options.map((opt) => (
                                          <option key={opt} value={opt}>
                                            {opt}
                                          </option>
                                        ))}
                                      </select>
                                    ) : (
                                      <input
                                        type={field.type === 'number' ? 'number' : 'text'}
                                        value={String(val)}
                                        onChange={(e) =>
                                          setSettingsDraft((prev) => ({
                                            ...prev,
                                            [field.key]:
                                              field.type === 'number' ? Number(e.target.value) : e.target.value,
                                          }))
                                        }
                                        className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-lg"
                                      />
                                    )}
                                    {field.description && field.type !== 'boolean' && (
                                      <p className="text-[11px] text-slate-500">{field.description}</p>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                            <div className="flex items-center gap-2 pt-1">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleSaveSettings(plugin.slug)}
                                className="h-8 px-3.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg"
                              >
                                Save Settings
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingSettingsSlug(null)}
                                className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Diagnostic Boot Test Output */}
              {testOutput && (
                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-900">
                      Boot Diagnostic Output (<code className="font-mono">{testOutput.slug}</code>)
                    </span>
                    <button
                      type="button"
                      onClick={() => setTestOutput(null)}
                      className="text-xs text-slate-500 hover:text-slate-900"
                    >
                      Close
                    </button>
                  </div>
                  <pre className="bg-slate-950 text-slate-100 rounded-lg p-3 text-xs font-mono overflow-x-auto">
                    {JSON.stringify(testOutput.data, null, 2)}
                  </pre>
                </div>
              )}

              {/* Custom Plugin MCP Tool Runner */}
              {activeMcpTools.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <div className="flex items-center gap-2">
                    <Wrench className="w-4 h-4 text-blue-600" />
                    <h2 className="text-sm font-semibold text-slate-900">
                      Active Plugin MCP Tools
                    </h2>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="space-y-3">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Select Tool
                        </label>
                        <select
                          value={selectedToolName}
                          onChange={(e) => setSelectedToolName(e.target.value)}
                          className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg"
                        >
                          {activeMcpTools.map((t) => (
                            <option key={t.name} value={t.name}>
                              {t.name} ({t.read_only ? 'read-only' : 'write'})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          JSON Arguments
                        </label>
                        <textarea
                          rows={3}
                          value={toolArgsJson}
                          onChange={(e) => setToolArgsJson(e.target.value)}
                          className="w-full p-2.5 text-xs font-mono bg-white border border-slate-300 rounded-lg"
                        />
                      </div>
                      <button
                        type="button"
                        disabled={toolRunning}
                        onClick={handleRunPluginMcpTool}
                        className="h-9 px-4 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5"
                      >
                        <Play className="w-3.5 h-3.5" />
                        {toolRunning ? 'Running...' : 'Invoke Plugin MCP Tool'}
                      </button>
                    </div>
                    <div>
                      <div className="text-xs font-medium text-slate-700 mb-1">Response</div>
                      <pre className="bg-slate-950 text-slate-100 rounded-lg p-3 text-xs font-mono min-h-[120px] max-h-60 overflow-auto">
                        {toolRunResult || '// Select a plugin MCP tool and click Invoke'}
                      </pre>
                    </div>
                  </div>
                </div>
              )}

              {/* Recent Plugin Events */}
              {events.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                  <div className="flex items-center gap-2">
                    <History className="w-4 h-4 text-slate-500" />
                    <h2 className="text-sm font-semibold text-slate-900">Recent Plugin Audit Events</h2>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="text-slate-500 border-b border-slate-200">
                        <tr>
                          <th className="py-2 pr-3 font-medium">Time</th>
                          <th className="py-2 pr-3 font-medium">Plugin</th>
                          <th className="py-2 pr-3 font-medium">Event</th>
                          <th className="py-2 font-medium">Actor</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {events.slice(0, 10).map((ev) => (
                          <tr key={ev.id}>
                            <td className="py-2 pr-3 text-slate-500 whitespace-nowrap">
                              {formatShortTime(ev.created_at)}
                            </td>
                            <td className="py-2 pr-3 font-mono text-slate-800">{ev.slug}</td>
                            <td className="py-2 pr-3 text-slate-700">{ev.event}</td>
                            <td className="py-2 text-slate-600">{ev.actor}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* TAB 2: INSTALL PLUGIN */}
      {subTab === 'install' && (
        <div className="space-y-5">
          {/* Method Selector */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {(
              [
                {
                  id: 'upload',
                  title: 'Direct ZIP Archive',
                  desc: 'Upload a local .zip with client-side pre-flight scan',
                  icon: Upload,
                },
                {
                  id: 'url',
                  title: 'Direct HTTPS .zip URL',
                  desc: 'Fetch a release ZIP with SSRF IP-pinning & SHA-256',
                  icon: Globe,
                },
                {
                  id: 'git',
                  title: 'Git Repository',
                  desc: 'GitHub, GitLab, Bitbucket, or Codeberg (branch/subpath)',
                  icon: FolderGit2,
                },
              ] as Array<{ id: InstallMode; title: string; desc: string; icon: React.ComponentType<{ className?: string }> }>
            ).map((m) => {
              const Icon = m.icon;
              const active = installMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    setInstallMode(m.id);
                    setRemoteInspection(null);
                  }}
                  className={`p-4 rounded-xl border text-left transition-colors ${
                    active
                      ? 'bg-blue-50/70 border-blue-600 text-slate-900'
                      : 'bg-white border-slate-200 hover:border-slate-300 text-slate-700'
                  }`}
                >
                  <div className="flex items-center gap-2 font-semibold text-sm">
                    <Icon className={`w-4 h-4 ${active ? 'text-blue-600' : 'text-slate-400'}`} />
                    <span>{m.title}</span>
                  </div>
                  <p className="text-xs text-slate-600 mt-1">{m.desc}</p>
                </button>
              );
            })}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            {installMode === 'upload' ? (
              <div key="install-upload" className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Select Plugin <code className="font-mono">.zip</code> Archive
                  </label>
                  <input
                    type="file"
                    accept=".zip,application/zip"
                    onChange={(e) => handleZipFileSelected(e.target.files?.[0] || null)}
                    className="block w-full text-xs text-slate-700 file:mr-3 file:py-2 file:px-3.5 file:rounded-lg file:border file:border-slate-300 file:text-xs file:font-medium file:bg-slate-50 file:text-slate-700 hover:file:bg-slate-100"
                  />
                </div>

                {zipPreflight && (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-2.5 text-xs">
                    <div className="font-semibold text-slate-900">
                      Pre-Flight Client Inspection ({zipPreflight.fileCount} files)
                    </div>
                    {zipPreflight.error && (
                      <div className="text-red-700 flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        {zipPreflight.error}
                      </div>
                    )}
                    {zipPreflight.manifestValidation && (
                      <div
                        className={
                          zipPreflight.manifestValidation.ok ? 'text-emerald-700' : 'text-red-700'
                        }
                      >
                        {zipPreflight.manifestValidation.ok && zipPreflight.manifestValidation.normalized
                          ? `Manifest valid: ${zipPreflight.manifestValidation.normalized.name} (${zipPreflight.manifestValidation.normalized.slug}@${zipPreflight.manifestValidation.normalized.version})`
                          : `Manifest errors: ${zipPreflight.manifestValidation.errors.join(' ')}`}
                      </div>
                    )}
                    {zipPreflight.siteAppValidation && (
                      <div
                        className={
                          zipPreflight.siteAppValidation.ok ? 'text-violet-800' : 'text-red-700 font-medium'
                        }
                      >
                        {zipPreflight.siteAppValidation.ok
                          ? `Site App v1.1 verified: ${zipPreflight.siteAppValidation.staticFilesCount} static asset(s) under /${zipPreflight.manifestValidation?.normalized?.site?.docroot ?? 'site'} (PHP strictly separated)`
                          : `Site App bundle errors: ${zipPreflight.siteAppValidation.errors.join(' ')}`}
                      </div>
                    )}
                    {zipPreflight.securityScan && (
                      <div
                        className={
                          zipPreflight.securityScan.blocked ? 'text-red-700 font-medium' : 'text-slate-700'
                        }
                      >
                        PHP Static Scan ({zipPreflight.securityScan.files_scanned} file(s)): risk{' '}
                        <code className="font-mono">{zipPreflight.securityScan.risk_level}</code>
                        {zipPreflight.securityScan.findings.length > 0 &&
                          ` — ${zipPreflight.securityScan.findings.length} finding(s)`}
                      </div>
                    )}
                  </div>
                )}

                {/* Optional Ed25519 Detached Archive Signature */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Ed25519 Detached Signature (optional, required if host enforces signing)
                    </label>
                    <input
                      type="text"
                      value={ed25519Signature}
                      onChange={(e) => setEd25519Signature(e.target.value)}
                      placeholder="64-byte Ed25519 signature (base64, base64url, or 128-char hex)"
                      className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg"
                    />
                    {installSignatureCheck && (
                      <p
                        className={`text-[11px] mt-1 ${
                          installSignatureCheck.ok ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        {installSignatureCheck.ok
                          ? `Valid 64-byte ${installSignatureCheck.encoding} signature format`
                          : installSignatureCheck.error}
                      </p>
                    )}
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Signing Key ID (optional)
                    </label>
                    <input
                      type="text"
                      value={ed25519KeyId}
                      onChange={(e) => setEd25519KeyId(e.target.value)}
                      placeholder="org-release-2026"
                      className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={activateAfterInstall}
                    onChange={(e) => setActivateAfterInstall(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Enable plugin immediately after install (recommended: leave unchecked and run Test Boot first)
                </label>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={!selectedZipFile || !activeHost || installing}
                    onClick={() => handleUploadZipInstall(true)}
                    className="h-9 px-4 bg-white hover:bg-slate-50 disabled:opacity-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg"
                  >
                    Dry-Run Inspect on Host
                  </button>
                  <button
                    type="button"
                    disabled={
                      !selectedZipFile ||
                      !activeHost ||
                      installing ||
                      Boolean(zipPreflight?.securityScan?.blocked) ||
                      Boolean(zipPreflight?.siteAppValidation && !zipPreflight.siteAppValidation.ok)
                    }
                    onClick={() => handleUploadZipInstall(false)}
                    className="h-9 px-4 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    {installing ? 'Uploading...' : 'Upload & Install Plugin'}
                  </button>
                </div>
              </div>
            ) : (
              <div key="install-remote" className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    {installMode === 'git' ? 'Git Repository URL' : 'Direct HTTPS .zip URL'}
                  </label>
                  <input
                    type="url"
                    value={remoteUrl}
                    onChange={(e) => setRemoteUrl(e.target.value)}
                    placeholder={
                      installMode === 'git'
                        ? 'https://github.com/org/my-papihost-plugin/tree/v1.0.0'
                        : 'https://github.com/org/my-plugin/releases/download/v1.0.0/my-plugin.zip'
                    }
                    className="w-full h-9 px-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                  />
                </div>

                {installMode === 'git' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Branch / Tag / Commit Ref (optional)
                      </label>
                      <input
                        type="text"
                        value={gitRef}
                        onChange={(e) => setGitRef(e.target.value)}
                        placeholder="v1.0.0 or main"
                        className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Monorepo Subpath (optional)
                      </label>
                      <input
                        type="text"
                        value={gitSubpath}
                        onChange={(e) => setGitSubpath(e.target.value)}
                        placeholder="plugins/security-headers"
                        className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-lg"
                      />
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Expected SHA-256 Checksum (optional, recommended)
                    </label>
                    <input
                      type="text"
                      value={expectedSha256}
                      onChange={(e) => setExpectedSha256(e.target.value)}
                      placeholder="64-character lowercase hex digest"
                      className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Server-Side Git Credential Profile ID (private repos)
                    </label>
                    {capabilities?.credential_profiles && capabilities.credential_profiles.length > 0 ? (
                      <select
                        value={gitCredentialId}
                        onChange={(e) => setGitCredentialId(e.target.value)}
                        className="w-full h-9 px-2.5 text-xs font-mono bg-white border border-slate-300 rounded-lg"
                      >
                        <option value="">None (public repository / URL)</option>
                        {capabilities.credential_profiles.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.id} ({p.type} · {p.allowed_hosts.join(', ')})
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type="text"
                        value={gitCredentialId}
                        onChange={(e) => setGitCredentialId(e.target.value)}
                        placeholder="e.g. github-private (defined in config.php)"
                        className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg"
                      />
                    )}
                    <p className="text-[11px] text-slate-500 mt-1">
                      Tokens stay exclusively on the PHP host in <code className="font-mono">plugins.git_credentials</code>; never paste raw PATs here.
                    </p>
                  </div>
                </div>

                {/* Optional Ed25519 Detached Archive Signature */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Ed25519 Detached Signature (optional)
                    </label>
                    <input
                      type="text"
                      value={ed25519Signature}
                      onChange={(e) => setEd25519Signature(e.target.value)}
                      placeholder="64-byte Ed25519 signature (base64, base64url, or 128-char hex)"
                      className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg"
                    />
                    {installSignatureCheck && (
                      <p
                        className={`text-[11px] mt-1 ${
                          installSignatureCheck.ok ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        {installSignatureCheck.ok
                          ? `Valid 64-byte ${installSignatureCheck.encoding} signature format`
                          : installSignatureCheck.error}
                      </p>
                    )}
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Signing Key ID (optional)
                    </label>
                    <input
                      type="text"
                      value={ed25519KeyId}
                      onChange={(e) => setEd25519KeyId(e.target.value)}
                      placeholder="org-release-2026"
                      className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>

                {/* Live URL Resolver & SSRF Check Preview */}
                {resolvedRemotePreview && (
                  <div
                    className={`rounded-lg border p-3.5 text-xs space-y-1 ${
                      resolvedRemotePreview.ok
                        ? 'bg-emerald-50/60 border-emerald-200 text-emerald-900'
                        : 'bg-red-50 border-red-200 text-red-800'
                    }`}
                  >
                    {resolvedRemotePreview.ok ? (
                      <>
                        <div className="font-semibold flex items-center gap-1.5">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                          Resolved Archive URL ({resolvedRemotePreview.provider})
                        </div>
                        <div className="font-mono break-all text-[11px] text-slate-700">
                          {resolvedRemotePreview.resolvedZipUrl}
                        </div>
                        {(resolvedRemotePreview.branch || resolvedRemotePreview.subpath) && (
                          <div className="text-[11px] text-slate-600">
                            {resolvedRemotePreview.branch && (
                              <span className="mr-3">
                                Ref: <code className="font-mono">{resolvedRemotePreview.branch}</code>
                              </span>
                            )}
                            {resolvedRemotePreview.subpath && (
                              <span>
                                Subpath: <code className="font-mono">{resolvedRemotePreview.subpath}</code>
                              </span>
                            )}
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="flex items-center gap-1.5 font-medium">
                        <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                        <span>{resolvedRemotePreview.error}</span>
                      </div>
                    )}
                  </div>
                )}

                <label className="inline-flex items-center gap-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={activateAfterInstall}
                    onChange={(e) => setActivateAfterInstall(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Enable plugin immediately after install (default off)
                </label>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={!resolvedRemotePreview?.ok || !activeHost || installing}
                    onClick={() => handleRemoteInstall(true)}
                    className="h-9 px-4 bg-white hover:bg-slate-50 disabled:opacity-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg"
                  >
                    Fetch & Inspect (Dry Run)
                  </button>
                  <button
                    type="button"
                    disabled={!resolvedRemotePreview?.ok || !activeHost || installing}
                    onClick={() => handleRemoteInstall(false)}
                    className="h-9 px-4 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    {installing ? 'Installing...' : 'Fetch & Install Plugin'}
                  </button>
                </div>
              </div>
            )}

            {remoteInspection !== null && (
              <div className="border-t border-slate-200 pt-4 space-y-2">
                <div className="text-xs font-semibold text-slate-900">Remote Inspection Result</div>
                <pre className="bg-slate-950 text-slate-100 rounded-lg p-3 text-xs font-mono max-h-72 overflow-auto">
                  {JSON.stringify(remoteInspection, null, 2)}
                </pre>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: CATALOG & REGISTRY */}
      {subTab === 'registry' && (
        <div className="space-y-5">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <PackageSearch className="w-4 h-4 text-blue-600" />
                  <h2 className="text-sm font-semibold text-slate-900">
                    {registryFeed?.name || 'Static JSON Plugin Registry'}
                  </h2>
                  <code className="text-[11px] font-mono bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded">
                    papihost.plugin_registry/v1
                  </code>
                </div>
                <p className="text-xs text-slate-600 mt-1">
                  {registryFeed?.description ||
                    'Browse curated plugins with verified SHA-256 digests and check connected PHP hosts for SemVer upgrades.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <a
                  href="/api/plugins/registry"
                  target="_blank"
                  rel="noreferrer"
                  className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg inline-flex items-center gap-1.5"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  /api/plugins/registry
                </a>
                <button
                  type="button"
                  onClick={() => setShowRegistryJson((v) => !v)}
                  className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg"
                >
                  {showRegistryJson ? 'Hide Feed JSON' : 'Inspect Feed JSON'}
                </button>
              </div>
            </div>

            {/* Filter & Host Update Checker Row */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pt-2 border-t border-slate-100">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={registrySearch}
                  onChange={(e) => setRegistrySearch(e.target.value)}
                  placeholder="Search catalog plugins..."
                  className="h-9 w-56 px-3 text-xs bg-white border border-slate-300 rounded-lg"
                />
                <select
                  value={registryCategory}
                  onChange={(e) => setRegistryCategory(e.target.value)}
                  className="h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-700"
                >
                  <option value="all">All categories</option>
                  <option value="site-app">Site Apps (plugin_site)</option>
                  <option value="security">Security</option>
                  <option value="frontend">Frontend</option>
                  <option value="seo">SEO</option>
                  <option value="observability">Observability</option>
                  <option value="analytics">Analytics</option>
                  <option value="compliance">Compliance</option>
                  <option value="i18n">i18n / Locales</option>
                  <option value="search">Search</option>
                  <option value="cms">CMS &amp; Collections</option>
                  <option value="auth">Auth &amp; Members</option>
                  <option value="commerce">Commerce</option>
                  <option value="performance">Performance &amp; Cache</option>
                  <option value="community">Community</option>
                </select>
              </div>

              {activeHost && (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="url"
                    value={remoteRegistryUrl}
                    onChange={(e) => setRemoteRegistryUrl(e.target.value)}
                    placeholder="Optional remote HTTPS registry.json URL..."
                    className="h-9 w-64 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg"
                  />
                  <button
                    type="button"
                    disabled={checkingUpdates}
                    onClick={handleCheckHostUpdates}
                    className="h-9 px-3.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdates ? 'animate-spin' : ''}`} />
                    {checkingUpdates ? 'Checking...' : 'Check Host Updates'}
                  </button>
                </div>
              )}
            </div>

            {showRegistryJson && registryFeed && (
              <pre className="bg-slate-950 text-slate-100 rounded-lg p-3.5 text-xs font-mono max-h-72 overflow-auto">
                {JSON.stringify(registryFeed, null, 2)}
              </pre>
            )}

            {hostUpdateReport !== null && (
              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-slate-800">Remote Host SemVer Update Check</div>
                <pre className="bg-slate-950 text-slate-100 rounded-lg p-3 text-xs font-mono max-h-60 overflow-auto">
                  {JSON.stringify(hostUpdateReport, null, 2)}
                </pre>
              </div>
            )}
          </div>

          {registryLoading ? (
            <div className="text-sm text-slate-500 py-8 text-center">Loading plugin registry feed...</div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {filteredRegistryPlugins.map((entry) => {
                const installed = installedBySlug.get(entry.slug);
                const hasUpdate = installed
                  ? isUpdateAvailable(
                      installed.active_version || installed.manifest?.version || '',
                      entry.version
                    )
                  : false;

                return (
                  <div
                    key={entry.slug}
                    className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4"
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-semibold text-slate-900">{entry.name}</h3>
                          <code className="text-xs font-mono text-slate-500">
                            {entry.slug}@{entry.version}
                          </code>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {entry.category && (
                            <span className="text-[11px] font-medium uppercase tracking-wide text-slate-600 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded">
                              {entry.category}
                            </span>
                          )}
                          {hasUpdate && (
                            <span className="text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
                              Update Available
                            </span>
                          )}
                          {installed && !hasUpdate && (
                            <span className="text-[11px] font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">
                              Installed
                            </span>
                          )}
                        </div>
                      </div>

                      <p className="text-xs text-slate-600 leading-relaxed">{entry.description}</p>

                      <div className="text-[11px] text-slate-500 space-y-1 bg-slate-50 border border-slate-200 rounded-lg p-2.5 font-mono">
                        <div className="truncate">
                          SHA-256: <span className="text-slate-800">{entry.sha256 || 'unpinned'}</span>
                        </div>
                        <div>
                          Signature:{' '}
                          <span className={entry.signature ? 'text-blue-700 font-semibold' : 'text-slate-600'}>
                            {entry.signature
                              ? `Ed25519 Signed${entry.signature_key_id ? ` (${entry.signature_key_id})` : ''}`
                              : 'Unsigned (Dual-Mode compatible)'}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
                      <a
                        href={entry.download_url}
                        download={`${entry.slug}-${entry.version}.zip`}
                        className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg inline-flex items-center gap-1.5"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download .zip
                      </a>
                      {activeHost && (
                        <button
                          type="button"
                          disabled={installingRegistrySlug === entry.slug}
                          onClick={() => handleInstallFromRegistry(entry)}
                          className="h-8 px-3 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 ml-auto"
                        >
                          <Upload className="w-3.5 h-3.5" />
                          {installingRegistrySlug === entry.slug
                            ? 'Installing...'
                            : hasUpdate
                              ? `Upgrade to ${entry.version}`
                              : 'Install to Host'}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB: ECOSYSTEM STACKS (FRAMEWORK + PLUGINS + SITE APPS) */}
      {subTab === 'ecosystems' && (
        <EcosystemShowcasePanel
          examples={examples}
          activeHost={activeHost}
          installingExampleId={installingExampleId}
          onInspectPlugin={(slug, initialFile) => {
            const match = examples.find((item) => item.slug === slug || item.id === slug);
            if (!match) return;
            setExampleTypeFilter('all');
            setPreviewExampleId(match.id);
            setPreviewFileTab(
              initialFile && match.files[initialFile] ? initialFile : 'plugin.json'
            );
            setSubTab('examples');
          }}
          onInstallPlugin={(example) => handleInstallExampleToHost(example)}
        />
      )}

      {/* TAB 4: EXAMPLE PLUGINS */}
      {subTab === 'examples' && (
        <div className="space-y-5">
          {/* Quick filter bar to isolate downloadable Site Apps vs Host Plugins */}
          <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-xl px-4 py-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'all', label: `All Examples (${examples.length})` },
                  {
                    id: 'site-app',
                    label: `Site Apps v1.1 (${examples.filter((e) => Boolean(e.manifest?.site)).length})`,
                  },
                  {
                    id: 'plugin',
                    label: `Host & Domain Plugins (${examples.filter((e) => !e.manifest?.site).length})`,
                  },
                ] as Array<{ id: 'all' | 'site-app' | 'plugin'; label: string }>
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setExampleTypeFilter(f.id)}
                  className={`h-8 px-3 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
                    exampleTypeFilter === f.id
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setSubTab('ecosystems')}
              className="text-xs font-medium text-blue-600 hover:underline inline-flex items-center gap-1"
            >
              <Layers className="w-3.5 h-3.5" />
              View Combined Ecosystem Stacks ({ECOSYSTEM_SHOWCASES.length})
            </button>
          </div>

          {/* Source Preview Panel positioned ABOVE the card grid for immediate visibility */}
          {previewExample && (
            <div className="bg-white border border-blue-200 rounded-xl p-5 space-y-3 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Code2 className="w-4 h-4 text-blue-600" />
                  <h2 className="text-sm font-semibold text-slate-900">
                    Source Preview: {previewExample.name}{' '}
                    <code className="font-mono text-xs text-slate-500">
                      ({previewExample.slug}@{previewExample.version})
                    </code>
                  </h2>
                </div>
                <div className="flex items-center gap-2">
                  <a
                    href={previewExample.zipUrl}
                    download={`${previewExample.slug}-${previewExample.version}.zip`}
                    className="h-8 px-3 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download .zip
                  </a>
                  <button
                    type="button"
                    onClick={() => {
                      setManifestText(previewExample.files['plugin.json'] || '');
                      setPhpCodeText(previewExample.files['plugin.php'] || '');
                      setSubTab('validator');
                    }}
                    className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg"
                  >
                    Load in Validator
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewExampleId(null)}
                    className="h-8 px-2.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-600 text-xs font-medium rounded-lg inline-flex items-center gap-1"
                  >
                    <X className="w-3.5 h-3.5" />
                    Close Preview
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-1 border-b border-slate-200 overflow-x-auto">
                {Object.keys(previewExample.files).map((fname) => (
                  <button
                    key={fname}
                    type="button"
                    onClick={() => setPreviewFileTab(fname)}
                    className={`px-3 py-1.5 text-xs font-mono border-b-2 transition-colors whitespace-nowrap ${
                      previewFileTab === fname
                        ? 'border-blue-600 text-blue-700 font-semibold'
                        : 'border-transparent text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    {fname}
                  </button>
                ))}
              </div>

              <pre className="bg-slate-950 text-slate-100 rounded-lg p-4 text-xs font-mono max-h-80 overflow-auto leading-relaxed">
                {previewExample.files[previewFileTab] || ''}
              </pre>
            </div>
          )}

          {examplesLoading ? (
            <div className="text-sm text-slate-500 py-8 text-center">Loading example plugins...</div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {examples
                .filter((ex) => {
                  if (exampleTypeFilter === 'site-app') return Boolean(ex.manifest?.site);
                  if (exampleTypeFilter === 'plugin') return !ex.manifest?.site;
                  return true;
                })
                .map((ex) => (
                <div
                  key={ex.id}
                  className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-slate-900">{ex.name}</h3>
                        <code className="text-xs font-mono text-slate-500">
                          {ex.slug}@{ex.version}
                        </code>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {ex.manifest?.site && (
                          <span className="text-[11px] font-medium text-violet-800 bg-violet-50 border border-violet-200 px-2 py-0.5 rounded">
                            Site App v1.1
                          </span>
                        )}
                        <span className="text-[11px] font-medium uppercase tracking-wide text-slate-600 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded">
                          {ex.category}
                        </span>
                      </div>
                    </div>

                    <p className="text-xs text-slate-600 leading-relaxed">{ex.summary}</p>

                    <div className="flex flex-wrap gap-1.5">
                      {ex.highlights.map((h) => (
                        <span
                          key={h}
                          className="text-[11px] bg-slate-50 border border-slate-200 text-slate-700 px-2 py-0.5 rounded"
                        >
                          {h}
                        </span>
                      ))}
                    </div>

                    <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-2.5">
                      <span className="font-semibold text-slate-800">How to test: </span>
                      {ex.testScenario}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
                    <a
                      href={ex.zipUrl}
                      download={`${ex.slug}-${ex.version}.zip`}
                      className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg inline-flex items-center gap-1.5"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download .zip
                    </a>
                    <button
                      type="button"
                      onClick={() => {
                        setPreviewExampleId(ex.id);
                        setPreviewFileTab('plugin.json');
                      }}
                      className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg inline-flex items-center gap-1.5"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      Inspect Source
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setManifestText(ex.files['plugin.json'] || '');
                        setPhpCodeText(ex.files['plugin.php'] || '');
                        setSubTab('validator');
                      }}
                      className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg inline-flex items-center gap-1.5"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      Validator
                    </button>
                    {activeHost && (
                      <button
                        type="button"
                        disabled={installingExampleId === ex.id}
                        onClick={() => handleInstallExampleToHost(ex)}
                        className="h-8 px-3 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 ml-auto"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        {installingExampleId === ex.id ? 'Installing...' : 'Install to Host'}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: VALIDATOR & BEST PRACTICES */}
      {subTab === 'validator' && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Manifest & Static PHP Security Workbench
                </h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  Validate <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">plugin.json</code> Schema v1.0 / v1.1 (including Site App <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">site</code> blocks) and scan <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">plugin.php</code> for blocked PHP primitives before packaging a <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">.zip</code> archive.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setManifestText(JSON.stringify(STARTER_PLUGIN_MANIFEST, null, 2));
                    setPhpCodeText(STARTER_PHP_CODE);
                    setServerValidateResult(null);
                  }}
                  className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg"
                >
                  Load Starter
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setManifestText(JSON.stringify(SITE_APP_STARTER_MANIFEST, null, 2));
                    setPhpCodeText(STARTER_PHP_CODE);
                    setServerValidateResult(null);
                  }}
                  className="h-8 px-3 bg-violet-50 hover:bg-violet-100 border border-violet-300 text-violet-800 text-xs font-medium rounded-lg"
                >
                  Load Site App v1.1
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPhpCodeText(UNSAFE_SAMPLE_PHP);
                    setServerValidateResult(null);
                  }}
                  className="h-8 px-3 bg-white hover:bg-amber-50 border border-amber-300 text-amber-800 text-xs font-medium rounded-lg"
                >
                  Test Unsafe PHP
                </button>
                {activeHost && (
                  <button
                    type="button"
                    disabled={serverValidating}
                    onClick={handleServerValidate}
                    className="h-8 px-3 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-medium rounded-lg"
                  >
                    {serverValidating ? 'Validating...' : 'Run PHP Host Scan'}
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-mono font-medium text-slate-700">
                  plugin.json
                </label>
                <textarea
                  rows={14}
                  value={manifestText}
                  onChange={(e) => setManifestText(e.target.value)}
                  className="w-full p-3 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-mono font-medium text-slate-700">
                  plugin.php
                </label>
                <textarea
                  rows={14}
                  value={phpCodeText}
                  onChange={(e) => setPhpCodeText(e.target.value)}
                  className="w-full p-3 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                />
              </div>
            </div>

            {/* Live Validation & Security Results */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div
                className={`rounded-lg border p-4 text-xs space-y-2 ${
                  localValidation.ok
                    ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                    : 'bg-red-50 border-red-200 text-red-900'
                }`}
              >
                <div className="font-semibold flex items-center gap-1.5">
                  {localValidation.ok ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-red-700" />
                  )}
                  <span>
                    Manifest Schema {localValidation.normalized?.schema_version || 'v1.0 / v1.1'}:{' '}
                    {localValidation.ok ? 'Valid' : `${localValidation.errors.length} Error(s)`}
                  </span>
                </div>
                {localValidation.errors.length > 0 && (
                  <ul className="list-disc pl-4 space-y-1">
                    {localValidation.errors.map((e, i) => (
                      <li key={i}>{e}</li>
                    ))}
                  </ul>
                )}
                {localValidation.warnings.length > 0 && (
                  <ul className="list-disc pl-4 space-y-1 text-amber-800">
                    {localValidation.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                )}
                {localValidation.ok && localValidation.normalized && (
                  <div className="space-y-1 text-emerald-800">
                    <div>
                      Normalized slug <code className="font-mono">{localValidation.normalized.slug}</code> · PHP{' '}
                      {localValidation.normalized.min_php}+ ·{' '}
                      {localValidation.normalized.capabilities.length} capability(s)
                    </div>
                    {localValidation.normalized.site && (
                      <div className="text-violet-900 font-mono text-[11px]">
                        Site App: docroot=/{localValidation.normalized.site.docroot} · mount=
                        {localValidation.normalized.site.mount_prefix || '/api'} · storage=
                        {localValidation.normalized.site.isolated_storage || 'per_domain'}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div
                className={`rounded-lg border p-4 text-xs space-y-2 ${
                  localPhpScan.blocked
                    ? 'bg-red-50 border-red-200 text-red-900'
                    : localPhpScan.findings.length > 0
                      ? 'bg-amber-50 border-amber-200 text-amber-900'
                      : 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                }`}
              >
                <div className="font-semibold flex items-center gap-1.5">
                  {localPhpScan.blocked ? (
                    <ShieldAlert className="w-4 h-4 text-red-700" />
                  ) : (
                    <ShieldCheck className="w-4 h-4 text-emerald-700" />
                  )}
                  <span>
                    Static PHP Security Scan: {localPhpScan.blocked ? 'BLOCKED' : localPhpScan.risk_level.toUpperCase()}
                  </span>
                </div>
                {localPhpScan.findings.length === 0 ? (
                  <div>No blocked or high-risk PHP primitives detected.</div>
                ) : (
                  <ul className="space-y-1">
                    {localPhpScan.findings.map((f, idx) => (
                      <li key={idx} className="font-mono text-[11px]">
                        [{f.severity.toUpperCase()}] line {f.line} ({f.rule}): {f.message}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            {serverValidateResult !== null && (
              <pre className="bg-slate-950 text-slate-100 rounded-lg p-3 text-xs font-mono max-h-56 overflow-auto">
                {JSON.stringify(serverValidateResult, null, 2)}
              </pre>
            )}
          </div>

          {/* Ed25519 Archive Signing CLI & Wire-Format Checker */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-blue-600" />
              <h2 className="text-sm font-semibold text-slate-900">
                Ed25519 Archive Signing CLI &amp; Key/Signature Format Checker
              </h2>
            </div>
            <p className="text-xs text-slate-600">
              Sign plugin <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">.zip</code> archives offline using PHP <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">ext-sodium</code> and register only the 32-byte public key inside <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">config/config.php</code> under <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">plugins.signing.trusted_public_keys</code>.
            </p>
            <pre className="bg-slate-950 text-slate-100 rounded-lg p-3.5 text-xs font-mono overflow-x-auto leading-relaxed">
{`# 1. Generate an Ed25519 keypair (store private key strictly in CI/CD secrets)
php php-src/bin/plugin_sign.php keygen

# 2. Produce a 64-byte detached signature over a release ZIP archive
php php-src/bin/plugin_sign.php sign dist/my-plugin-1.0.0.zip <PRIVATE_KEY_BASE64>

# 3. Verify locally before publishing to your registry.json feed
php php-src/bin/plugin_sign.php verify dist/my-plugin-1.0.0.zip <SIGNATURE_BASE64> <PUBLIC_KEY_BASE64>`}
            </pre>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-700">
                  Check 32-Byte Ed25519 Public Key Format (base64 / base64url / hex)
                </label>
                <input
                  type="text"
                  value={pubKeyCheckInput}
                  onChange={(e) => setPubKeyCheckInput(e.target.value)}
                  placeholder="Paste 32-byte public key to verify encoding..."
                  className="w-full h-9 px-3 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg"
                />
                {pubKeyFormatCheck && (
                  <p
                    className={`text-xs ${
                      pubKeyFormatCheck.ok ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {pubKeyFormatCheck.ok
                      ? `Valid 32-byte ${pubKeyFormatCheck.encoding} public key ready for config.php`
                      : pubKeyFormatCheck.error}
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-700">
                  Check 64-Byte Detached Signature Format (base64 / base64url / hex)
                </label>
                <input
                  type="text"
                  value={sigCheckInput}
                  onChange={(e) => setSigCheckInput(e.target.value)}
                  placeholder="Paste 64-byte detached signature to verify encoding..."
                  className="w-full h-9 px-3 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg"
                />
                {sigFormatCheck && (
                  <p
                    className={`text-xs ${
                      sigFormatCheck.ok ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {sigFormatCheck.ok
                      ? `Valid 64-byte ${sigFormatCheck.encoding} detached signature`
                      : sigFormatCheck.error}
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Best Practices Reference Card */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900">
              Production Best Practices for Shared-Hosting PHP Plugins
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {BEST_PRACTICES.map((item) => (
                <div
                  key={item.title}
                  className="border border-slate-200 rounded-lg p-3.5 bg-slate-50/60 space-y-1"
                >
                  <div className="text-xs font-semibold text-slate-900">{item.title}</div>
                  <p className="text-xs text-slate-600 leading-relaxed">{item.detail}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
