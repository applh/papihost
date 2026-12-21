'use client';

import React, { useMemo, useState, useSyncExternalStore } from 'react';
import {
  Check,
  Copy,
  KeyRound,
  Play,
  Plus,
  Terminal,
  Trash2,
} from 'lucide-react';
import type { HostItem, McpTokenItem } from './types';
import { formatShortTime } from './types';

interface McpTokenDraft {
  hostId: string;
  memberId: string;
  label: string;
}

interface McpAgentsPanelProps {
  token: string;
  hosts: HostItem[];
  mcpTokens: McpTokenItem[];
  envMcpActive: boolean;
  initialTokenDraft?: McpTokenDraft | null;
  onClearTokenDraft?: () => void;
  onRefreshTokens: () => Promise<void>;
}

const MCP_METHODS = [
  { id: 'initialize', label: 'initialize', params: '{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"papihost-inspector","version":"1.1.0"}}' },
  { id: 'tools/list', label: 'tools/list', params: '{}' },
  { id: 'resources/list', label: 'resources/list', params: '{}' },
  { id: 'prompts/list', label: 'prompts/list', params: '{}' },
  { id: 'tools/call', label: 'tools/call (papihost_list_hosts)', params: '{"name":"papihost_list_hosts","arguments":{}}' },
  { id: 'tools/call:php_src', label: 'tools/call (papihost_get_php_src)', params: '{"name":"papihost_get_php_src","arguments":{}}' },
  { id: 'tools/call:health', label: 'tools/call (papihost_host_health)', params: '{"name":"papihost_host_health","arguments":{}}' },
  { id: 'tools/call:zip_upgrade', label: 'tools/call (papihost_upgrade_project_zip · dry_run)', params: '{"name":"papihost_upgrade_project_zip","arguments":{"version":"v2.0.0","mode":"replace","strip_root":true,"preserve_paths":["uploads",".well-known"],"maintenance_mode":true,"dry_run":true,"zip_base64":"<BASE64_ZIP>"}}' },
  { id: 'tools/call:zip_url', label: 'tools/call (papihost_upgrade_project_from_url · dry_run)', params: '{"name":"papihost_upgrade_project_from_url","arguments":{"url":"https://github.com/owner/repo/archive/refs/tags/v2.0.0.zip","version":"v2.0.0","mode":"replace","strip_root":true,"maintenance_mode":true,"dry_run":true}}' },
  { id: 'tools/call:zip_stage', label: 'tools/call (papihost_stage_zip_chunk)', params: '{"name":"papihost_stage_zip_chunk","arguments":{"chunk_index":0,"total_chunks":1,"chunk_base64":"<BASE64_CHUNK>"}}' },
  { id: 'tools/call:releases', label: 'tools/call (papihost_list_releases)', params: '{"name":"papihost_list_releases","arguments":{"limit":20}}' },
  { id: 'tools/call:agent_upgrade', label: 'tools/call (papihost_upgrade_agent · dry_run)', params: '{"name":"papihost_upgrade_agent","arguments":{"dry_run":true}}' },
  { id: 'tools/call:email_logs', label: 'tools/call (papihost_list_email_logs)', params: '{"name":"papihost_list_email_logs","arguments":{"limit":20}}' },
  { id: 'tools/call:send_email', label: 'tools/call (papihost_send_email)', params: '{"name":"papihost_send_email","arguments":{"to":"member@example.com","subject":"Hello from PapiHost MCP","text":"Sent via signed PHP host agent."}}' },
  { id: 'tools/call:members_list', label: 'tools/call (papihost_list_members)', params: '{"name":"papihost_list_members","arguments":{}}' },
  { id: 'tools/call:members_create', label: 'tools/call (papihost_create_member)', params: '{"name":"papihost_create_member","arguments":{"name":"Ada Lovelace","email":"ada@example.com","quota_mb":25}}' },
  { id: 'tools/call:ws_status', label: 'tools/call (papihost_workspace_status)', params: '{"name":"papihost_workspace_status","arguments":{"member_id":"ada-dev"}}' },
  { id: 'tools/call:ws_db', label: 'tools/call (papihost_workspace_db_query)', params: '{"name":"papihost_workspace_db_query","arguments":{"member_id":"ada-dev","db_name":"main","mode":"tables"}}' },
  { id: 'tools/call:ws_vfs', label: 'tools/call (papihost_workspace_vfs_list)', params: '{"name":"papihost_workspace_vfs_list","arguments":{"member_id":"ada-dev"}}' },
] as const;

export default function McpAgentsPanel({
  token,
  hosts,
  mcpTokens,
  envMcpActive,
  initialTokenDraft,
  onClearTokenDraft,
  onRefreshTokens,
}: McpAgentsPanelProps) {
  const [endpointMode, setEndpointMode] = useState<'direct-php' | 'control-plane'>(
    hosts.length > 0 ? 'direct-php' : 'control-plane'
  );
  const [clientTab, setClientTab] = useState<'aistudio' | 'mcp-json' | 'gemini-cli' | 'curl'>(
    'mcp-json'
  );
  const [newTokenLabel, setNewTokenLabel] = useState(
    initialTokenDraft?.label || 'Google AI Studio Agent'
  );
  const [tokenScopeKind, setTokenScopeKind] = useState<'admin' | 'member'>(
    initialTokenDraft ? 'member' : 'admin'
  );
  const [scopeHostId, setScopeHostId] = useState<string>(
    initialTokenDraft?.hostId || hosts[0]?.id || ''
  );
  const [scopeMemberId, setScopeMemberId] = useState<string>(initialTokenDraft?.memberId || '');
  const [scopeAllowEmail, setScopeAllowEmail] = useState<boolean>(false);
  const [creatingToken, setCreatingToken] = useState(false);
  const [newlyCreatedToken, setNewlyCreatedToken] = useState<string | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const effectiveScopeHostId = scopeHostId || hosts[0]?.id || '';

  // Live MCP Inspector state
  const [selectedPreset, setSelectedPreset] = useState<string>('tools/list');
  const [rpcMethod, setRpcMethod] = useState<string>('tools/list');
  const [rpcParams, setRpcParams] = useState<string>('{}');
  const [runningRpc, setRunningRpc] = useState(false);
  const [rpcOutput, setRpcOutput] = useState<{
    status: number;
    durationMs: number;
    body: string;
  } | null>(null);

  const origin = useSyncExternalStore(
    () => () => {},
    () => window.location.origin || 'https://your-papihost-url.run.app',
    () => 'https://your-papihost-url.run.app'
  );

  const directPhpMcpUrl = useMemo(() => {
    const primaryHost = hosts.find((h) => h.id === effectiveScopeHostId) || hosts[0];
    if (!primaryHost?.endpointUrl) {
      return 'https://applh.com/mcp';
    }
    try {
      const parsed = new URL(primaryHost.endpointUrl);
      const cleanPath = parsed.pathname.replace(/\/api\.php$/i, '').replace(/\/+$/, '');
      return `${parsed.origin}${cleanPath}/mcp`;
    } catch {
      return 'https://applh.com/mcp';
    }
  }, [hosts, effectiveScopeHostId]);

  const controlPlaneMcpUrl = `${origin}/api/mcp`;
  const mcpUrl = endpointMode === 'direct-php' ? directPhpMcpUrl : controlPlaneMcpUrl;
  const displayToken =
    endpointMode === 'direct-php'
      ? '<YOUR_PHP_HOST_MCP_TOKEN>'
      : newlyCreatedToken || '<YOUR_MCP_BEARER_TOKEN>';

  const snippets = useMemo(() => {
    const firstHostId = hosts[0]?.id || 'host_xxxxxxxxxxxx';

    return {
      aistudio: `// Connect from Google AI Studio Build or a Gemini TypeScript agent
// Keep your MCP bearer token stored securely in your external client app secrets

const MCP_URL = "${mcpUrl}";
const MCP_TOKEN = "${displayToken}";

export async function callPapiHostTool(toolName: string, args: Record<string, unknown> = {}) {
  const res = await fetch(MCP_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": \`Bearer \${MCP_TOKEN}\`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Date.now(),
      method: "tools/call",
      params: { name: toolName, arguments: args },
    }),
  });
  return res.json();
}

// Example: write a file into a member's ZIP virtual filesystem
// await callPapiHostTool("papihost_workspace_vfs_write", {
//   host_id: "${firstHostId}",
//   member_id: "ada-dev",
//   path: "notes/hello.md",
//   content: "# Hello from MCP"
// });`,

      'mcp-json': JSON.stringify(
        {
          mcpServers: {
            papihost: {
              url: mcpUrl,
              transport: 'streamable-http',
              headers: {
                Authorization: `Bearer ${displayToken}`,
              },
            },
          },
        },
        null,
        2
      ),

      'gemini-cli': `// ~/.gemini/settings.json (Gemini CLI / Antigravity MCP config)
${JSON.stringify(
  {
    mcpServers: {
      papihost: {
        httpUrl: mcpUrl,
        headers: {
          Authorization: `Bearer ${displayToken}`,
        },
      },
    },
  },
  null,
  2
)}`,

      curl: `curl -X POST "${mcpUrl}" \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer ${displayToken}" \\
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/list",
    "params": {}
  }'`,
    };
  }, [mcpUrl, displayToken, hosts]);

  async function copyText(id: string, value: string) {
    await navigator.clipboard.writeText(value);
    setCopiedKey(id);
    setTimeout(() => setCopiedKey(null), 1800);
  }

  async function handleCreateToken(e: React.FormEvent) {
    e.preventDefault();
    setTokenError(null);
    setCreatingToken(true);
    try {
      const scope =
        tokenScopeKind === 'member'
          ? {
              kind: 'member' as const,
              hostId: effectiveScopeHostId,
              memberId: scopeMemberId.trim().toLowerCase(),
              allowEmail: scopeAllowEmail,
            }
          : { kind: 'admin' as const };

      if (scope.kind === 'member' && (!scope.hostId || !scope.memberId)) {
        setTokenError('Select a host and enter the member ID for a member-scoped token.');
        return;
      }

      const res = await fetch('/api/mcp-tokens', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ label: newTokenLabel, scope }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setTokenError(data.error || 'Could not create MCP token.');
        return;
      }
      setNewlyCreatedToken(data.token.token);
      setNewTokenLabel('');
      if (tokenScopeKind === 'member') {
        setScopeMemberId('');
      }
      onClearTokenDraft?.();
      await onRefreshTokens();
    } catch {
      setTokenError('Network error while creating token.');
    } finally {
      setCreatingToken(false);
    }
  }

  async function handleRevokeToken(id: string) {
    await fetch(`/api/mcp-tokens?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    await onRefreshTokens();
  }

  function handlePresetChange(presetId: string) {
    setSelectedPreset(presetId);
    const found = MCP_METHODS.find((m) => m.id === presetId);
    if (!found) return;
    setRpcMethod(presetId.startsWith('tools/call') ? 'tools/call' : presetId);
    setRpcParams(found.params);
  }

  async function handleExecuteRpc() {
    setRunningRpc(true);
    const started = performance.now();
    try {
      let parsedParams: Record<string, unknown> = {};
      if (rpcParams.trim()) {
        parsedParams = JSON.parse(rpcParams);
      }

      const res = await fetch('/api/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: Date.now(),
          method: rpcMethod,
          params: parsedParams,
        }),
      });
      const durationMs = Math.round(performance.now() - started);
      const text = await res.text();
      let formatted = text;
      try {
        formatted = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        // Leave raw text
      }
      setRpcOutput({ status: res.status, durationMs, body: formatted });
    } catch (err) {
      setRpcOutput({
        status: 0,
        durationMs: Math.round(performance.now() - started),
        body: err instanceof Error ? err.message : 'Failed to parse JSON or reach /api/mcp.',
      });
    } finally {
      setRunningRpc(false);
    }
  }

  function hostNameForId(hostId: string): string {
    return hosts.find((h) => h.id === hostId)?.name || hostId;
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-xl font-bold text-slate-900">
          MCP Server &amp; AI Agent Connections
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Streamable HTTP Model Context Protocol server (<span className="font-mono text-xs">2025-03-26</span>) with admin and per-member workspace token scoping.
        </p>
      </div>

      {/* Live Endpoint Bar */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col gap-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg self-start">
            <button
              type="button"
              onClick={() => setEndpointMode('direct-php')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                endpointMode === 'direct-php'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Direct PHP Host (/mcp)
            </button>
            <button
              type="button"
              onClick={() => setEndpointMode('control-plane')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                endpointMode === 'control-plane'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Control Plane Proxy (/api/mcp)
            </button>
          </div>
          <button
            type="button"
            onClick={() => void copyText('url', mcpUrl)}
            className="h-9 px-3.5 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 self-start"
          >
            {copiedKey === 'url' ? (
              <Check className="w-3.5 h-3.5 text-green-700" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            <span>{copiedKey === 'url' ? 'Copied URL' : 'Copy Endpoint URL'}</span>
          </button>
        </div>

        <div className="min-w-0">
          <div className="text-xs font-medium text-slate-500">
            {endpointMode === 'direct-php'
              ? 'Direct PHP Shared Host MCP Endpoint (Streamable HTTP · Zero Proxy)'
              : 'Control Plane Multi-Host MCP Endpoint (Streamable HTTP)'}
          </div>
          <div className="mt-1 font-mono text-sm text-slate-900 truncate">{mcpUrl}</div>
          <div className="mt-1 text-xs text-slate-500">
            {endpointMode === 'direct-php'
              ? '39 native PHP tools (files, ZIP & URL releases, DB, emails, members, SQLite & ZIP workspaces) · Auth via config/config.php mcp.token or PAPIHOST_MCP_TOKEN env var · No-rewrite fallback: /index.php?__route=mcp'
              : '36 tools across registered hosts · 6 agent prompts · Admin & member-scoped Bearer tokens'}
          </div>
        </div>
      </section>

      {/* Token Management + Agent Integration Configs */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <section className="xl:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200">
            <div className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-blue-600" />
              <h2 className="font-display text-sm font-semibold text-slate-900">MCP Bearer Tokens</h2>
            </div>
            <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-md">
              <button
                type="button"
                onClick={() => setTokenScopeKind('admin')}
                className={`px-2 py-1 text-[11px] font-medium rounded whitespace-nowrap ${
                  tokenScopeKind === 'admin' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Admin
              </button>
              <button
                type="button"
                onClick={() => setTokenScopeKind('member')}
                className={`px-2 py-1 text-[11px] font-medium rounded whitespace-nowrap ${
                  tokenScopeKind === 'member' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Member Scope
              </button>
            </div>
          </div>

          <form onSubmit={handleCreateToken} className="space-y-3">
            <div className="flex items-center gap-2">
              <input
                type="text"
                required
                value={newTokenLabel}
                onChange={(e) => setNewTokenLabel(e.target.value)}
                placeholder={
                  tokenScopeKind === 'member'
                    ? 'Token label (e.g. Ada Workspace Agent)'
                    : 'Agent label (e.g. AI Studio Build)'
                }
                className="flex-1 h-9 px-3 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
              />
              <button
                type="submit"
                disabled={creatingToken}
                className="h-9 px-3.5 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Issue Token</span>
              </button>
            </div>

            {tokenScopeKind === 'member' && (
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-2.5 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Pinned Host
                    </label>
                    <select
                      value={effectiveScopeHostId}
                      onChange={(e) => setScopeHostId(e.target.value)}
                      className="w-full h-8 px-2 text-xs bg-white border border-slate-300 rounded-md"
                    >
                      {hosts.length === 0 ? (
                        <option value="">No hosts registered</option>
                      ) : (
                        hosts.map((h) => (
                          <option key={h.id} value={h.id}>
                            {h.name}
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Pinned Member ID
                    </label>
                    <input
                      type="text"
                      required
                      value={scopeMemberId}
                      onChange={(e) => setScopeMemberId(e.target.value)}
                      placeholder="ada-dev"
                      className="w-full h-8 px-2.5 font-mono text-xs bg-white border border-slate-300 rounded-md"
                    />
                  </div>
                </div>
                <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={scopeAllowEmail}
                    onChange={(e) => setScopeAllowEmail(e.target.checked)}
                    className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600"
                  />
                  <span>Allow <span className="font-mono">papihost_send_email</span> for this member token</span>
                </label>
              </div>
            )}
          </form>

          {tokenError && (
            <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
              {tokenError}
            </div>
          )}

          {newlyCreatedToken && (
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-3.5 space-y-2">
              <div className="text-xs font-semibold text-amber-900">
                Copy this token now — it is stored as a SHA-256 hash and will not be shown again.
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 font-mono text-xs bg-white border border-amber-200 rounded px-2.5 py-1.5 text-slate-900 break-all">
                  {newlyCreatedToken}
                </code>
                <button
                  type="button"
                  onClick={() => void copyText('newtok', newlyCreatedToken)}
                  className="h-8 px-2.5 bg-white hover:bg-amber-100 border border-amber-300 text-amber-900 text-xs font-medium rounded-md whitespace-nowrap"
                >
                  {copiedKey === 'newtok' ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>
          )}

          <div className="divide-y divide-slate-100 text-xs">
            {envMcpActive && (
              <div className="py-2.5 flex items-center justify-between gap-2">
                <div>
                  <div className="font-medium text-slate-900">
                    Environment MCP Token (<span className="font-mono">PAPIHOST_CONFIG</span>)
                  </div>
                  <div className="text-slate-500">Admin scope · Configured via server secrets</div>
                </div>
                <span className="font-mono text-green-700">Active</span>
              </div>
            )}

            {mcpTokens.length === 0 && !envMcpActive ? (
              <div className="py-6 text-center text-slate-500">
                No MCP tokens issued yet. Create an Admin or Member-scoped token above.
              </div>
            ) : (
              mcpTokens.map((t) => (
                <div key={t.id} className="py-2.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-900 truncate">{t.label}</div>
                    <div className="font-mono text-slate-500 truncate">
                      {t.prefix} · Created {formatShortTime(t.createdAt)}
                    </div>
                    <div className="text-[11px] text-slate-600 mt-0.5 truncate">
                      {t.scope?.kind === 'member'
                        ? `Member scope: ${t.scope.memberId} @ ${hostNameForId(t.scope.hostId)}${t.scope.allowEmail ? ' · email enabled' : ' · workspace only'}`
                        : 'Admin scope · All hosts & tools'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRevokeToken(t.id)}
                    title="Revoke token"
                    className="p-1.5 text-slate-400 hover:text-red-700 rounded"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </section>

        <section className="xl:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg">
              {(
                [
                  ['aistudio', 'Google AI Studio'],
                  ['mcp-json', 'Cursor / Claude'],
                  ['gemini-cli', 'Gemini CLI'],
                  ['curl', 'cURL'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setClientTab(id)}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    clientTab === id
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => void copyText(`snip-${clientTab}`, snippets[clientTab])}
              className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              {copiedKey === `snip-${clientTab}` ? (
                <Check className="w-3.5 h-3.5 text-green-700" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copiedKey === `snip-${clientTab}` ? 'Copied' : 'Copy Snippet'}</span>
            </button>
          </div>

          <pre className="p-5 bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed overflow-auto max-h-[380px]">
            <code>{snippets[clientTab]}</code>
          </pre>
        </section>
      </div>

      {/* Interactive Live MCP Inspector */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Terminal className="w-4 h-4 text-blue-600" />
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Live MCP JSON-RPC Inspector
              </h2>
              <p className="text-xs text-slate-500">
                Send real authenticated JSON-RPC 2.0 requests directly to <span className="font-mono">/api/mcp</span>.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={runningRpc}
            onClick={() => void handleExecuteRpc()}
            className="h-9 px-4 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 self-start"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{runningRpc ? 'Executing...' : 'Execute JSON-RPC'}</span>
          </button>
        </div>

        <div className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-5 space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Request Preset
              </label>
              <select
                value={selectedPreset}
                onChange={(e) => handlePresetChange(e.target.value)}
                className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg"
              >
                {MCP_METHODS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                JSON-RPC Method
              </label>
              <input
                type="text"
                value={rpcMethod}
                onChange={(e) => setRpcMethod(e.target.value)}
                className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Params (JSON)
              </label>
              <textarea
                value={rpcParams}
                onChange={(e) => setRpcParams(e.target.value)}
                rows={7}
                spellCheck={false}
                className="w-full p-3 font-mono text-xs bg-slate-50/50 border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
              />
            </div>
          </div>

          <div className="lg:col-span-7 flex flex-col">
            <div className="flex items-center justify-between mb-1.5 text-xs">
              <span className="font-medium text-slate-700">Live Response</span>
              {rpcOutput && (
                <span className="font-mono tabular-nums text-slate-500">
                  HTTP {rpcOutput.status} · {rpcOutput.durationMs} ms
                </span>
              )}
            </div>
            <pre className="flex-1 min-h-[260px] max-h-[420px] p-4 bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed rounded-lg overflow-auto">
              <code>
                {rpcOutput
                  ? rpcOutput.body
                  : 'Click "Execute JSON-RPC" to invoke the live /api/mcp server.'}
              </code>
            </pre>
          </div>
        </div>
      </section>
    </div>
  );
}
