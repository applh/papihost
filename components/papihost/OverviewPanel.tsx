'use client';

import React from 'react';
import {
  ArrowRight,
  Download,
  FolderCode,
  Plug,
  Server,
} from 'lucide-react';
import type { ActivityItem, HostItem, NavSection } from './types';
import { formatShortTime } from './types';

interface SeoSwitchStatus {
  enabled: boolean;
  source: string;
  envKey: string | null;
  envValue: string | null;
  overrideActive: boolean;
}

interface OverviewPanelProps {
  hosts: HostItem[];
  activity: ActivityItem[];
  phpSrcCount: number;
  mcpTokenCount: number;
  envMcpActive: boolean;
  seoStatus: SeoSwitchStatus | null;
  seoUpdating: boolean;
  onUpdateSeoSwitch: (enabled: boolean | null) => Promise<void>;
  onNavigate: (section: NavSection) => void;
  onSelectHostAndNavigate: (hostId: string, section: NavSection) => void;
}

export default function OverviewPanel({
  hosts,
  activity,
  phpSrcCount,
  mcpTokenCount,
  envMcpActive,
  seoStatus,
  seoUpdating,
  onUpdateSeoSwitch,
  onNavigate,
  onSelectHostAndNavigate,
}: OverviewPanelProps) {
  const onlineCount = hosts.filter((h) => h.lastStatus === 'online').length;
  const totalMcpCredentials = mcpTokenCount + (envMcpActive ? 1 : 0);

  return (
    <div className="space-y-8">
      {/* Hero section */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
        <div className="max-w-2xl">
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 [text-wrap:balance]">
            Manage PHP shared hosting cleanly with signed APIs and AI agents.
          </h1>
          <p className="mt-2.5 text-sm sm:text-base text-slate-600 leading-relaxed">
            Deploy the bundled <span className="font-mono text-slate-800">php-src</span> agent to
            any shared host, register its HTTPS endpoint here, and let AI agents or Google AI
            Studio manage files, releases, databases, outbound emails, members, and isolated SQLite
            + ZIP virtual workspaces through <span className="font-mono text-slate-800">/mcp</span>{' '}
            or <span className="font-mono text-slate-800">/api/mcp</span>.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('php-src')}
            className="h-10 px-4 bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium rounded-lg transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <Download className="w-4 h-4" />
            <span>Get php-src Agent</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('mcp')}
            className="h-10 px-4 bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 text-sm font-medium rounded-lg transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <Plug className="w-4 h-4" />
            <span>Connect MCP Agent</span>
          </button>
        </div>
      </section>

      {/* 4-column tabular KPI strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Registered Hosts</div>
          <div className="mt-2 font-mono tabular-nums text-2xl font-semibold text-slate-900">
            {hosts.length}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            {onlineCount} verified online
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">PHP Agent Package</div>
          <div className="mt-2 font-mono tabular-nums text-2xl font-semibold text-slate-900">
            {phpSrcCount}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Source files in php-src/
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">MCP Tools Exposed</div>
          <div className="mt-2 font-mono tabular-nums text-2xl font-semibold text-slate-900">
            36 / 45
          </div>
          <div className="mt-1 text-xs text-slate-500">
            36 proxy (/api/mcp) · 45 native (/mcp)
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Active MCP Tokens</div>
          <div className="mt-2 font-mono tabular-nums text-2xl font-semibold text-slate-900">
            {totalMcpCredentials}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            {envMcpActive ? 'Includes env token' : 'Managed in MCP tab'}
          </div>
        </div>
      </section>

      {/* SEO Bot Referencing Switch */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1 max-w-2xl">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span className="font-semibold text-slate-900 text-sm">
              SEO Bot Referencing (applh.com)
            </span>
            <span aria-hidden="true">·</span>
            <span
              className={
                seoStatus?.enabled ? 'text-green-700 font-medium' : 'text-slate-600 font-medium'
              }
            >
              {seoStatus?.enabled ? 'Active (index, follow)' : 'Deactivated (noindex, nofollow)'}
            </span>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Controls <span className="font-mono text-slate-800">robots.txt</span>,{' '}
            <span className="font-mono text-slate-800">sitemap.xml</span>, meta robots, and JSON-LD.
            By default, when <span className="font-mono text-slate-800">SEO_INDEXING_ENABLED</span>{' '}
            is unset or <span className="font-mono text-slate-800">0</span>, search bot referencing
            stays deactivated.
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {seoStatus?.overrideActive && (
            <button
              type="button"
              disabled={seoUpdating}
              onClick={() => void onUpdateSeoSwitch(null)}
              className="h-9 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg transition-colors whitespace-nowrap"
            >
              Reset to Env Default
            </button>
          )}
          <button
            type="button"
            role="switch"
            aria-checked={Boolean(seoStatus?.enabled)}
            aria-label="Activate SEO referencing to bots"
            disabled={seoUpdating || !seoStatus}
            onClick={() => void onUpdateSeoSwitch(!seoStatus?.enabled)}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
              seoStatus?.enabled ? 'bg-blue-600' : 'bg-slate-300'
            }`}
          >
            <span
              className={`inline-block h-4.5 w-4.5 rounded-full bg-white transition-transform ${
                seoStatus?.enabled ? 'translate-x-5.5' : 'translate-x-0.5'
              }`}
            />
          </button>
        </div>
      </section>

      {/* 3-step onboarding / architecture flow */}
      <section className="bg-white border border-slate-200 rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-slate-200 grid grid-cols-1 lg:grid-cols-3">
        <div className="p-6 flex flex-col justify-between">
          <div>
            <div className="text-xs font-medium text-slate-500 mb-2">01. Install on shared host</div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Upload php-src via FTP or cPanel
            </h2>
            <p className="mt-1.5 text-sm text-slate-600 leading-relaxed">
              Generate fresh HMAC credentials in the PHP Agent tab, download the ZIP bundle with
              your pre-filled <span className="font-mono text-xs">config/config.php</span>, and
              point your server&apos;s DocumentRoot strictly to{' '}
              <span className="font-mono text-xs">public/</span>.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('php-src')}
            className="mt-5 text-xs font-medium text-blue-700 hover:text-blue-800 inline-flex items-center gap-1.5 whitespace-nowrap self-start"
          >
            <span>Inspect php-src files</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="p-6 flex flex-col justify-between">
          <div>
            <div className="text-xs font-medium text-slate-500 mb-2">02. Register &amp; verify</div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Connect target endpoint securely
            </h2>
            <p className="mt-1.5 text-sm text-slate-600 leading-relaxed">
              Add your server&apos;s HTTPS base URL (e.g.{' '}
              <span className="font-mono text-xs">https://applh.com</span>) and credentials.
              PapiHost encrypts secrets at rest, calls{' '}
              <span className="font-mono text-xs">/mcp</span> for host tools, and signs{' '}
              <span className="font-mono text-xs">/api/agent.upgrade</span> with HMAC-SHA256.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('hosts')}
            className="mt-5 text-xs font-medium text-blue-700 hover:text-blue-800 inline-flex items-center gap-1.5 whitespace-nowrap self-start"
          >
            <span>Manage hosts</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="p-6 flex flex-col justify-between">
          <div>
            <div className="text-xs font-medium text-slate-500 mb-2">03. Automate via MCP</div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Attach AI agents &amp; AI Studio
            </h2>
            <p className="mt-1.5 text-sm text-slate-600 leading-relaxed">
              Issue a scoped Bearer token and point Google AI Studio Build, Gemini CLI, Cursor, or
              Claude Desktop at <span className="font-mono text-xs">/api/mcp</span> for full remote
              file, release, and database operations.
            </p>
          </div>
          <div className="mt-5 flex flex-wrap items-center gap-4">
            <button
              type="button"
              onClick={() => onNavigate('mcp')}
              className="text-xs font-medium text-blue-700 hover:text-blue-800 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <span>Open MCP &amp; Playground</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onNavigate('mcp-docs')}
              className="text-xs font-medium text-slate-600 hover:text-slate-900 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <span>Read MCP Docs</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </section>

      {/* Managed hosts quick table + Recent audit activity */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <section className="xl:col-span-6 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <h2 className="font-display text-sm font-semibold text-slate-900">Managed PHP Hosts</h2>
            <button
              type="button"
              onClick={() => onNavigate('hosts')}
              className="text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap"
            >
              View all
            </button>
          </div>

          {hosts.length === 0 ? (
            <div className="p-8 text-center">
              <Server className="w-6 h-6 text-slate-400 mx-auto mb-2.5" />
              <p className="text-sm font-medium text-slate-800">No shared hosting servers connected yet</p>
              <p className="mt-1 text-xs text-slate-500 max-w-sm mx-auto">
                Upload <span className="font-mono">php-src/</span> to your target server, then register its endpoint URL.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('hosts')}
                className="mt-4 h-9 px-3.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap"
              >
                Register First Host
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-xs text-slate-500 bg-slate-50/70">
                    <th className="py-2.5 px-5 font-medium">Host</th>
                    <th className="py-2.5 px-4 font-medium">Status</th>
                    <th className="py-2.5 px-4 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {hosts.slice(0, 6).map((host) => (
                    <tr key={host.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-3 px-5">
                        <div className="font-medium text-slate-900">{host.name}</div>
                        <div className="text-xs text-slate-500 font-mono truncate max-w-[260px]">
                          {host.endpointUrl}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-xs whitespace-nowrap">
                        <span
                          className={
                            host.lastStatus === 'online'
                              ? 'text-green-700 font-medium'
                              : host.lastStatus === 'error'
                                ? 'text-red-700 font-medium'
                                : 'text-slate-500'
                          }
                        >
                          {host.lastStatus === 'online'
                            ? `Online · PHP ${host.lastPhpVersion || '8.x'}`
                            : host.lastStatus === 'error'
                              ? 'Connection error'
                              : 'Not verified'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => onSelectHostAndNavigate(host.id, 'mcp')}
                            className="text-xs font-medium text-slate-600 hover:text-slate-900 inline-flex items-center gap-1"
                          >
                            <Plug className="w-3.5 h-3.5" />
                            <span>MCP</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onSelectHostAndNavigate(host.id, 'files')}
                            className="text-xs font-medium text-blue-700 hover:text-blue-800 inline-flex items-center gap-1"
                          >
                            <FolderCode className="w-3.5 h-3.5" />
                            <span>Files</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="xl:col-span-6 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <h2 className="font-display text-sm font-semibold text-slate-900">Recent Control Plane Activity</h2>
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              {activity.length} events
            </span>
          </div>

          {activity.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              Audit events from the console and MCP agents will appear here as actions run.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-xs text-slate-500 bg-slate-50/70">
                    <th className="py-2.5 px-5 font-medium">Action</th>
                    <th className="py-2.5 px-4 font-medium">Actor</th>
                    <th className="py-2.5 px-4 font-medium text-right">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {activity.slice(0, 8).map((item) => (
                    <tr key={item.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-2.5 px-5">
                        <div className="font-mono text-slate-900">{item.action}</div>
                        <div className="text-slate-500 truncate max-w-[260px]">
                          {item.hostName ? `${item.hostName} · ` : ''}
                          {item.detail}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap">
                        <span className={item.status === 'error' ? 'text-red-700 font-medium' : 'text-slate-700'}>
                          {item.actor}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right text-slate-500 font-mono tabular-nums whitespace-nowrap">
                        {formatShortTime(item.timestamp)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
