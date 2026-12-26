'use client';

import React, { useMemo, useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Layers,
  Puzzle,
  Search,
  Server,
  Terminal,
} from 'lucide-react';
import {
  ECOSYSTEM_SHOWCASES,
  filterEcosystemShowcases,
  type EcosystemDomainMode,
  type EcosystemRequestLayer,
  type EcosystemStackBlueprint,
} from '@/lib/ecosystemShowcases';
import type { ExamplePluginItem, HostItem } from '@/components/papihost/types';

interface EcosystemShowcasePanelProps {
  examples: ExamplePluginItem[];
  activeHost: HostItem | null;
  installingExampleId: string | null;
  onInspectPlugin: (slug: string, initialFile?: string) => void;
  onInstallPlugin: (example: ExamplePluginItem) => void;
}

const LAYER_META: Record<
  EcosystemRequestLayer,
  { label: string; textClass: string }
> = {
  apache_cache: { label: 'Tier-1 Apache Cache (0 ms)', textClass: 'text-emerald-700' },
  framework_core: { label: 'Core Framework Engine', textClass: 'text-blue-700' },
  site_app_static: { label: 'Site App · site.zip', textClass: 'text-slate-800' },
  site_app_api: { label: 'Site App · Mounted API', textClass: 'text-indigo-700' },
  site_app_ssr: { label: 'Site App · Dynamic SSR', textClass: 'text-violet-700' },
  companion_plugin: { label: 'Companion Plugin Hook', textClass: 'text-amber-700' },
};

export default function EcosystemShowcasePanel({
  examples,
  activeHost,
  installingExampleId,
  onInspectPlugin,
  onInstallPlugin,
}: EcosystemShowcasePanelProps) {
  const [modeFilter, setModeFilter] = useState<'all' | EcosystemDomainMode>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string>(ECOSYSTEM_SHOWCASES[0]?.id ?? '');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const exampleBySlug = useMemo(() => {
    const map = new Map<string, ExamplePluginItem>();
    for (const ex of examples) {
      map.set(ex.slug, ex);
    }
    return map;
  }, [examples]);

  const filteredStacks = useMemo(
    () => filterEcosystemShowcases(ECOSYSTEM_SHOWCASES, searchQuery, modeFilter),
    [searchQuery, modeFilter]
  );

  const activeStack: EcosystemStackBlueprint | null = useMemo(() => {
    if (filteredStacks.length === 0) return null;
    return filteredStacks.find((s) => s.id === selectedId) ?? filteredStacks[0];
  }, [filteredStacks, selectedId]);

  const siteAppCount = ECOSYSTEM_SHOWCASES.filter((s) => s.domainMode === 'plugin_site').length;
  const staticCount = ECOSYSTEM_SHOWCASES.filter((s) => s.domainMode === 'zip_site').length;

  async function handleCopy(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((curr) => (curr === key ? null : curr));
      }, 1800);
    } catch {
      // Ignore clipboard permission errors in headless/iframe contexts
    }
  }

  const activeSiteAppExample = activeStack?.siteAppSlug
    ? exampleBySlug.get(activeStack.siteAppSlug) ?? null
    : null;

  return (
    <div className="space-y-5">
      {/* Toolbar: Segmented Mode Filter + Live Search */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'all', label: `All Blueprints (${ECOSYSTEM_SHOWCASES.length})` },
              { id: 'plugin_site', label: `Site Apps · plugin_site (${siteAppCount})` },
              { id: 'zip_site', label: `Static + Plugins · zip_site (${staticCount})` },
            ] as Array<{ id: 'all' | EcosystemDomainMode; label: string }>
          ).map((item) => {
            const active = modeFilter === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setModeFilter(item.id)}
                className={`h-8 px-3 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="relative w-full lg:w-80">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter by plugin, hook, route, or mode..."
            aria-label="Filter ecosystem blueprints"
            className="w-full h-8 pl-8 pr-3 text-xs border border-slate-300 rounded-lg bg-white text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
          />
        </div>
      </div>

      {filteredStacks.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-2">
          <p className="text-sm font-medium text-slate-900">No matching ecosystem blueprints</p>
          <p className="text-xs text-slate-600">
            Try clearing your search filter or switching back to All Blueprints.
          </p>
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              setModeFilter('all');
            }}
            className="h-8 px-3 mt-1 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* Left Rail: Selectable Blueprint Index */}
          <div className="xl:col-span-4 bg-white border border-slate-200 rounded-xl divide-y divide-slate-100 overflow-hidden">
            {filteredStacks.map((stack) => {
              const isSelected = activeStack?.id === stack.id;
              return (
                <button
                  key={stack.id}
                  type="button"
                  onClick={() => setSelectedId(stack.id)}
                  className={`w-full text-left px-4 py-3.5 transition-colors block ${
                    isSelected ? 'bg-blue-50/70' : 'bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-slate-500">{stack.audience}</span>
                    <span
                      className={`text-[11px] font-mono font-medium ${
                        stack.domainMode === 'plugin_site' ? 'text-blue-700' : 'text-emerald-700'
                      }`}
                    >
                      {stack.domainMode}
                    </span>
                  </div>
                  <div
                    className={`text-sm font-semibold mt-0.5 ${
                      isSelected ? 'text-blue-900' : 'text-slate-900'
                    }`}
                  >
                    {stack.title}
                  </div>
                  <div className="text-xs text-slate-500 mt-1 font-mono tabular-nums truncate">
                    {stack.sampleHost}
                    {stack.secondaryHost ? ` + 1 domain` : ''} · {stack.companionPlugins.length} plugins
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right Workspace: Selected Blueprint Architecture & Live Actions */}
          {activeStack && (
            <div className="xl:col-span-8 bg-white border border-slate-200 rounded-xl divide-y divide-slate-200">
              {/* Blueprint Header & Action Bar */}
              <div className="p-5 space-y-4">
                <div className="space-y-3">
                  <div className="space-y-1">
                    <div className="text-xs text-slate-500 font-mono">
                      {activeStack.domainMode} · {activeStack.sampleHost}
                      {activeStack.secondaryHost ? ` & ${activeStack.secondaryHost}` : ''}
                      {activeStack.mountPrefix ? ` · mount ${activeStack.mountPrefix}/*` : ' · static-only'}
                    </div>
                    <h2 className="text-base font-semibold text-slate-900">{activeStack.title}</h2>
                    <p className="text-xs text-slate-600 leading-relaxed max-w-2xl">{activeStack.tagline}</p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {activeSiteAppExample && (
                      <>
                        <a
                          href={activeSiteAppExample.zipUrl}
                          download={`${activeSiteAppExample.slug}-${activeSiteAppExample.version}.zip`}
                          className="h-8 px-3 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Download Site App .zip
                        </a>
                        <button
                          type="button"
                          onClick={() => onInspectPlugin(activeSiteAppExample.slug, 'plugin.json')}
                          className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <Code2 className="w-3.5 h-3.5" />
                          Inspect Source
                        </button>
                        {activeHost && (
                          <button
                            type="button"
                            disabled={installingExampleId === activeSiteAppExample.id}
                            onClick={() => onInstallPlugin(activeSiteAppExample)}
                            className="h-8 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            {installingExampleId === activeSiteAppExample.id
                              ? 'Installing...'
                              : 'Install to Host'}
                          </button>
                        )}
                      </>
                    )}
                    {!activeSiteAppExample && activeStack.sampleSiteId && (
                      <a
                        href={`/api/samples/${encodeURIComponent(activeStack.sampleSiteId)}/zip`}
                        download={`${activeStack.sampleSiteId}.zip`}
                        className="h-8 px-3 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download Static Site .zip
                      </a>
                    )}
                  </div>
                </div>

                {/* Runtime Specifications Strip */}
                <dl className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2 text-xs">
                  <div>
                    <dt className="text-slate-500 font-medium">Storage Isolation</dt>
                    <dd className="text-slate-800 mt-0.5">{activeStack.storageModel}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500 font-medium">Cache Strategy</dt>
                    <dd className="text-slate-800 mt-0.5">{activeStack.cacheStrategy}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500 font-medium">Safe Mode Behavior</dt>
                    <dd className="text-slate-800 mt-0.5">{activeStack.safeModeBehavior}</dd>
                  </div>
                </dl>
              </div>

              {/* 3-Layer Ecosystem Composition */}
              <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-6">
                {/* Layer 1: Core Framework Primitives */}
                <div className="space-y-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
                    <Server className="w-3.5 h-3.5 text-blue-600" />
                    <span>Core Framework Primitives ({activeStack.frameworkFeatures.length})</span>
                  </div>
                  <ul className="divide-y divide-slate-100">
                    {activeStack.frameworkFeatures.map((feat) => (
                      <li key={feat.name} className="py-2 first:pt-0 last:pb-0">
                        <div className="text-xs font-semibold text-slate-900">{feat.name}</div>
                        <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">{feat.role}</p>
                      </li>
                    ))}
                  </ul>
                </div>

                {/* Layer 2 & 3: Site App + Companion Plugins */}
                <div className="space-y-4">
                  {activeSiteAppExample && (
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
                        <Globe className="w-3.5 h-3.5 text-indigo-600" />
                        <span>Domain Site App Bundle (plugin_site)</span>
                      </div>
                      <div className="text-xs text-slate-800 flex flex-wrap items-center justify-between gap-2 py-1">
                        <div>
                          <span className="font-semibold text-slate-900">
                            {activeSiteAppExample.name}
                          </span>{' '}
                          <code className="font-mono text-slate-500">
                            {activeSiteAppExample.slug}@{activeSiteAppExample.version}
                          </code>
                        </div>
                        <div className="flex items-center gap-2 font-mono text-[11px]">
                          <button
                            type="button"
                            onClick={() => onInspectPlugin(activeSiteAppExample.slug, 'site/index.html')}
                            className="text-blue-600 hover:underline"
                          >
                            site/index.html
                          </button>
                          {Object.keys(activeSiteAppExample.files).some((f) =>
                            f.includes('.papihost/forms/')
                          ) && (
                            <button
                              type="button"
                              onClick={() => {
                                const formFile = Object.keys(activeSiteAppExample.files).find((f) =>
                                  f.includes('.papihost/forms/')
                                );
                                onInspectPlugin(activeSiteAppExample.slug, formFile);
                              }}
                              className="text-blue-600 hover:underline"
                            >
                              form.json
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
                      <Puzzle className="w-3.5 h-3.5 text-amber-600" />
                      <span>Companion Plugins ({activeStack.companionPlugins.length})</span>
                    </div>
                    <ul className="divide-y divide-slate-100">
                      {activeStack.companionPlugins.map((cp) => {
                        const pluginEx = exampleBySlug.get(cp.slug);
                        return (
                          <li key={cp.slug} className="py-2 first:pt-0 last:pb-0 space-y-1">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <code className="text-xs font-mono font-semibold text-slate-900">
                                  {cp.slug}
                                </code>
                                <span className="text-[11px] text-slate-500">· {cp.scope}</span>
                              </div>
                              {pluginEx && (
                                <div className="flex items-center gap-2 text-[11px]">
                                  <button
                                    type="button"
                                    onClick={() => onInspectPlugin(pluginEx.slug, 'plugin.php')}
                                    className="text-blue-600 hover:underline font-medium"
                                  >
                                    Inspect
                                  </button>
                                  <a
                                    href={pluginEx.zipUrl}
                                    download={`${pluginEx.slug}-${pluginEx.version}.zip`}
                                    className="text-slate-600 hover:text-slate-900 font-medium"
                                  >
                                    .zip
                                  </a>
                                  {activeHost && (
                                    <button
                                      type="button"
                                      disabled={installingExampleId === pluginEx.id}
                                      onClick={() => onInstallPlugin(pluginEx)}
                                      className="text-emerald-700 hover:underline font-medium disabled:opacity-50"
                                    >
                                      {installingExampleId === pluginEx.id ? 'Installing...' : 'Install'}
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                            <p className="text-xs text-slate-600 leading-relaxed">{cp.role}</p>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                </div>
              </div>

              {/* Request Lifecycle Routing Table */}
              <div className="p-5 space-y-3">
                <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <Layers className="w-3.5 h-3.5 text-slate-600" />
                  <span>Request Routing Across Framework, Site App &amp; Plugins</span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="py-2 pr-3 font-medium">Method</th>
                        <th className="py-2 pr-3 font-medium">Path</th>
                        <th className="py-2 pr-3 font-medium">Execution Layer</th>
                        <th className="py-2 font-medium">Behavior</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {activeStack.requestFlow.map((route, idx) => {
                        const meta = LAYER_META[route.layer];
                        return (
                          <tr key={`${route.method}-${route.path}-${idx}`} className="hover:bg-slate-50/70">
                            <td className="py-2.5 pr-3 font-mono font-semibold text-slate-700 whitespace-nowrap">
                              {route.method}
                            </td>
                            <td className="py-2.5 pr-3 font-mono text-slate-900 whitespace-nowrap">
                              {route.path}
                            </td>
                            <td className={`py-2.5 pr-3 font-medium whitespace-nowrap ${meta.textClass}`}>
                              {meta.label}
                            </td>
                            <td className="py-2.5 text-slate-600 leading-relaxed">{route.summary}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* MCP Deployment Playbook */}
              <div className="p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
                    <Terminal className="w-3.5 h-3.5 text-slate-600" />
                    <span>MCP Deployment Playbook ({activeStack.mcpPlaybook.length} Steps)</span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy(
                        `playbook-${activeStack.id}`,
                        JSON.stringify(activeStack.mcpPlaybook, null, 2)
                      )
                    }
                    className="h-7 px-2.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg inline-flex items-center gap-1.5"
                  >
                    {copiedKey === `playbook-${activeStack.id}` ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                        Copied JSON
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        Copy Full Playbook
                      </>
                    )}
                  </button>
                </div>

                <div className="divide-y divide-slate-100">
                  {activeStack.mcpPlaybook.map((item, idx) => (
                    <div key={`${item.tool}-${idx}`} className="py-2.5 first:pt-0 last:pb-0 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-slate-800">{item.step}</span>
                        <code className="font-mono text-[11px] text-blue-700">{item.tool}</code>
                      </div>
                      <pre className="bg-slate-950 text-slate-100 rounded-lg p-3 text-[11px] font-mono whitespace-pre-wrap break-words overflow-x-auto leading-relaxed">
                        {JSON.stringify(item.args, null, 2)}
                      </pre>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
