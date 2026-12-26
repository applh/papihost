'use client';

import React, { useMemo, useState } from 'react';
import JSZip from 'jszip';
import {
  AlertTriangle,
  CheckCircle2,
  FolderGit2,
  Globe,
  Puzzle,
  ShieldAlert,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import {
  resolveRemotePluginUrl,
  scanPhpPluginFiles,
  validatePluginManifest,
  validateSiteAppArchiveFiles,
  type ManifestValidationResult,
  type PhpSecurityScanResult,
  type SiteAppArchiveValidationResult,
} from '@/lib/pluginManifest';
import type { DomainFormInput, PluginSiteIsolatedStorageMode } from '@/lib/domainValidation';
import type { InstalledPluginRecord, ManagedDomainRecord } from './types';

export type PluginSiteSourceMode = 'bind' | 'deploy';

export interface PluginSiteDeployDraft {
  sourceKind: 'upload' | 'url' | 'git';
  zipFile: File | null;
  remoteUrl: string;
  ref: string;
  subpath: string;
  sha256: string;
  credentialId: string;
  signature: string;
  signatureKeyId: string;
  preflight: {
    fileCount: number;
    manifestValidation: ManifestValidationResult | null;
    siteAppValidation: SiteAppArchiveValidationResult | null;
    securityScan: PhpSecurityScanResult | null;
    error?: string;
  } | null;
}

export function createEmptyPluginSiteDeployDraft(): PluginSiteDeployDraft {
  return {
    sourceKind: 'upload',
    zipFile: null,
    remoteUrl: '',
    ref: '',
    subpath: '',
    sha256: '',
    credentialId: '',
    signature: '',
    signatureKeyId: '',
    preflight: null,
  };
}

interface DomainPluginSiteSectionProps {
  form: DomainFormInput;
  editingRecord: ManagedDomainRecord | null;
  installedSiteApps: InstalledPluginRecord[];
  sourceMode: PluginSiteSourceMode;
  deployDraft: PluginSiteDeployDraft;
  onSourceModeChange: (mode: PluginSiteSourceMode) => void;
  onFormPatch: (patch: Partial<DomainFormInput>) => void;
  onDeployDraftChange: (updater: (prev: PluginSiteDeployDraft) => PluginSiteDeployDraft) => void;
}

export default function DomainPluginSiteSection({
  form,
  editingRecord,
  installedSiteApps,
  sourceMode,
  deployDraft,
  onSourceModeChange,
  onFormPatch,
  onDeployDraftChange,
}: DomainPluginSiteSectionProps) {
  const [inspectingZip, setInspectingZip] = useState(false);

  const resolvedRemote = useMemo(() => {
    if (deployDraft.sourceKind === 'upload' || !deployDraft.remoteUrl.trim()) {
      return null;
    }
    return resolveRemotePluginUrl(deployDraft.remoteUrl, deployDraft.ref, deployDraft.subpath);
  }, [deployDraft.sourceKind, deployDraft.remoteUrl, deployDraft.ref, deployDraft.subpath]);

  async function handleZipSelected(file: File | null) {
    if (!file) {
      onDeployDraftChange((prev) => ({ ...prev, zipFile: null, preflight: null }));
      return;
    }

    setInspectingZip(true);
    try {
      const zip = await JSZip.loadAsync(file);
      const entries = Object.values(zip.files).filter((entry) => !entry.dir);
      const filePaths: string[] = [];
      const phpFiles: Record<string, string> = {};
      let manifestRaw: string | null = null;
      let manifestPrefix = '';

      for (const entry of entries) {
        const clean = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
        if (!clean) continue;
        filePaths.push(clean);
        if (clean === 'plugin.json' || clean.endsWith('/plugin.json')) {
          if (manifestRaw === null || clean === 'plugin.json') {
            manifestRaw = await entry.async('string');
            manifestPrefix =
              clean === 'plugin.json' ? '' : clean.slice(0, clean.length - 'plugin.json'.length);
          }
        }
        if (/\.(php|phtml|inc)$/i.test(clean)) {
          phpFiles[clean] = await entry.async('string');
        }
      }

      const normalizedRelativePaths = manifestPrefix
        ? filePaths
            .filter((p) => p.startsWith(manifestPrefix))
            .map((p) => p.slice(manifestPrefix.length))
            .filter(Boolean)
        : filePaths;

      if (manifestRaw === null) {
        onDeployDraftChange((prev) => ({
          ...prev,
          zipFile: file,
          preflight: {
            fileCount: entries.length,
            manifestValidation: null,
            siteAppValidation: null,
            securityScan: scanPhpPluginFiles(phpFiles),
            error: 'No plugin.json manifest found inside the ZIP archive.',
          },
        }));
        return;
      }

      const manifestValidation = validatePluginManifest(manifestRaw);
      const siteAppValidation =
        manifestValidation.ok && manifestValidation.normalized
          ? validateSiteAppArchiveFiles(manifestValidation.normalized, normalizedRelativePaths)
          : null;
      const securityScan = scanPhpPluginFiles(phpFiles);

      // Auto-populate defaults from the inspected Site App manifest
      if (manifestValidation.ok && manifestValidation.normalized?.site) {
        const siteCfg = manifestValidation.normalized.site;
        onFormPatch({
          pluginSlug: manifestValidation.normalized.slug,
          pluginVersion: manifestValidation.normalized.version,
          pluginMountPrefix: siteCfg.mount_prefix ?? '/api',
          pluginDynamicFallback: Boolean(siteCfg.dynamic_fallback),
          pluginCacheHtml: Boolean(siteCfg.cache_html),
          pluginIsolatedStorage: siteCfg.isolated_storage ?? 'per_domain',
          zipSpaFallback: Boolean(siteCfg.spa_fallback),
        });
      }

      onDeployDraftChange((prev) => ({
        ...prev,
        zipFile: file,
        preflight: {
          fileCount: entries.length,
          manifestValidation,
          siteAppValidation,
          securityScan,
          error:
            manifestValidation.ok && !manifestValidation.normalized?.site
              ? 'This plugin.json does not declare a "site" block (schema_version 1.1 + "site_app" capability required).'
              : undefined,
        },
      }));
    } catch (err) {
      onDeployDraftChange((prev) => ({
        ...prev,
        zipFile: file,
        preflight: {
          fileCount: 0,
          manifestValidation: null,
          siteAppValidation: null,
          securityScan: null,
          error: err instanceof Error ? err.message : 'Unable to parse ZIP archive.',
        },
      }));
    } finally {
      setInspectingZip(false);
    }
  }

  return (
    <div className="space-y-4 border border-slate-200 rounded-lg p-4 bg-slate-50/50">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
            <Puzzle className="w-3.5 h-3.5 text-violet-600" />
            <span>Site App Configuration (Hybrid Plugin + Static Bundle)</span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Serve immutable static assets from <code className="font-mono">site.zip</code> and execute pinned PHP plugin endpoints under a clean API mount prefix with per-domain SQLite &amp; KV isolation.
          </p>
        </div>

        {/* Source Mode Switch: Bind vs Deploy */}
        <div
          role="tablist"
          aria-label="Site App source mode"
          className="inline-grid grid-cols-2 border border-slate-300 rounded-lg overflow-hidden bg-white shrink-0"
        >
          <button
            type="button"
            role="tab"
            aria-selected={sourceMode === 'bind'}
            onClick={() => onSourceModeChange('bind')}
            className={`h-8 px-3 text-xs font-medium transition-colors whitespace-nowrap ${
              sourceMode === 'bind'
                ? 'bg-slate-900 text-white'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            Bind Existing App
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={sourceMode === 'deploy'}
            onClick={() => onSourceModeChange('deploy')}
            className={`h-8 px-3 text-xs font-medium border-l border-slate-300 transition-colors whitespace-nowrap ${
              sourceMode === 'deploy'
                ? 'bg-slate-900 text-white'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            Deploy ZIP / URL
          </button>
        </div>
      </div>

      {editingRecord?.mode === 'plugin_site' && editingRecord.plugin_slug && (
        <div className="rounded-lg border border-violet-200 bg-violet-50/70 px-3 py-2 text-xs text-violet-900 flex flex-wrap items-center justify-between gap-2">
          <span>
            Currently bound to{' '}
            <code className="font-mono font-semibold">
              {editingRecord.plugin_slug}@{editingRecord.plugin_version || 'active'}
            </code>
            {editingRecord.plugin_previous_version ? (
              <span className="text-violet-700">
                {' '}
                (rollback ready: <code className="font-mono">{editingRecord.plugin_previous_version}</code>)
              </span>
            ) : null}
          </span>
          <span className="font-mono text-[11px] text-violet-700">
            mount: {editingRecord.plugin_mount_prefix || '/api'} ·{' '}
            {editingRecord.plugin_isolated_storage || 'per_domain'}
          </span>
        </div>
      )}

      {sourceMode === 'bind' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="domain-plugin-slug"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Installed Site App Slug
            </label>
            <input
              id="domain-plugin-slug"
              type="text"
              value={form.pluginSlug ?? ''}
              onChange={(e) => onFormPatch({ pluginSlug: e.target.value })}
              placeholder="site-app-starter"
              className="w-full h-9 px-3 text-sm font-mono bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
            />
            {installedSiteApps.length > 0 ? (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-slate-500">Installed:</span>
                {installedSiteApps.map((p) => {
                  const ver = p.active_version || p.manifest.version || '';
                  return (
                    <button
                      key={p.slug}
                      type="button"
                      onClick={() =>
                        onFormPatch({
                          pluginSlug: p.slug,
                          pluginVersion: ver,
                          pluginMountPrefix: p.manifest.site?.mount_prefix ?? '/api',
                          pluginDynamicFallback: Boolean(p.manifest.site?.dynamic_fallback),
                          pluginCacheHtml: Boolean(p.manifest.site?.cache_html),
                          pluginIsolatedStorage: p.manifest.site?.isolated_storage ?? 'per_domain',
                          zipSpaFallback: Boolean(p.manifest.site?.spa_fallback),
                        })
                      }
                      className="text-[11px] font-mono px-2 py-0.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700"
                    >
                      {ver ? `${p.slug}@${ver}` : p.slug}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="mt-1 text-[11px] text-slate-500">
                Enter an installed Site App plugin slug (e.g.{' '}
                <button
                  type="button"
                  onClick={() => onFormPatch({ pluginSlug: 'site-app-starter', pluginVersion: '1.0.0' })}
                  className="font-mono text-blue-600 hover:underline"
                >
                  site-app-starter
                </button>
                ) to bind in 1-to-many mode.
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="domain-plugin-version"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Pinned SemVer Version (optional)
            </label>
            <input
              id="domain-plugin-version"
              type="text"
              value={form.pluginVersion ?? ''}
              onChange={(e) => onFormPatch({ pluginVersion: e.target.value })}
              placeholder="1.0.0 (defaults to active version)"
              className="w-full h-9 px-3 text-sm font-mono bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
            />
            <p className="mt-1 text-[11px] text-slate-500">
              Pinning lets staging domains test v2.0.0 while production stays on v1.0.0.
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-3 bg-white border border-slate-200 rounded-lg p-3.5">
          {/* Sub-mode for Deploy: Upload ZIP | HTTPS URL | Git Repo */}
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: 'upload', label: 'Upload Site App .zip', icon: Upload },
                { id: 'url', label: 'Direct HTTPS .zip URL', icon: Globe },
                { id: 'git', label: 'Git Repository', icon: FolderGit2 },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon;
              const active = deployDraft.sourceKind === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() =>
                    onDeployDraftChange((prev) => ({
                      ...prev,
                      sourceKind: opt.id,
                    }))
                  }
                  className={`h-8 px-3 rounded-md border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                    active
                      ? 'bg-blue-50 border-blue-600 text-blue-800'
                      : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>

          {deployDraft.sourceKind === 'upload' ? (
            <div className="space-y-2.5">
              <div>
                <label
                  htmlFor="domain-site-app-zip-input"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Select Site App <code className="font-mono">.zip</code> (Schema v1.1 with <code className="font-mono">site</code> block)
                </label>
                <input
                  id="domain-site-app-zip-input"
                  type="file"
                  accept=".zip,application/zip"
                  onChange={(e) => void handleZipSelected(e.target.files?.[0] || null)}
                  className="block w-full text-xs text-slate-700 file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border file:border-slate-300 file:text-xs file:font-medium file:bg-slate-50 file:text-slate-700 hover:file:bg-slate-100"
                />
              </div>

              {inspectingZip && (
                <div className="text-xs text-slate-500">
                  Inspecting plugin.json, static docroot separation, and PHP security rules...
                </div>
              )}

              {deployDraft.preflight && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1.5 text-xs">
                  <div className="font-semibold text-slate-900">
                    Site App Pre-Flight Check ({deployDraft.preflight.fileCount} files)
                  </div>
                  {deployDraft.preflight.error && (
                    <div className="text-red-700 flex items-start gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{deployDraft.preflight.error}</span>
                    </div>
                  )}
                  {deployDraft.preflight.manifestValidation && (
                    <div
                      className={
                        deployDraft.preflight.manifestValidation.ok
                          ? 'text-emerald-700 flex items-center gap-1.5'
                          : 'text-red-700'
                      }
                    >
                      {deployDraft.preflight.manifestValidation.ok ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 inline mr-1" />
                      )}
                      <span>
                        {deployDraft.preflight.manifestValidation.ok &&
                        deployDraft.preflight.manifestValidation.normalized
                          ? `Manifest valid: ${deployDraft.preflight.manifestValidation.normalized.slug}@${deployDraft.preflight.manifestValidation.normalized.version} (schema ${deployDraft.preflight.manifestValidation.normalized.schema_version})`
                          : `Manifest errors: ${deployDraft.preflight.manifestValidation.errors.join(' ')}`}
                      </span>
                    </div>
                  )}
                  {deployDraft.preflight.siteAppValidation && (
                    <div
                      className={
                        deployDraft.preflight.siteAppValidation.ok
                          ? 'text-emerald-700 flex items-center gap-1.5'
                          : 'text-red-700'
                      }
                    >
                      {deployDraft.preflight.siteAppValidation.ok ? (
                        <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <ShieldAlert className="w-3.5 h-3.5 shrink-0 inline mr-1" />
                      )}
                      <span>
                        {deployDraft.preflight.siteAppValidation.ok
                          ? `Static/PHP separation verified: ${deployDraft.preflight.siteAppValidation.staticFilesCount} static asset(s) under /${deployDraft.preflight.manifestValidation?.normalized?.site?.docroot ?? 'site'}`
                          : `Site App bundle errors: ${deployDraft.preflight.siteAppValidation.errors.join(' ')}`}
                      </span>
                    </div>
                  )}
                  {deployDraft.preflight.securityScan && (
                    <div
                      className={
                        deployDraft.preflight.securityScan.blocked
                          ? 'text-red-700 font-medium'
                          : 'text-slate-700'
                      }
                    >
                      PHP Static Scan ({deployDraft.preflight.securityScan.files_scanned} file(s)): risk{' '}
                      <code className="font-mono">{deployDraft.preflight.securityScan.risk_level}</code>
                      {deployDraft.preflight.securityScan.findings.length > 0
                        ? ` — ${deployDraft.preflight.securityScan.findings.length} finding(s)`
                        : ' (clean)'}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div>
                <label
                  htmlFor="domain-site-app-remote-url"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  {deployDraft.sourceKind === 'git'
                    ? 'Git Repository URL (HTTPS)'
                    : 'Direct Site App .zip URL (HTTPS)'}
                </label>
                <input
                  id="domain-site-app-remote-url"
                  type="url"
                  value={deployDraft.remoteUrl}
                  onChange={(e) =>
                    onDeployDraftChange((prev) => ({ ...prev, remoteUrl: e.target.value }))
                  }
                  placeholder={
                    deployDraft.sourceKind === 'git'
                      ? 'https://github.com/org/my-site-app/tree/v1.0.0'
                      : 'https://github.com/org/my-site-app/releases/download/v1.0.0/site-app.zip'
                  }
                  className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {deployDraft.sourceKind === 'git' && (
                  <>
                    <div>
                      <label
                        htmlFor="domain-site-app-ref"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Branch / Tag Ref
                      </label>
                      <input
                        id="domain-site-app-ref"
                        type="text"
                        value={deployDraft.ref}
                        onChange={(e) =>
                          onDeployDraftChange((prev) => ({ ...prev, ref: e.target.value }))
                        }
                        placeholder="v1.0.0"
                        className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="domain-site-app-subpath"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Subpath (optional)
                      </label>
                      <input
                        id="domain-site-app-subpath"
                        type="text"
                        value={deployDraft.subpath}
                        onChange={(e) =>
                          onDeployDraftChange((prev) => ({ ...prev, subpath: e.target.value }))
                        }
                        placeholder="apps/notes"
                        className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg"
                      />
                    </div>
                  </>
                )}
                <div>
                  <label
                    htmlFor="domain-site-app-sha256"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Expected SHA-256 (optional)
                  </label>
                  <input
                    id="domain-site-app-sha256"
                    type="text"
                    value={deployDraft.sha256}
                    onChange={(e) =>
                      onDeployDraftChange((prev) => ({ ...prev, sha256: e.target.value }))
                    }
                    placeholder="64-char hex digest"
                    className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              {resolvedRemote && (
                <div
                  className={`rounded-md border px-3 py-2 text-xs ${
                    resolvedRemote.ok
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-red-50 border-red-200 text-red-800'
                  }`}
                >
                  {resolvedRemote.ok ? (
                    <span className="font-mono break-all">
                      Resolved ({resolvedRemote.provider}): {resolvedRemote.resolvedZipUrl}
                    </span>
                  ) : (
                    <span>{resolvedRemote.error}</span>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Optional Ed25519 Signature & Credential */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
            <div>
              <label
                htmlFor="domain-site-app-signature"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Ed25519 Signature (optional)
              </label>
              <input
                id="domain-site-app-signature"
                type="text"
                value={deployDraft.signature}
                onChange={(e) =>
                  onDeployDraftChange((prev) => ({ ...prev, signature: e.target.value }))
                }
                placeholder="64-byte base64 or hex"
                className="w-full h-8 px-2.5 text-xs font-mono bg-white border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label
                htmlFor="domain-site-app-key-id"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Signing Key ID (optional)
              </label>
              <input
                id="domain-site-app-key-id"
                type="text"
                value={deployDraft.signatureKeyId}
                onChange={(e) =>
                  onDeployDraftChange((prev) => ({ ...prev, signatureKeyId: e.target.value }))
                }
                placeholder="org-release-2026"
                className="w-full h-8 px-2.5 text-xs font-mono bg-white border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label
                htmlFor="domain-site-app-cred-id"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Git Credential ID (optional)
              </label>
              <input
                id="domain-site-app-cred-id"
                type="text"
                value={deployDraft.credentialId}
                onChange={(e) =>
                  onDeployDraftChange((prev) => ({ ...prev, credentialId: e.target.value }))
                }
                placeholder="github-private"
                className="w-full h-8 px-2.5 text-xs font-mono bg-white border border-slate-300 rounded-md"
              />
            </div>
          </div>
        </div>
      )}

      {/* Runtime Mount & Storage Isolation Controls */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label
            htmlFor="domain-plugin-mount-prefix"
            className="block text-xs font-medium text-slate-700 mb-1"
          >
            API Mount Prefix
          </label>
          <input
            id="domain-plugin-mount-prefix"
            type="text"
            value={form.pluginMountPrefix ?? '/api'}
            onChange={(e) => onFormPatch({ pluginMountPrefix: e.target.value })}
            placeholder="/api"
            className="w-full h-9 px-3 text-sm font-mono bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
          />
          <p className="mt-1 text-[11px] text-slate-500">
            Must start with <code className="font-mono">/</code>; reserved prefixes (<code className="font-mono">/_forms</code>, <code className="font-mono">/_plugins</code>, <code className="font-mono">/mcp</code>) are blocked.
          </p>
        </div>

        <div>
          <label
            htmlFor="domain-plugin-isolated-storage"
            className="block text-xs font-medium text-slate-700 mb-1"
          >
            Storage Isolation
          </label>
          <select
            id="domain-plugin-isolated-storage"
            value={form.pluginIsolatedStorage ?? 'per_domain'}
            onChange={(e) =>
              onFormPatch({
                pluginIsolatedStorage: e.target.value as PluginSiteIsolatedStorageMode,
              })
            }
            className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
          >
            <option value="per_domain">Per-Domain Isolated SQLite &amp; KV (Recommended)</option>
            <option value="shared">Shared Plugin SQLite &amp; KV Across Domains</option>
          </select>
          <p className="mt-1 text-[11px] text-slate-500">
            Upgrades snapshot SQLite (<code className="font-mono">.sqlite.bak</code>) before running <code className="font-mono">plugin.upgraded</code>.
          </p>
        </div>
      </div>

      {/* Site App Runtime Flags */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-700">
        <label className="inline-flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(form.pluginDynamicFallback)}
            onChange={(e) => onFormPatch({ pluginDynamicFallback: e.target.checked })}
            className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
          />
          <span>Opt-in dynamic fallback (SSR / 404 hook)</span>
        </label>

        <label className="inline-flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(form.zipSpaFallback)}
            onChange={(e) => onFormPatch({ zipSpaFallback: e.target.checked })}
            className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
          />
          <span>SPA index.html fallback</span>
        </label>

        <label className="inline-flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(form.pluginCacheHtml)}
            onChange={(e) => onFormPatch({ pluginCacheHtml: e.target.checked })}
            className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
          />
          <span>Cache static HTML in Tier-1 Apache cache</span>
        </label>

        <label className="inline-flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(form.pluginSafeModeStaticFallback)}
            onChange={(e) => onFormPatch({ pluginSafeModeStaticFallback: e.target.checked })}
            className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
          />
          <span>Serve static files during Plugins Safe Mode</span>
        </label>
      </div>
    </div>
  );
}
