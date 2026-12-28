'use client';

import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Copy,
  Globe,
  KeyRound,
  Layers,
  Play,
  Plug,
  Puzzle,
  Search,
  ShieldCheck,
  Sparkles,
  Terminal,
  Wrench,
} from 'lucide-react';
import { deriveBaseSiteUrl, deriveDirectMcpUrl } from '@/lib/papihostUrls';
import {
  generateQuickstartSnippets,
  MCP_CATEGORY_LABELS,
  MCP_ERROR_ROWS,
  MCP_USE_CASES,
  PHP_MCP_PROMPTS,
  PHP_MCP_RESOURCES,
  PHP_MCP_TOOLS,
  type McpAuthTier,
  type McpPromptDoc,
  type McpToolCategory,
  type McpToolDoc,
  type QuickstartLang,
} from './mcpDocsData';
import type { HostItem, McpInspectorDraft, NavSection } from './types';

type DocsTab = 'quickstart' | 'auth' | 'use-cases' | 'reference' | 'troubleshooting';

interface McpDocsPanelProps {
  activeHost: HostItem | null;
  onNavigate: (section: NavSection) => void;
  onOpenInInspector: (draft: McpInspectorDraft) => void;
}

const TOTAL_TOOLS_COUNT = PHP_MCP_TOOLS.length;
const ADMIN_TOOLS_COUNT = PHP_MCP_TOOLS.filter((t) => t.minTier !== 'root_admin').length;
const MEMBER_TOOLS_COUNT = PHP_MCP_TOOLS.filter((t) => t.minTier === 'member').length;
const MEMBER_EMAIL_OPTIN_COUNT = PHP_MCP_TOOLS.filter((t) => t.emailOptIn).length;
const MULTI_DOMAIN_TOOLS = PHP_MCP_TOOLS.filter((t) => t.category === 'domains');
const DOMAIN_FORMS_TOOLS = PHP_MCP_TOOLS.filter((t) => t.category === 'forms');
const PLUGINS_TOOLS = PHP_MCP_TOOLS.filter((t) => t.category === 'plugins');
const PLUGINS_QUICK_PRESET_NAMES = new Set([
  'papihost_plugins_list',
  'papihost_plugins_capabilities',
  'papihost_plugins_schema',
  'papihost_plugins_validate',
  'papihost_plugins_zip_fetch_url',
  'papihost_plugins_zip_inspect',
  'papihost_plugins_install',
  'papihost_plugins_test',
  'papihost_plugins_enable',
  'papihost_plugins_set_domain_scope',
  'papihost_plugins_registry_list',
  'papihost_plugins_check_updates',
]);
const PLUGINS_QUICK_PRESETS = PLUGINS_TOOLS.filter((t) => PLUGINS_QUICK_PRESET_NAMES.has(t.name));
const BUILD_DOMAIN_FORM_PROMPT = PHP_MCP_PROMPTS.find((p) => p.name === 'build-domain-form');
const MANAGE_PLUGIN_LIFECYCLE_PROMPT = PHP_MCP_PROMPTS.find((p) => p.name === 'manage-plugin-lifecycle');

function getDomainToolScopeLabel(toolName: string): string {
  if (toolName.startsWith('papihost_domains_zip_')) return 'ZIP Site';
  if (toolName === 'papihost_domains_test_proxy') return 'Site Proxy';
  if (toolName === 'papihost_domains_get_html' || toolName === 'papihost_domains_set_html') {
    return 'Single HTML';
  }
  return 'All Modes';
}

const DOCS_TABS: Array<{ id: DocsTab; label: string }> = [
  { id: 'quickstart', label: 'Quickstart & Protocol' },
  { id: 'auth', label: 'Auth & Security' },
  { id: 'use-cases', label: `Use Cases (${MCP_USE_CASES.length})` },
  { id: 'reference', label: `Tools & Reference (${TOTAL_TOOLS_COUNT})` },
  { id: 'troubleshooting', label: 'Troubleshooting' },
];

const QUICKSTART_LANGS: Array<{ id: QuickstartLang; label: string }> = [
  { id: 'typescript', label: 'TypeScript' },
  { id: 'mcp-sdk', label: 'MCP SDK' },
  { id: 'python', label: 'Python' },
  { id: 'php', label: 'PHP' },
  { id: 'ai-clients', label: 'AI Clients' },
  { id: 'curl', label: 'cURL' },
];

const TIER_LABELS: Record<McpAuthTier, string> = {
  member: 'member',
  admin: 'admin',
  root_admin: 'root_admin',
};

const TIER_TEXT_CLASS: Record<McpAuthTier, string> = {
  member: 'text-green-700',
  admin: 'text-blue-700',
  root_admin: 'text-amber-700',
};

export default function McpDocsPanel({
  activeHost,
  onNavigate,
  onOpenInInspector,
}: McpDocsPanelProps) {
  const [activeTab, setActiveTab] = useState<DocsTab>('quickstart');
  const [customMcpUrl, setCustomMcpUrl] = useState<string>('');
  const [sampleMemberId, setSampleMemberId] = useState<string>('ada-dev');
  const [sampleDomain, setSampleDomain] = useState<string>('launch.example.com');
  const [quickstartLang, setQuickstartLang] = useState<QuickstartLang>('typescript');
  const [selectedUseCaseId, setSelectedUseCaseId] = useState<string>(MCP_USE_CASES[0].id);

  // Tool catalog filters
  const [toolSearch, setToolSearch] = useState<string>('');
  const [toolCategory, setToolCategory] = useState<'all' | McpToolCategory>('all');
  const [toolTierFilter, setToolTierFilter] = useState<'all' | McpAuthTier>('all');
  const [expandedToolName, setExpandedToolName] = useState<string | null>('papihost_whoami');

  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const effectiveMcpUrl = useMemo(() => {
    const manual = customMcpUrl.trim();
    if (manual) return manual;
    if (activeHost?.endpointUrl) return deriveDirectMcpUrl(activeHost.endpointUrl);
    return 'https://your-domain.example/mcp';
  }, [customMcpUrl, activeHost]);

  const fallbackMcpUrl = useMemo(() => {
    const base = deriveBaseSiteUrl(effectiveMcpUrl);
    return base ? `${base}/index.php?__route=mcp` : 'https://your-domain.example/index.php?__route=mcp';
  }, [effectiveMcpUrl]);

  const quickstartSnippets = useMemo(
    () => generateQuickstartSnippets(effectiveMcpUrl, sampleMemberId),
    [effectiveMcpUrl, sampleMemberId]
  );

  const activeUseCase = useMemo(
    () => MCP_USE_CASES.find((u) => u.id === selectedUseCaseId) ?? MCP_USE_CASES[0],
    [selectedUseCaseId]
  );

  const activeUseCaseCode = useMemo(
    () => activeUseCase.buildCode({ mcpUrl: effectiveMcpUrl, memberId: sampleMemberId }),
    [activeUseCase, effectiveMcpUrl, sampleMemberId]
  );

  const filteredTools = useMemo(() => {
    const q = toolSearch.trim().toLowerCase();
    return PHP_MCP_TOOLS.filter((tool) => {
      if (toolCategory !== 'all' && tool.category !== toolCategory) return false;
      if (toolTierFilter !== 'all' && tool.minTier !== toolTierFilter) return false;
      if (!q) return true;
      return (
        tool.name.toLowerCase().includes(q) ||
        tool.summary.toLowerCase().includes(q) ||
        MCP_CATEGORY_LABELS[tool.category].toLowerCase().includes(q) ||
        tool.params.some(
          (p) => p.name.toLowerCase().includes(q) || p.description.toLowerCase().includes(q)
        )
      );
    });
  }, [toolSearch, toolCategory, toolTierFilter]);

  async function copyText(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1800);
    } catch {
      // Ignore clipboard permission errors in restricted contexts
    }
  }

  function hydrateSampleArgs(rawArgs: Record<string, unknown> | undefined): Record<string, unknown> {
    const args: Record<string, unknown> = JSON.parse(JSON.stringify(rawArgs || {}));
    if ('member_id' in args && sampleMemberId.trim()) {
      args.member_id = sampleMemberId.trim();
    }
    if ('host' in args && sampleDomain.trim()) {
      args.host = sampleDomain.trim();
    }
    return args;
  }

  function buildToolRpcSnippet(tool: McpToolDoc): string {
    const args = hydrateSampleArgs(tool.sampleArgs);
    return JSON.stringify(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: tool.name,
          arguments: args,
        },
      },
      null,
      2
    );
  }

  function handleLaunchToolInInspector(tool: McpToolDoc) {
    const args = hydrateSampleArgs(tool.sampleArgs);
    onOpenInInspector({
      mode: 'direct-php',
      method: 'tools/call',
      params: JSON.stringify({ name: tool.name, arguments: args }, null, 2),
      label: tool.name,
    });
  }

  function handleLaunchPromptInInspector(prompt: McpPromptDoc) {
    const args = hydrateSampleArgs(prompt.sampleArgs);
    onOpenInInspector({
      mode: 'direct-php',
      method: 'prompts/get',
      params: JSON.stringify({ name: prompt.name, arguments: args }, null, 2),
      label: prompt.name,
    });
  }

  function handleLaunchUseCaseInInspector() {
    const paramsCopy: Record<string, unknown> = JSON.parse(
      JSON.stringify(activeUseCase.inspectorPreset.params)
    );
    const argsObj = paramsCopy.arguments as Record<string, unknown> | undefined;
    if (argsObj && typeof argsObj === 'object') {
      if ('member_id' in argsObj && sampleMemberId.trim()) {
        argsObj.member_id = sampleMemberId.trim();
      }
      if ('host' in argsObj && sampleDomain.trim()) {
        argsObj.host = sampleDomain.trim();
      }
    }
    onOpenInInspector({
      mode: 'direct-php',
      method: activeUseCase.inspectorPreset.method,
      params: JSON.stringify(paramsCopy, null, 2),
      label: activeUseCase.title,
    });
  }

  const currentSnippet = quickstartSnippets[quickstartLang];

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div className="max-w-3xl">
          <h1 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-slate-900 [text-wrap:balance]">
            PHP MCP Server Integration Documentation
          </h1>
          <p className="mt-1 text-sm text-slate-600 leading-relaxed">
            Connect any external backend, CI/CD runner, SaaS app, or AI client directly to your PHP
            shared host over Streamable HTTP (<span className="font-mono text-xs text-slate-800">2025-03-26</span> /{' '}
            <span className="font-mono text-xs text-slate-800">2025-06-18</span>) with zero Node.js middleman.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('mcp')}
          className="h-9 px-3.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 self-start"
        >
          <Plug className="w-3.5 h-3.5" />
          <span>Open Live MCP Inspector</span>
        </button>
      </div>

      {/* Live Snippet Context Customizer + Chapter Tabs */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
          <div className="md:col-span-5">
            <label
              htmlFor="docs-mcp-url"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              PHP MCP Endpoint URL (auto-populated in all code examples)
            </label>
            <div className="flex items-center gap-2">
              <input
                id="docs-mcp-url"
                type="url"
                value={customMcpUrl}
                onChange={(e) => setCustomMcpUrl(e.target.value)}
                placeholder={
                  activeHost?.endpointUrl
                    ? deriveDirectMcpUrl(activeHost.endpointUrl)
                    : 'https://your-domain.example/mcp'
                }
                className="flex-1 h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
              />
              <button
                type="button"
                onClick={() => void copyText('docs-url', effectiveMcpUrl)}
                className="h-9 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                {copiedKey === 'docs-url' ? (
                  <Check className="w-3.5 h-3.5 text-green-700" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedKey === 'docs-url' ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>

          <div className="md:col-span-2">
            <label
              htmlFor="docs-member-id"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              Sample Member ID
            </label>
            <input
              id="docs-member-id"
              type="text"
              value={sampleMemberId}
              onChange={(e) => setSampleMemberId(e.target.value)}
              placeholder="ada-dev"
              className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
            />
          </div>

          <div className="md:col-span-2">
            <label
              htmlFor="docs-sample-domain"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              Sample Domain
            </label>
            <input
              id="docs-sample-domain"
              type="text"
              value={sampleDomain}
              onChange={(e) => setSampleDomain(e.target.value)}
              placeholder="launch.example.com"
              className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
            />
          </div>

          <div className="md:col-span-3 text-xs text-slate-500 space-y-1">
            <div className="font-medium text-slate-700">Rewrite-Free Fallback</div>
            <div className="font-mono text-[11px] text-slate-600 truncate" title={fallbackMcpUrl}>
              {fallbackMcpUrl}
            </div>
          </div>
        </div>

        <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div
            role="tablist"
            aria-label="MCP documentation chapters"
            className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg"
          >
            {DOCS_TABS.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="text-xs text-slate-500 font-mono tabular-nums">
            {TOTAL_TOOLS_COUNT} tools · {PHP_MCP_RESOURCES.length} resources · {PHP_MCP_PROMPTS.length} prompts · 3 auth tiers
          </div>
        </div>
      </section>

      {/* TAB 1: QUICKSTART & PROTOCOL */}
      {activeTab === 'quickstart' && (
        <div className="space-y-6">
          {/* Multi-language Client Quickstart */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <Terminal className="w-4 h-4 text-blue-600 mt-0.5 shrink-0" />
                <div>
                  <h2 className="font-display text-sm font-semibold text-slate-900">
                    Connect an External Application
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Copy a ready-to-run client for your stack. Always keep Bearer tokens in server-side
                    environment variables, never in public browser bundles.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 max-w-full">
                <div className="inline-flex flex-nowrap items-center p-0.5 bg-slate-100 rounded-lg overflow-x-auto max-w-full">
                  {QUICKSTART_LANGS.map((lang) => (
                    <button
                      key={lang.id}
                      type="button"
                      onClick={() => setQuickstartLang(lang.id)}
                      className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        quickstartLang === lang.id
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {lang.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => void copyText(`qs-${quickstartLang}`, currentSnippet.code)}
                  className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  {copiedKey === `qs-${quickstartLang}` ? (
                    <Check className="w-3.5 h-3.5 text-green-700" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedKey === `qs-${quickstartLang}` ? 'Copied' : 'Copy Code'}</span>
                </button>
              </div>
            </div>

            <div className="px-5 py-2 bg-slate-900 border-b border-slate-800 flex items-center justify-between text-xs text-slate-400 font-mono">
              <span>{currentSnippet.filename}</span>
              <span>{currentSnippet.language}</span>
            </div>
            <pre className="p-5 bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed overflow-auto max-h-[480px]">
              <code>{currentSnippet.code}</code>
            </pre>
          </section>

          {/* Protocol Contract & Lifecycle */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
            <section className="xl:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200">
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Streamable HTTP Transport Contract
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Implemented natively by <span className="font-mono">php-src/src/McpServer.php</span> with
                  stateless per-request authentication and JSON-RPC 2.0 single &amp; batch execution.
                </p>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500">
                      <th className="py-2.5 px-5 font-medium">Method</th>
                      <th className="py-2.5 px-4 font-medium">Status</th>
                      <th className="py-2.5 px-5 font-medium">Behavior</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    <tr>
                      <td className="py-3 px-5 font-mono font-medium text-slate-900 whitespace-nowrap">
                        GET /.well-known/mcp.json
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        200
                      </td>
                      <td className="py-3 px-5 text-slate-600 leading-relaxed">
                        Unauthenticated MCP v1.4 discovery manifest advertising server version, protocol
                        version (<span className="font-mono text-slate-800">2025-03-26</span>), transport
                        endpoints, capabilities, and auth metadata.
                      </td>
                    </tr>
                    <tr>
                      <td className="py-3 px-5 font-mono font-medium text-slate-900 whitespace-nowrap">
                        POST /mcp
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        200 / 202
                      </td>
                      <td className="py-3 px-5 text-slate-600 leading-relaxed">
                        Executes a JSON-RPC 2.0 request or batch array. Notifications (such as{' '}
                        <span className="font-mono text-slate-800">notifications/initialized</span> or any message
                        without an <span className="font-mono text-slate-800">id</span>) return HTTP 202 Accepted.
                        When <span className="font-mono text-slate-800">Accept: text/event-stream</span> is sent
                        without <span className="font-mono text-slate-800">application/json</span>, responses are
                        framed as <span className="font-mono text-slate-800">event: message</span> SSE frames.
                      </td>
                    </tr>
                    <tr>
                      <td className="py-3 px-5 font-mono font-medium text-slate-900 whitespace-nowrap">
                        GET /mcp
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        200 / 405
                      </td>
                      <td className="py-3 px-5 text-slate-600 leading-relaxed">
                        Returns authenticated JSON server metadata (PHP version, active tier, permitted
                        tool/prompt counts) for <span className="font-mono text-slate-800">Accept: application/json</span>.
                        Returns 405 when a client asks for SSE-only (<span className="font-mono text-slate-800">text/event-stream</span>).
                      </td>
                    </tr>
                    <tr>
                      <td className="py-3 px-5 font-mono font-medium text-slate-900 whitespace-nowrap">
                        DELETE /mcp
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        204
                      </td>
                      <td className="py-3 px-5 text-slate-600 leading-relaxed">
                        Acknowledges graceful MCP client session termination cleanly with HTTP 204 No Content.
                      </td>
                    </tr>
                    <tr>
                      <td className="py-3 px-5 font-mono font-medium text-slate-900 whitespace-nowrap">
                        OPTIONS /mcp
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        204 / 403
                      </td>
                      <td className="py-3 px-5 text-slate-600 leading-relaxed">
                        CORS preflight for explicitly allowlisted browser origins in{' '}
                        <span className="font-mono text-slate-800">mcp.allowed_origins</span>. Unknown origins receive 403.
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </section>

            <section className="xl:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Required Headers &amp; Session Lifecycle
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Every request is authenticated independently; no sticky PHP session cookies are required.
                </p>
              </div>

              <div className="space-y-2.5 text-xs">
                <div className="flex items-start justify-between gap-3 py-2 border-b border-slate-100">
                  <span className="font-mono text-slate-900 shrink-0">Authorization</span>
                  <span className="text-slate-600 text-right">
                    <span className="font-mono">Bearer &lt;token&gt;</span> (required on GET, POST, DELETE)
                  </span>
                </div>
                <div className="flex items-start justify-between gap-3 py-2 border-b border-slate-100">
                  <span className="font-mono text-slate-900 shrink-0">Content-Type</span>
                  <span className="text-slate-600 text-right font-mono">application/json</span>
                </div>
                <div className="flex items-start justify-between gap-3 py-2 border-b border-slate-100">
                  <span className="font-mono text-slate-900 shrink-0">Accept</span>
                  <span className="text-slate-600 text-right font-mono">
                    application/json, text/event-stream
                  </span>
                </div>
                <div className="flex items-start justify-between gap-3 py-2 border-b border-slate-100">
                  <span className="font-mono text-slate-900 shrink-0">MCP-Protocol-Version</span>
                  <span className="text-slate-600 text-right">
                    <span className="font-mono">2025-06-18</span>,{' '}
                    <span className="font-mono">2025-03-26</span>, or{' '}
                    <span className="font-mono">2024-11-05</span>
                  </span>
                </div>
              </div>

              <div className="pt-1 space-y-2">
                <div className="text-xs font-medium text-slate-800">Recommended Connection Sequence</div>
                <ol className="space-y-1.5 text-xs text-slate-600 list-decimal list-inside">
                  <li>
                    <span className="font-mono text-slate-900">initialize</span> — negotiates protocol version and returns tier instructions.
                  </li>
                  <li>
                    <span className="font-mono text-slate-900">notifications/initialized</span> — signals readiness (HTTP 202).
                  </li>
                  <li>
                    <span className="font-mono text-slate-900">tools/list</span> &amp;{' '}
                    <span className="font-mono text-slate-900">papihost_whoami</span> — discovers permitted tools for the token tier.
                  </li>
                  <li>
                    <span className="font-mono text-slate-900">tools/call</span> — executes single or batched actions; inspect{' '}
                    <span className="font-mono text-slate-900">result.isError</span> and parse{' '}
                    <span className="font-mono text-slate-900">result.content[0].text</span> as JSON.
                  </li>
                </ol>
              </div>

              <div className="pt-2 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => setActiveTab('use-cases')}
                  className="text-xs font-medium text-blue-700 hover:text-blue-800 inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <span>Explore {MCP_USE_CASES.length} real-world use cases</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
                <span className="text-slate-300" aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => setActiveTab('reference')}
                  className="text-xs font-medium text-slate-700 hover:text-slate-900 inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <span>Browse all {TOTAL_TOOLS_COUNT} tools</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </section>
          </div>

          {/* Direct PHP /mcp vs Control Plane /api/mcp Comparison */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Choosing Your Endpoint: Direct PHP (<span className="font-mono">/mcp</span>) vs. Control Plane (<span className="font-mono">/api/mcp</span>)
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500">
                    <th className="py-2.5 px-5 font-medium">Dimension</th>
                    <th className="py-2.5 px-5 font-medium">Direct PHP MCP (/mcp)</th>
                    <th className="py-2.5 px-5 font-medium">Control Plane Proxy (/api/mcp)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  <tr>
                    <td className="py-3 px-5 font-medium text-slate-900">Best For</td>
                    <td className="py-3 px-5 text-slate-600">
                      Production external apps, CI/CD pipelines, and single-host SaaS backends needing lowest latency and zero middleman.
                    </td>
                    <td className="py-3 px-5 text-slate-600">
                      Multi-host orchestration agents managing several PHP shared hosts through one unified endpoint.
                    </td>
                  </tr>
                  <tr>
                    <td className="py-3 px-5 font-medium text-slate-900">Tool Arguments</td>
                    <td className="py-3 px-5 text-slate-600">
                      No <span className="font-mono text-slate-800">host_id</span> needed — calls execute directly on the target PHP server.
                    </td>
                    <td className="py-3 px-5 text-slate-600">
                      Accepts <span className="font-mono text-slate-800">host_id</span> to route across registered hosts.
                    </td>
                  </tr>
                  <tr>
                    <td className="py-3 px-5 font-medium text-slate-900">Exposed Capabilities</td>
                    <td className="py-3 px-5 text-slate-600 font-mono tabular-nums">
                      {TOTAL_TOOLS_COUNT} tools · {PHP_MCP_RESOURCES.length} resources · {PHP_MCP_PROMPTS.length} prompts (includes Multi-Domain, Domain Forms, ZIP Plugins + dynamic plugin_&lt;slug&gt;_* tools, JIT admin &amp; PHP token tools)
                    </td>
                    <td className="py-3 px-5 text-slate-600 font-mono tabular-nums">
                      119 tools · 7 prompts · /.well-known/mcp.json (includes multi-host registry, KV store, scheduled webhooks, MariaDB/SQLite batch, scoped token policies, &amp; agent self-upgrade)
                    </td>
                  </tr>
                  <tr>
                    <td className="py-3 px-5 font-medium text-slate-900">Token Source</td>
                    <td className="py-3 px-5 text-slate-600">
                      <span className="font-mono text-slate-800">config/config.php</span> (<span className="font-mono">mcp.token</span>),{' '}
                      <span className="font-mono text-slate-800">PAPIHOST_MCP_TOKEN</span>, or hashed tokens in{' '}
                      <span className="font-mono text-slate-800">members.sqlite</span>.
                    </td>
                    <td className="py-3 px-5 text-slate-600">
                      Control-plane tokens issued in the <span className="font-medium">MCP &amp; AI Agents</span> tab or{' '}
                      <span className="font-mono text-slate-800">PAPIHOST_CONFIG</span>.
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* TAB 2: AUTH & SECURITY */}
      {activeTab === 'auth' && (
        <div className="space-y-6">
          {/* 3 Authorization Tiers */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-start gap-2.5">
              <KeyRound className="w-4 h-4 text-blue-600 mt-0.5 shrink-0" />
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Three-Tier Authorization Model
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Enforced strictly inside <span className="font-mono">Security::authenticateMcpRequest()</span> and{' '}
                  <span className="font-mono">McpServer::handleToolCall()</span> on every HTTP request.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
              <div className="p-5 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-mono font-semibold text-amber-700">root_admin</span>
                  <span className="font-mono tabular-nums text-slate-500">
                    {TOTAL_TOOLS_COUNT} / {TOTAL_TOOLS_COUNT} tools
                  </span>
                </div>
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  Host Owner &amp; Platform Automation
                </h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Authenticated via <span className="font-mono">mcp.token</span> in{' '}
                  <span className="font-mono">config/config.php</span>, the{' '}
                  <span className="font-mono">PAPIHOST_MCP_TOKEN</span> env var, or static admin entries in{' '}
                  <span className="font-mono">mcp.tokens</span>.
                </p>
                <div className="pt-1 text-xs text-slate-500">
                  Exclusive privileges: <span className="font-mono text-slate-800">papihost_grant_member_admin</span>,{' '}
                  <span className="font-mono text-slate-800">papihost_revoke_member_admin</span>, multi-domain hosting (<span className="font-mono text-slate-800">papihost_domains_*</span>), domain form mutations &amp; submissions (<span className="font-mono text-slate-800">papihost_forms_*</span>), ZIP plugin lifecycle &amp; dynamic tools (<span className="font-mono text-slate-800">papihost_plugins_*</span> / <span className="font-mono text-slate-800">plugin_*</span>), and minting/revoking admin tokens.
                </div>
              </div>

              <div className="p-5 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-mono font-semibold text-blue-700">admin</span>
                  <span className="font-mono tabular-nums text-slate-500">
                    {ADMIN_TOOLS_COUNT} / {TOTAL_TOOLS_COUNT} tools
                  </span>
                </div>
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  Delegated CI/CD &amp; Ops Engineers
                </h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  SQLite-backed admin token (<span className="font-mono">ph_pmcp_...</span>) bound to an active
                  member with an unexpired <span className="font-mono">admin</span> role. Supports automatic expiration.
                </p>
                <div className="pt-1 text-xs text-slate-500">
                  Guardrail: Cannot grant admin roles, modify member roles/expirations, manage multi-domain configs, domain form submissions, or install/enable PHP plugins, or create/revoke admin tokens.
                </div>
              </div>

              <div className="p-5 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-mono font-semibold text-green-700">member</span>
                  <span className="font-mono tabular-nums text-slate-500">
                    {MEMBER_TOOLS_COUNT}–{MEMBER_TOOLS_COUNT + MEMBER_EMAIL_OPTIN_COUNT} / {TOTAL_TOOLS_COUNT} tools
                  </span>
                </div>
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  Isolated Multi-Tenant External Apps
                </h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Static or SQLite member token pinned strictly to a single <span className="font-mono">member_id</span>.
                  Can access only that member&apos;s SQLite DBs and ZIP virtual filesystem, read-only schema/validation (<span className="font-mono">papihost_forms_schema</span> / <span className="font-mono">validate</span> and <span className="font-mono">papihost_plugins_schema</span> / <span className="font-mono">validate</span>), plus{' '}
                  <span className="font-mono">papihost_send_email</span> if <span className="font-mono">allow_email: true</span>.
                </p>
                <div className="pt-1 text-xs text-slate-500">
                  Guardrail: Any cross-member <span className="font-mono">member_id</span> argument is denied and logged.
                </div>
              </div>
            </div>
          </section>

          {/* Server Configuration & Production Hardening */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-sm font-semibold text-slate-900">
                    Server-Side Configuration (<span className="font-mono">config/config.php</span>)
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Stored outside <span className="font-mono">public/</span> with defense-in-depth HTTP deny rules.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void copyText(
                      'php-config-snippet',
                      `'mcp' => [
    'enabled' => true,
    // Primary root_admin token (16+ chars, or set PAPIHOST_MCP_TOKEN env var)
    'token' => getenv('PAPIHOST_MCP_TOKEN') ?: 'ph_mcp_replace_with_64_hex_secret',
    // Optional static member-scoped tokens (dynamic hashed tokens also live in members.sqlite)
    'tokens' => [
        [
            'label' => 'External SaaS Tenant',
            'token' => 'ph_mcp_member_secret_here',
            'scope' => 'member',
            'member_id' => '${sampleMemberId.trim() || 'ada-dev'}',
            'allow_email' => false,
        ],
    ],
    // Leave empty for server-to-server/CLI clients. Never use '*'.
    // Add exact origins only if a browser app calls /mcp directly:
    'allowed_origins' => [
        // 'https://app.example.com',
    ],
],
'read_only' => false,           // Set true for read-only diagnostics agents
'allow_db_writes' => false,     // Keep false unless host PDO writes are required
'rate_limit_per_min' => 120,    // Per-token requests per minute
'allowed_ips' => [],            // Optional static egress IP allowlist`
                    )
                  }
                  className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  {copiedKey === 'php-config-snippet' ? (
                    <Check className="w-3.5 h-3.5 text-green-700" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedKey === 'php-config-snippet' ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              <pre className="p-5 bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed overflow-auto">
                <code>{`'mcp' => [
    'enabled' => true,
    // Primary root_admin token (16+ chars, or set PAPIHOST_MCP_TOKEN env var)
    'token' => getenv('PAPIHOST_MCP_TOKEN') ?: 'ph_mcp_replace_with_64_hex_secret',
    // Optional static member-scoped tokens (dynamic hashed tokens also live in members.sqlite)
    'tokens' => [
        [
            'label' => 'External SaaS Tenant',
            'token' => 'ph_mcp_member_secret_here',
            'scope' => 'member',
            'member_id' => '${sampleMemberId.trim() || 'ada-dev'}',
            'allow_email' => false,
        ],
    ],
    // Leave empty for server-to-server/CLI clients. Never use '*'.
    // Add exact origins only if a browser app calls /mcp directly:
    'allowed_origins' => [
        // 'https://app.example.com',
    ],
],
'read_only' => false,           // Set true for read-only diagnostics agents
'allow_db_writes' => false,     // Keep false unless host PDO writes are required
'rate_limit_per_min' => 120,    // Per-token requests per minute
'allowed_ips' => [],            // Optional static egress IP allowlist`}</code>
              </pre>
            </section>

            <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex items-start gap-2.5">
                <ShieldCheck className="w-4 h-4 text-blue-600 mt-0.5 shrink-0" />
                <div>
                  <h2 className="font-display text-sm font-semibold text-slate-900">
                    Production Security Checklist
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Built-in defenses enforced automatically by the PHP agent.
                  </p>
                </div>
              </div>

              <div className="divide-y divide-slate-100 text-xs">
                <div className="py-3 space-y-1">
                  <div className="font-medium text-slate-900">1. Keep Tokens Server-Side</div>
                  <p className="text-slate-600 leading-relaxed">
                    External web apps should proxy MCP tool calls through their own backend API route (Next.js Route Handler, FastAPI, Laravel controller) so Bearer tokens never enter browser DevTools.
                  </p>
                </div>
                <div className="py-3 space-y-1">
                  <div className="font-medium text-slate-900">2. DNS-Rebinding &amp; Origin Protection</div>
                  <p className="text-slate-600 leading-relaxed">
                    Requests with no <span className="font-mono">Origin</span> header (backends, CLI, GitHub Actions) are accepted. Requests with an <span className="font-mono">Origin</span> header must match the host or an exact entry in <span className="font-mono">mcp.allowed_origins</span> (<span className="font-mono">*</span> is explicitly ignored).
                  </p>
                </div>
                <div className="py-3 space-y-1">
                  <div className="font-medium text-slate-900">3. Path Confinement &amp; Secret Blocking</div>
                  <p className="text-slate-600 leading-relaxed">
                    File tools canonicalize paths via <span className="font-mono">realpath()</span> inside <span className="font-mono">site_root</span> and unconditionally block <span className="font-mono">.env</span>, <span className="font-mono">config.php</span>, <span className="font-mono">.htpasswd</span>, <span className="font-mono">php.ini</span>, and PapiHost internal folders (<span className="font-mono">config/</span>, <span className="font-mono">storage/</span>, <span className="font-mono">src/</span>, <span className="font-mono">bin/</span>).
                  </p>
                </div>
                <div className="py-3 space-y-1">
                  <div className="font-medium text-slate-900">4. Immutable Audit Logging</div>
                  <p className="text-slate-600 leading-relaxed">
                    Every allowed, denied, or failed MCP tool call writes a JSONL event with timestamp, client IP, actor, and tier to <span className="font-mono">storage/data/audit.log</span>.
                  </p>
                </div>
              </div>
            </section>
          </div>
        </div>
      )}

      {/* TAB 3: REAL-WORLD USE CASES */}
      {activeTab === 'use-cases' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left selector rail */}
          <aside className="lg:col-span-4 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-3.5 border-b border-slate-200 flex items-center gap-2">
              <Layers className="w-4 h-4 text-blue-600 shrink-0" />
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Integration Blueprints
              </h2>
            </div>
            <div className="divide-y divide-slate-100">
              {MCP_USE_CASES.map((uc, idx) => {
                const selected = uc.id === activeUseCase.id;
                return (
                  <button
                    key={uc.id}
                    type="button"
                    onClick={() => setSelectedUseCaseId(uc.id)}
                    className={`w-full text-left p-4 transition-colors ${
                      selected ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                      <span className="font-mono tabular-nums">0{idx + 1} · {uc.audience}</span>
                      <span className={`font-mono font-medium ${TIER_TEXT_CLASS[uc.minTier]}`}>
                        {TIER_LABELS[uc.minTier]}
                      </span>
                    </div>
                    <div
                      className={`mt-1 text-sm font-semibold leading-snug ${
                        selected ? 'text-blue-900' : 'text-slate-900'
                      }`}
                    >
                      {uc.title}
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Right detail view */}
          <article className="lg:col-span-8 space-y-5">
            <section className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span>{activeUseCase.audience}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      Minimum tier:{' '}
                      <span className={`font-mono font-medium ${TIER_TEXT_CLASS[activeUseCase.minTier]}`}>
                        {TIER_LABELS[activeUseCase.minTier]}
                      </span>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{activeUseCase.tools.length} tools</span>
                  </div>
                  <h2 className="font-display text-lg font-bold text-slate-900">
                    {activeUseCase.title}
                  </h2>
                  <p className="text-sm text-slate-600 leading-relaxed">{activeUseCase.summary}</p>
                </div>

                <button
                  type="button"
                  onClick={handleLaunchUseCaseInInspector}
                  className="h-9 px-3.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 self-start"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>Try in Live Inspector</span>
                </button>
              </div>

              {/* Mechanism -> Outcome summary row */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-slate-200 text-xs">
                <div>
                  <div className="font-medium text-slate-500">MCP Mechanism</div>
                  <div className="mt-1 font-mono text-slate-900">{activeUseCase.mechanism}</div>
                </div>
                <div>
                  <div className="font-medium text-slate-500">Operational Outcome</div>
                  <div className="mt-1 text-slate-700 leading-relaxed">{activeUseCase.benefit}</div>
                </div>
              </div>

              {/* Step-by-step Orchestration Flow */}
              <div className="pt-4 border-t border-slate-200 space-y-3">
                <div className="text-xs font-semibold text-slate-800">
                  Orchestration Sequence
                </div>
                <ol className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {activeUseCase.steps.map((step, index) => (
                    <li
                      key={step.title}
                      className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-slate-900">
                          <span className="font-mono tabular-nums text-slate-400 mr-1.5">
                            0{index + 1}.
                          </span>
                          {step.title}
                        </span>
                      </div>
                      <div className="font-mono text-[11px] text-blue-700">{step.tool}</div>
                      <p className="text-xs text-slate-600 leading-relaxed">{step.detail}</p>
                    </li>
                  ))}
                </ol>
              </div>
            </section>

            {/* Runnable Example Code */}
            <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs">
                  <span className="font-mono font-medium text-slate-900">
                    {activeUseCase.codeFilename}
                  </span>
                  <span className="text-slate-400 mx-2" aria-hidden="true">·</span>
                  <span className="text-slate-500">{activeUseCase.codeLanguage}</span>
                </div>
                <button
                  type="button"
                  onClick={() => void copyText(`uc-${activeUseCase.id}`, activeUseCaseCode)}
                  className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  {copiedKey === `uc-${activeUseCase.id}` ? (
                    <Check className="w-3.5 h-3.5 text-green-700" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedKey === `uc-${activeUseCase.id}` ? 'Copied' : 'Copy Example'}</span>
                </button>
              </div>
              <pre className="p-5 bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed overflow-auto max-h-[460px]">
                <code>{activeUseCaseCode}</code>
              </pre>
            </section>
          </article>
        </div>
      )}

      {/* TAB 4: FULL TOOL, RESOURCE & PROMPT REFERENCE */}
      {activeTab === 'reference' && (
        <div className="space-y-6">
          {/* Multi-Domain Hosting MCP Quick Presets */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <Globe className="w-4 h-4 text-blue-600 mt-0.5 shrink-0" />
                <div>
                  <h2 className="font-display text-sm font-semibold text-slate-900">
                    Multi-Domain Hosting MCP Tools ({MULTI_DOMAIN_TOOLS.length}) — Single HTML, Site Proxy &amp; ZIP Site
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    One-click Inspector presets targeting{' '}
                    <span className="font-mono text-slate-800">{sampleDomain.trim() || 'launch.example.com'}</span>.
                    All 13 <span className="font-mono">papihost_domains_*</span> tools require{' '}
                    <span className="font-mono text-amber-700">root_admin</span>.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setToolCategory('domains');
                    setToolTierFilter('all');
                    setToolSearch('');
                  }}
                  className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md whitespace-nowrap"
                >
                  Filter Table to Domains
                </button>
              </div>
            </div>

            <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 bg-slate-50/40">
              {MULTI_DOMAIN_TOOLS.map((tool) => (
                <div
                  key={tool.name}
                  className="bg-white border border-slate-200 rounded-lg p-3 flex flex-col justify-between gap-2.5"
                >
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-slate-900 truncate" title={tool.name}>
                        {tool.name}
                      </span>
                      <span className="text-[11px] font-medium text-slate-500 shrink-0">
                        {getDomainToolScopeLabel(tool.name)}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-600 leading-relaxed line-clamp-2">
                      {tool.summary}
                    </p>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100">
                    <div className="flex items-center gap-2 text-[11px]">
                      <span className={tool.mutates ? 'text-amber-700 font-medium' : 'text-slate-500'}>
                        {tool.mutates ? 'Write' : 'Read'}
                      </span>
                      <span className="text-slate-300" aria-hidden="true">·</span>
                      <span className={`font-mono ${TIER_TEXT_CLASS[tool.minTier]}`}>
                        {tool.minTier}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleLaunchToolInInspector(tool)}
                      className="h-7 px-2.5 bg-slate-100 hover:bg-blue-600 text-slate-800 hover:text-white text-[11px] font-medium rounded inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                    >
                      <Play className="w-3 h-3" />
                      <span>Open in Inspector</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Domain Forms MCP Quick Presets */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <ClipboardList className="w-4 h-4 text-blue-600 mt-0.5 shrink-0" />
                <div>
                  <h2 className="font-display text-sm font-semibold text-slate-900">
                    Domain Forms MCP Tools ({DOMAIN_FORMS_TOOLS.length}) &amp; Prompt Presets
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    One-click Inspector presets targeting{' '}
                    <span className="font-mono text-slate-800">{sampleDomain.trim() || 'launch.example.com'}</span>.
                    Write and submission tools require <span className="font-mono text-amber-700">root_admin</span>;{' '}
                    <span className="font-mono">schema</span> and <span className="font-mono">validate</span> are open to all tiers.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {BUILD_DOMAIN_FORM_PROMPT && (
                  <button
                    type="button"
                    onClick={() => handleLaunchPromptInInspector(BUILD_DOMAIN_FORM_PROMPT)}
                    className="h-8 px-3 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Open build-domain-form in Inspector</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setToolCategory('forms');
                    setToolTierFilter('all');
                    setToolSearch('');
                  }}
                  className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md whitespace-nowrap"
                >
                  Filter Table to Forms
                </button>
              </div>
            </div>

            <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 bg-slate-50/40">
              {DOMAIN_FORMS_TOOLS.map((tool) => (
                <div
                  key={tool.name}
                  className="bg-white border border-slate-200 rounded-lg p-3 flex flex-col justify-between gap-2.5"
                >
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-slate-900 truncate">
                        {tool.name}
                      </span>
                      <span
                        className={`font-mono text-[11px] shrink-0 ${TIER_TEXT_CLASS[tool.minTier]}`}
                      >
                        {tool.minTier}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-600 leading-relaxed line-clamp-2">
                      {tool.summary}
                    </p>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100">
                    <span
                      className={`text-[11px] font-medium ${
                        tool.mutates ? 'text-amber-700' : 'text-slate-500'
                      }`}
                    >
                      {tool.mutates ? 'Write' : 'Read'}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleLaunchToolInInspector(tool)}
                      className="h-7 px-2.5 bg-slate-100 hover:bg-blue-600 text-slate-800 hover:text-white text-[11px] font-medium rounded inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                    >
                      <Play className="w-3 h-3" />
                      <span>Open in Inspector</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Plugin Ecosystem MCP Quick Presets */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <Puzzle className="w-4 h-4 text-blue-600 mt-0.5 shrink-0" />
                <div>
                  <h2 className="font-display text-sm font-semibold text-slate-900">
                    Plugins Ecosystem MCP Tools ({PLUGINS_TOOLS.length}) &amp; Dynamic <span className="font-mono">plugin_&lt;slug&gt;_*</span> Discovery
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Stage ZIP uploads, fetch HTTPS <span className="font-mono">.zip</span> or private Git repos via server-side <span className="font-mono">credential_id</span>, verify Ed25519 signatures, scope plugins per domain, or check static <span className="font-mono">registry.json</span> updates. Lifecycle tools require{' '}
                    <span className="font-mono text-amber-700">root_admin</span>;{' '}
                    <span className="font-mono">schema</span> and <span className="font-mono">validate</span> are open to all tiers.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {MANAGE_PLUGIN_LIFECYCLE_PROMPT && (
                  <button
                    type="button"
                    onClick={() => handleLaunchPromptInInspector(MANAGE_PLUGIN_LIFECYCLE_PROMPT)}
                    className="h-8 px-3 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Open manage-plugin-lifecycle</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setToolCategory('plugins');
                    setToolTierFilter('all');
                    setToolSearch('');
                  }}
                  className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md whitespace-nowrap"
                >
                  Filter Table to Plugins ({PLUGINS_TOOLS.length})
                </button>
              </div>
            </div>

            <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 bg-slate-50/40">
              {PLUGINS_QUICK_PRESETS.map((tool) => (
                <div
                  key={tool.name}
                  className="bg-white border border-slate-200 rounded-lg p-3 flex flex-col justify-between gap-2.5"
                >
                  <div className="space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-slate-900 break-words">
                        {tool.name}
                      </span>
                      <span
                        className={`font-mono text-[11px] shrink-0 ${TIER_TEXT_CLASS[tool.minTier]}`}
                      >
                        {tool.minTier}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-600 leading-relaxed line-clamp-2">
                      {tool.summary}
                    </p>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100">
                    <span
                      className={`text-[11px] font-medium ${
                        tool.mutates ? 'text-amber-700' : 'text-slate-500'
                      }`}
                    >
                      {tool.mutates ? 'Write' : 'Read'}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleLaunchToolInInspector(tool)}
                      className="h-7 px-2.5 bg-slate-100 hover:bg-blue-600 text-slate-800 hover:text-white text-[11px] font-medium rounded inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                    >
                      <Play className="w-3 h-3" />
                      <span>Open in Inspector</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="p-5 border-b border-slate-200 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <Wrench className="w-4 h-4 text-blue-600 mt-0.5 shrink-0" />
                  <div>
                    <h2 className="font-display text-sm font-semibold text-slate-900">
                      Native PHP MCP Tools Catalog
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Click any tool row to inspect its exact parameters, copy a ready JSON-RPC payload,
                      or launch it in the Live Inspector.
                    </p>
                  </div>
                </div>
                <div className="text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap">
                  Showing {filteredTools.length} of {PHP_MCP_TOOLS.length} tools
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                <div className="md:col-span-5 relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={toolSearch}
                    onChange={(e) => setToolSearch(e.target.value)}
                    placeholder="Filter by tool name, parameter, or description..."
                    className="w-full h-9 pl-8 pr-3 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                  />
                </div>

                <div className="md:col-span-4">
                  <select
                    aria-label="Filter tools by category"
                    value={toolCategory}
                    onChange={(e) => setToolCategory(e.target.value as 'all' | McpToolCategory)}
                    className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                  >
                    <option value="all">All Categories ({PHP_MCP_TOOLS.length})</option>
                    {(Object.keys(MCP_CATEGORY_LABELS) as McpToolCategory[]).map((cat) => (
                      <option key={cat} value={cat}>
                        {MCP_CATEGORY_LABELS[cat]} (
                        {PHP_MCP_TOOLS.filter((t) => t.category === cat).length})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="md:col-span-3">
                  <select
                    aria-label="Filter tools by minimum tier"
                    value={toolTierFilter}
                    onChange={(e) => setToolTierFilter(e.target.value as 'all' | McpAuthTier)}
                    className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                  >
                    <option value="all">All Auth Tiers</option>
                    <option value="member">member (workspace)</option>
                    <option value="admin">admin (host ops)</option>
                    <option value="root_admin">root_admin (elevation)</option>
                  </select>
                </div>
              </div>
            </div>

            {filteredTools.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <p className="text-sm font-medium text-slate-800">No tools match your filter</p>
                <p className="text-xs text-slate-500">
                  Clear the search query or switch category and tier filters back to All.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setToolSearch('');
                    setToolCategory('all');
                    setToolTierFilter('all');
                  }}
                  className="mt-2 h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md"
                >
                  Reset Filters
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500">
                      <th className="py-2.5 px-5 font-medium">Tool Name</th>
                      <th className="py-2.5 px-3 font-medium">Category</th>
                      <th className="py-2.5 px-3 font-medium">Min Tier</th>
                      <th className="py-2.5 px-3 font-medium">Access</th>
                      <th className="py-2.5 px-4 font-medium">Summary</th>
                      <th className="py-2.5 px-5 font-medium text-right">Preset</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredTools.map((tool) => {
                      const isExpanded = expandedToolName === tool.name;
                      const rpcJson = buildToolRpcSnippet(tool);
                      return (
                        <React.Fragment key={tool.name}>
                          <tr
                            onClick={() =>
                              setExpandedToolName((curr) => (curr === tool.name ? null : tool.name))
                            }
                            className={`cursor-pointer transition-colors ${
                              isExpanded ? 'bg-blue-50/40' : 'hover:bg-slate-50/80'
                            }`}
                          >
                            <td className="py-2.5 px-5 font-mono font-medium text-slate-900 whitespace-nowrap">
                              <span className="inline-flex items-center gap-1.5">
                                {isExpanded ? (
                                  <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                ) : (
                                  <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                )}
                                <span>{tool.name}</span>
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                              {MCP_CATEGORY_LABELS[tool.category]}
                            </td>
                            <td
                              className={`py-2.5 px-3 font-mono whitespace-nowrap ${TIER_TEXT_CLASS[tool.minTier]}`}
                            >
                              {TIER_LABELS[tool.minTier]}
                              {tool.emailOptIn ? ' (+email member)' : ''}
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap">
                              <span className={tool.mutates ? 'text-amber-700 font-medium' : 'text-slate-600'}>
                                {tool.mutates ? 'Write' : 'Read'}
                              </span>
                            </td>
                            <td className="py-2.5 px-4 text-slate-600 max-w-md">{tool.summary}</td>
                            <td className="py-2.5 px-5 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleLaunchToolInInspector(tool);
                                }}
                                className="h-7 px-2.5 bg-slate-100 hover:bg-blue-600 text-slate-800 hover:text-white text-[11px] font-medium rounded inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                              >
                                <Play className="w-3 h-3" />
                                <span>Open in Inspector</span>
                              </button>
                            </td>
                          </tr>

                          {isExpanded && (
                            <tr className="bg-slate-50/70">
                              <td colSpan={6} className="p-5 border-t border-slate-100">
                                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                                  <div className="lg:col-span-6 space-y-3">
                                    <div className="text-xs font-semibold text-slate-800">
                                      Input Parameters
                                    </div>
                                    {tool.params.length === 0 ? (
                                      <p className="text-xs text-slate-500">
                                        Takes no arguments (<span className="font-mono">{'{}'}</span>).
                                      </p>
                                    ) : (
                                      <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg bg-white">
                                        {tool.params.map((param) => (
                                          <div key={param.name} className="px-3.5 py-2.5 text-xs">
                                            <div className="flex flex-wrap items-center gap-2">
                                              <span className="font-mono font-medium text-slate-900">
                                                {param.name}
                                              </span>
                                              <span className="text-slate-300" aria-hidden="true">·</span>
                                              <span className="font-mono text-slate-500">{param.type}</span>
                                              {param.required && (
                                                <>
                                                  <span className="text-slate-300" aria-hidden="true">·</span>
                                                  <span className="text-red-700 font-medium">required</span>
                                                </>
                                              )}
                                            </div>
                                            <p className="mt-1 text-slate-600">{param.description}</p>
                                          </div>
                                        ))}
                                      </div>
                                    )}

                                    <div className="flex flex-wrap items-center gap-2 pt-1">
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          handleLaunchToolInInspector(tool);
                                        }}
                                        className="h-8 px-3 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                                      >
                                        <Play className="w-3.5 h-3.5" />
                                        <span>Open in Inspector</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          void copyText(`tool-${tool.name}`, rpcJson);
                                        }}
                                        className="h-8 px-3 bg-white hover:bg-slate-100 border border-slate-300 text-slate-800 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                                      >
                                        {copiedKey === `tool-${tool.name}` ? (
                                          <Check className="w-3.5 h-3.5 text-green-700" />
                                        ) : (
                                          <Copy className="w-3.5 h-3.5" />
                                        )}
                                        <span>
                                          {copiedKey === `tool-${tool.name}` ? 'Copied JSON' : 'Copy JSON-RPC'}
                                        </span>
                                      </button>
                                    </div>
                                  </div>

                                  <div className="lg:col-span-6">
                                    <div className="text-xs font-semibold text-slate-800 mb-2">
                                      Sample JSON-RPC Request
                                    </div>
                                    <pre className="p-3.5 bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed rounded-lg overflow-auto">
                                      <code>{rpcJson}</code>
                                    </pre>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Resources & Prompts */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Native MCP Resources (<span className="font-mono">resources/list</span> &amp;{' '}
                  <span className="font-mono">resources/read</span>)
                </h2>
                <span className="font-mono text-xs text-slate-500 tabular-nums">
                  {PHP_MCP_RESOURCES.length} URIs
                </span>
              </div>
              <div className="divide-y divide-slate-100">
                {PHP_MCP_RESOURCES.map((res) => (
                  <div key={res.uri} className="p-4 flex items-start justify-between gap-4 text-xs">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-semibold text-slate-900">{res.uri}</span>
                        <span className="text-slate-300" aria-hidden="true">·</span>
                        <span className="font-mono text-slate-500">{res.mimeType}</span>
                        <span className="text-slate-300" aria-hidden="true">·</span>
                        <span className={`font-mono ${TIER_TEXT_CLASS[res.minTier]}`}>
                          {res.minTier}
                        </span>
                      </div>
                      <p className="text-slate-600">{res.description}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        onOpenInInspector({
                          mode: 'direct-php',
                          method: 'resources/read',
                          params: JSON.stringify({ uri: res.uri }, null, 2),
                          label: res.uri,
                        })
                      }
                      className="h-7 px-2.5 bg-slate-100 hover:bg-slate-200 text-slate-800 text-[11px] font-medium rounded whitespace-nowrap shrink-0"
                    >
                      Inspect
                    </button>
                  </div>
                ))}
              </div>
            </section>

            <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Native MCP Prompts (<span className="font-mono">prompts/list</span> &amp;{' '}
                  <span className="font-mono">prompts/get</span>)
                </h2>
                <span className="font-mono text-xs text-slate-500 tabular-nums">
                  {PHP_MCP_PROMPTS.length} prompts
                </span>
              </div>
              <div className="divide-y divide-slate-100">
                {PHP_MCP_PROMPTS.map((prompt) => (
                  <div key={prompt.name} className="p-4 flex items-start justify-between gap-4 text-xs">
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-semibold text-slate-900">{prompt.name}</span>
                        <span className="text-slate-300" aria-hidden="true">·</span>
                        <span className={`font-mono ${TIER_TEXT_CLASS[prompt.minTier]}`}>
                          {prompt.minTier}
                        </span>
                      </div>
                      <p className="text-slate-600 leading-relaxed">{prompt.description}</p>
                      {prompt.arguments.length > 0 && (
                        <div className="text-[11px] text-slate-500">
                          Args:{' '}
                          {prompt.arguments.map((arg, idx) => (
                            <React.Fragment key={arg.name}>
                              {idx > 0 && <span className="text-slate-300 mx-1">·</span>}
                              <span className="font-mono text-slate-700">{arg.name}</span>
                              {arg.required ? ' (required)' : ''}
                            </React.Fragment>
                          ))}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleLaunchPromptInInspector(prompt)}
                      className="h-7 px-2.5 bg-slate-100 hover:bg-blue-600 text-slate-800 hover:text-white text-[11px] font-medium rounded inline-flex items-center gap-1 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Play className="w-3 h-3" />
                      <span>Open in Inspector</span>
                    </button>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </div>
      )}

      {/* TAB 5: TROUBLESHOOTING & ERROR REFERENCE */}
      {activeTab === 'troubleshooting' && (
        <div className="space-y-6">
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-start gap-2.5">
              <BookOpen className="w-4 h-4 text-blue-600 mt-0.5 shrink-0" />
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  HTTP &amp; JSON-RPC Error Reference
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Common connectivity issues on shared hosting (IONOS, cPanel, OVH, Plesk, Hostinger) and
                  how to resolve them cleanly.
                </p>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500">
                    <th className="py-2.5 px-5 font-medium whitespace-nowrap">HTTP Status</th>
                    <th className="py-2.5 px-4 font-medium whitespace-nowrap">JSON-RPC Code</th>
                    <th className="py-2.5 px-4 font-medium">Root Cause</th>
                    <th className="py-2.5 px-5 font-medium">Fix</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {MCP_ERROR_ROWS.map((row) => (
                    <tr key={`${row.httpStatus}-${row.rpcCode}`} className="hover:bg-slate-50/60">
                      <td className="py-3 px-5 font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                        {row.httpStatus}
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {row.rpcCode}
                      </td>
                      <td className="py-3 px-4 text-slate-700 leading-relaxed">{row.cause}</td>
                      <td className="py-3 px-5 text-slate-600 leading-relaxed">{row.resolution}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Verify Your Live Shared Host Right Now
              </h3>
              <p className="text-xs text-slate-600">
                Run the automated 7-step Streamable HTTP conformance suite against{' '}
                <span className="font-mono text-slate-900">{effectiveMcpUrl}</span> in the MCP &amp; AI Agents panel.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('mcp')}
              className="h-9 px-4 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 self-start"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Run Conformance Test</span>
            </button>
          </section>
        </div>
      )}
    </div>
  );
}
