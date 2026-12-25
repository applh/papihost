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
  STARTER_PLUGIN_MANIFEST,
  validatePluginManifest,
  type ManifestValidationResult,
  type PhpSecurityScanResult,
} from '@/lib/pluginManifest';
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

interface PluginsPanelProps {
  token: string;
  activeHost: HostItem | null;
  onNavigate: (section: NavSection) => void;
}

type SubTab = 'installed' | 'install' | 'examples' | 'validator';
type InstallMode = 'upload' | 'url' | 'git';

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
    title: 'Pin Git Releases to Tags or Commit SHAs + SHA-256',
    detail:
      'Avoid tracking moving branches like main in production. Pin URL/Git installs to immutable release tags (e.g. v1.2.0) and supply an expected SHA-256 digest.',
  },
  {
    title: 'Least-Privilege Capabilities & Namespaced MCP Tools',
    detail:
      'Declare only the capabilities the plugin actually calls. Prefix every custom MCP tool with plugin_<slug>_ and mark read-only tools accurately so read-only hosts stay safe.',
  },
  {
    title: 'Store State in Isolated KV Storage, Never Inside public/',
    detail:
      'Plugins extract outside public/ under storage/plugins/installed/<slug>/<version>/. Use $ctx->kvGet()/kvSet() instead of writing files into web-accessible folders.',
  },
  {
    title: 'Keep Emergency Safe Mode & Version Rollback Ready',
    detail:
      'The runtime circuit breaker auto-disables crashing plugins after 5 errors. For immediate global isolation, set plugins.safe_mode = true or PAPIHOST_PLUGINS_SAFE_MODE=1.',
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

export default function PluginsPanel({ token, activeHost, onNavigate }: PluginsPanelProps) {
  const [subTab, setSubTab] = useState<SubTab>('installed');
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

  // Direct ZIP upload state
  const [selectedZipFile, setSelectedZipFile] = useState<File | null>(null);
  const [zipPreflight, setZipPreflight] = useState<{
    fileCount: number;
    manifestValidation: ManifestValidationResult | null;
    securityScan: PhpSecurityScanResult | null;
    error?: string;
  } | null>(null);

  // Remote URL / Git state
  const [remoteUrl, setRemoteUrl] = useState('');
  const [gitRef, setGitRef] = useState('');
  const [gitSubpath, setGitSubpath] = useState('');
  const [expectedSha256, setExpectedSha256] = useState('');
  const [remoteInspection, setRemoteInspection] = useState<unknown | null>(null);

  // Example plugins state
  const [examples, setExamples] = useState<ExamplePluginItem[]>([]);
  const [examplesLoading, setExamplesLoading] = useState(true);
  const [previewExampleId, setPreviewExampleId] = useState<string | null>(null);
  const [previewFileTab, setPreviewFileTab] = useState<'plugin.json' | 'plugin.php' | 'README.md'>('plugin.json');
  const [installingExampleId, setInstallingExampleId] = useState<string | null>(null);

  // Validator workbench state
  const [manifestText, setManifestText] = useState(JSON.stringify(STARTER_PLUGIN_MANIFEST, null, 2));
  const [phpCodeText, setPhpCodeText] = useState(STARTER_PHP_CODE);
  const [serverValidateResult, setServerValidateResult] = useState<unknown | null>(null);
  const [serverValidating, setServerValidating] = useState(false);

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

  // Client-side live validation for Validator workbench
  const localValidation = useMemo(() => validatePluginManifest(manifestText), [manifestText]);
  const localPhpScan = useMemo(
    () => scanPhpPluginFiles({ 'plugin.php': phpCodeText }),
    [phpCodeText]
  );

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
      const phpFiles: Record<string, string> = {};
      let manifestRaw: string | null = null;

      for (const entry of entries) {
        const cleanName = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
        if (cleanName === 'plugin.json' || cleanName.endsWith('/plugin.json')) {
          if (manifestRaw === null || cleanName === 'plugin.json') {
            manifestRaw = await entry.async('string');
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
          securityScan: scanPhpPluginFiles(phpFiles),
          error: 'No plugin.json manifest found inside ZIP archive.',
        });
        return;
      }

      setZipPreflight({
        fileCount: entries.length,
        manifestValidation: validatePluginManifest(manifestRaw),
        securityScan: scanPhpPluginFiles(phpFiles),
      });
    } catch (err) {
      setZipPreflight({
        fileCount: 0,
        manifestValidation: null,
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

      const result = await proxyCall('plugins.install', {
        upload_id: uploadId,
        activate: dryRun ? false : activateAfterInstall,
        dry_run: dryRun,
      });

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
                  <div className="text-xs text-slate-500">Scanner & Limits</div>
                  <div className="text-sm font-medium text-slate-900 mt-2">
                    {capabilities
                      ? `${capabilities.max_zip_mb} MB ZIP · ${capabilities.block_high_risk_php ? 'Strict Scan' : 'Warn Only'}`
                      : 'Loading...'}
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
                    Upload a plugin ZIP, fetch one from a Git repo or HTTPS URL, or try one of the 4 bundled Example Plugins.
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
                    const schemaFields = plugin.manifest?.settings_schema || [];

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
                                {plugin.slug}@{plugin.active_version}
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

                            {schemaFields.length > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (isEditing) {
                                    setEditingSettingsSlug(null);
                                  } else {
                                    setEditingSettingsSlug(plugin.slug);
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
                      Boolean(zipPreflight?.securityScan?.blocked)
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

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Expected SHA-256 Checksum (optional, recommended for production)
                  </label>
                  <input
                    type="text"
                    value={expectedSha256}
                    onChange={(e) => setExpectedSha256(e.target.value)}
                    placeholder="64-character lowercase hex digest"
                    className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg"
                  />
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

      {/* TAB 3: EXAMPLE PLUGINS */}
      {subTab === 'examples' && (
        <div className="space-y-5">
          {/* Source Preview Panel positioned ABOVE the 4-card grid for immediate visibility */}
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

              <div className="flex items-center gap-1 border-b border-slate-200">
                {(['plugin.json', 'plugin.php', 'README.md'] as const).map((fname) => (
                  <button
                    key={fname}
                    type="button"
                    onClick={() => setPreviewFileTab(fname)}
                    className={`px-3 py-1.5 text-xs font-mono border-b-2 transition-colors ${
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
              {examples.map((ex) => (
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
                      <span className="text-[11px] font-medium uppercase tracking-wide text-slate-600 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded">
                        {ex.category}
                      </span>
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
                  Validate <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">plugin.json</code> Schema v1.0 and scan <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">plugin.php</code> for blocked PHP primitives before packaging a <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">.zip</code> archive.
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
                    Manifest Schema v1.0: {localValidation.ok ? 'Valid' : `${localValidation.errors.length} Error(s)`}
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
                  <div className="text-emerald-800">
                    Normalized slug <code className="font-mono">{localValidation.normalized.slug}</code> · PHP{' '}
                    {localValidation.normalized.min_php}+ ·{' '}
                    {localValidation.normalized.capabilities.length} capability(s)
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
