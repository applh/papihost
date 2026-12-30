'use client';

import React, { useMemo, useState, useSyncExternalStore } from 'react';
import {
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Globe,
  KeyRound,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
  Trash2,
  XCircle,
} from 'lucide-react';
import { deriveDirectMcpUrl } from '@/lib/papihostUrls';
import type { DirectMcpProbeSummary } from '@/lib/server/directMcpProbe';
import type { HostItem, McpInspectorDraft, McpTokenItem, McpTokenPolicy } from './types';
import { formatShortTime } from './types';

interface McpTokenDraft {
  hostId: string;
  memberId: string;
  label: string;
}

interface McpAgentsPanelProps {
  token: string;
  hosts: HostItem[];
  activeHost: HostItem | null;
  mcpTokens: McpTokenItem[];
  envMcpActive: boolean;
  directEnvMcpConfigured: boolean;
  directEnvMcpSource: 'PAPIHOST_MCP_TOKEN' | 'PAPIHOST_CONFIG.mcp' | null;
  initialTokenDraft?: McpTokenDraft | null;
  initialInspectorDraft?: McpInspectorDraft | null;
  onClearTokenDraft?: () => void;
  onClearInspectorDraft?: () => void;
  onOpenDocs?: () => void;
  onRefreshTokens: () => Promise<void>;
  onRefreshActivity?: () => Promise<void>;
}

interface PresetItem {
  id: string;
  label: string;
  method: string;
  params: string;
  modes: Array<'direct-php' | 'control-plane'>;
}

function buildPresets(defaultHostId: string): PresetItem[] {
  const hostArg = defaultHostId ? `"host_id":"${defaultHostId}"` : '';
  const withHost = (extra = '') =>
    extra ? `{${hostArg ? `${hostArg},` : ''}${extra}}` : `{${hostArg}}`;

  return [
    {
      id: 'initialize',
      label: 'initialize',
      method: 'initialize',
      params:
        '{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"papihost-inspector","version":"1.2.0"}}',
      modes: ['direct-php', 'control-plane'],
    },
    {
      id: 'ping',
      label: 'ping',
      method: 'ping',
      params: '{}',
      modes: ['direct-php', 'control-plane'],
    },
    {
      id: 'tools/list',
      label: 'tools/list',
      method: 'tools/list',
      params: '{}',
      modes: ['direct-php', 'control-plane'],
    },
    {
      id: 'prompts/list',
      label: 'prompts/list',
      method: 'prompts/list',
      params: '{}',
      modes: ['direct-php', 'control-plane'],
    },
    {
      id: 'resources/list',
      label: 'resources/list',
      method: 'resources/list',
      params: '{}',
      modes: ['direct-php', 'control-plane'],
    },
    {
      id: 'resources/templates/list',
      label: 'resources/templates/list',
      method: 'resources/templates/list',
      params: '{}',
      modes: ['direct-php', 'control-plane'],
    },
    {
      id: 'resources/read:health',
      label: 'resources/read (mcp://health)',
      method: 'resources/read',
      params: '{"uri":"mcp://health"}',
      modes: ['direct-php', 'control-plane'],
    },
    {
      id: 'tools/call:whoami',
      label: 'tools/call (papihost_whoami)',
      method: 'tools/call',
      params: '{"name":"papihost_whoami","arguments":{}}',
      modes: ['direct-php', 'control-plane'],
    },
    {
      id: 'tools/call:server_status',
      label: 'tools/call (papihost_server_status)',
      method: 'tools/call',
      params: '{"name":"papihost_server_status","arguments":{}}',
      modes: ['direct-php', 'control-plane'],
    },
    {
      id: 'tools/call:ws_db_info',
      label: 'tools/call (papihost_workspace_db_info)',
      method: 'tools/call',
      params: `{"name":"papihost_workspace_db_info","arguments":${withHost('"member_id":"ada-dev","db":"main"')}}`,
      modes: ['direct-php', 'control-plane'],
    },
    {
      id: 'tools/call:ws_kv_list',
      label: 'tools/call (papihost_workspace_kv_list)',
      method: 'tools/call',
      params: `{"name":"papihost_workspace_kv_list","arguments":${withHost('"member_id":"ada-dev"')}}`,
      modes: ['direct-php', 'control-plane'],
    },
    {
      id: 'tools/call:ws_schedule_list',
      label: 'tools/call (papihost_workspace_schedule_list)',
      method: 'tools/call',
      params: `{"name":"papihost_workspace_schedule_list","arguments":${withHost('"member_id":"ada-dev"')}}`,
      modes: ['direct-php', 'control-plane'],
    },
    {
      id: 'tools/call:health_direct',
      label: 'tools/call (papihost_host_health)',
      method: 'tools/call',
      params: '{"name":"papihost_host_health","arguments":{}}',
      modes: ['direct-php'],
    },
    {
      id: 'tools/call:files_direct',
      label: 'tools/call (papihost_list_files)',
      method: 'tools/call',
      params: '{"name":"papihost_list_files","arguments":{"path":""}}',
      modes: ['direct-php'],
    },
    {
      id: 'tools/call:db_tables_direct',
      label: 'tools/call (papihost_db_tables)',
      method: 'tools/call',
      params: '{"name":"papihost_db_tables","arguments":{}}',
      modes: ['direct-php'],
    },
    {
      id: 'tools/call:email_policy_direct',
      label: 'tools/call (papihost_email_policy)',
      method: 'tools/call',
      params: '{"name":"papihost_email_policy","arguments":{}}',
      modes: ['direct-php'],
    },
    {
      id: 'tools/call:php_tokens_direct',
      label: 'tools/call (papihost_list_php_tokens)',
      method: 'tools/call',
      params: '{"name":"papihost_list_php_tokens","arguments":{}}',
      modes: ['direct-php'],
    },
    {
      id: 'tools/call:members_direct',
      label: 'tools/call (papihost_list_members)',
      method: 'tools/call',
      params: '{"name":"papihost_list_members","arguments":{}}',
      modes: ['direct-php'],
    },
    {
      id: 'tools/call:mariadb_list_direct',
      label: 'tools/call (papihost_mariadb_list)',
      method: 'tools/call',
      params: '{"name":"papihost_mariadb_list","arguments":{}}',
      modes: ['direct-php'],
    },
    {
      id: 'tools/call:mariadb_grants_direct',
      label: 'tools/call (papihost_mariadb_grants_list)',
      method: 'tools/call',
      params: '{"name":"papihost_mariadb_grants_list","arguments":{}}',
      modes: ['direct-php'],
    },
    {
      id: 'tools/call:ws_mariadb_direct',
      label: 'tools/call (papihost_workspace_mariadb_list)',
      method: 'tools/call',
      params: '{"name":"papihost_workspace_mariadb_list","arguments":{"member_id":"ada-dev"}}',
      modes: ['direct-php'],
    },
    {
      id: 'tools/call:releases_direct',
      label: 'tools/call (papihost_list_releases)',
      method: 'tools/call',
      params: '{"name":"papihost_list_releases","arguments":{"limit":20}}',
      modes: ['direct-php'],
    },
    {
      id: 'tools/call:list_hosts',
      label: 'tools/call (papihost_list_hosts)',
      method: 'tools/call',
      params: '{"name":"papihost_list_hosts","arguments":{}}',
      modes: ['control-plane'],
    },
    {
      id: 'tools/call:php_src',
      label: 'tools/call (papihost_get_php_src)',
      method: 'tools/call',
      params: '{"name":"papihost_get_php_src","arguments":{}}',
      modes: ['control-plane'],
    },
    {
      id: 'tools/call:health_proxy',
      label: 'tools/call (papihost_host_health)',
      method: 'tools/call',
      params: `{"name":"papihost_host_health","arguments":${withHost()}}`,
      modes: ['control-plane'],
    },
    {
      id: 'tools/call:agent_upgrade',
      label: 'tools/call (papihost_upgrade_agent · dry_run)',
      method: 'tools/call',
      params: `{"name":"papihost_upgrade_agent","arguments":${withHost('"dry_run":true')}}`,
      modes: ['control-plane'],
    },
    {
      id: 'tools/call:members_proxy',
      label: 'tools/call (papihost_list_members)',
      method: 'tools/call',
      params: `{"name":"papihost_list_members","arguments":${withHost()}}`,
      modes: ['control-plane'],
    },
    {
      id: 'tools/call:ws_status',
      label: 'tools/call (papihost_workspace_status)',
      method: 'tools/call',
      params: `{"name":"papihost_workspace_status","arguments":${withHost('"member_id":"ada-dev"')}}`,
      modes: ['control-plane'],
    },
    {
      id: 'tools/call:mariadb_list_proxy',
      label: 'tools/call (papihost_mariadb_list)',
      method: 'tools/call',
      params: `{"name":"papihost_mariadb_list","arguments":${withHost()}}`,
      modes: ['control-plane'],
    },
    {
      id: 'tools/call:ws_mariadb_proxy',
      label: 'tools/call (papihost_workspace_mariadb_list)',
      method: 'tools/call',
      params: `{"name":"papihost_workspace_mariadb_list","arguments":${withHost('"member_id":"ada-dev"')}}`,
      modes: ['control-plane'],
    },
  ];
}

export default function McpAgentsPanel({
  token,
  hosts,
  activeHost,
  mcpTokens,
  envMcpActive,
  directEnvMcpConfigured,
  directEnvMcpSource,
  initialTokenDraft,
  initialInspectorDraft,
  onClearTokenDraft,
  onClearInspectorDraft,
  onOpenDocs,
  onRefreshTokens,
  onRefreshActivity,
}: McpAgentsPanelProps) {
  const [endpointMode, setEndpointMode] = useState<'direct-php' | 'control-plane'>(
    initialInspectorDraft?.mode ?? (hosts.length > 0 ? 'direct-php' : 'control-plane')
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
    initialTokenDraft?.hostId || activeHost?.id || hosts[0]?.id || ''
  );
  const [scopeMemberId, setScopeMemberId] = useState<string>(initialTokenDraft?.memberId || '');
  const [scopeAllowEmail, setScopeAllowEmail] = useState<boolean>(false);

  // Scoped Token Policy (v1.4) builder state
  const [showPolicyBuilder, setShowPolicyBuilder] = useState(false);
  const [policyReadOnly, setPolicyReadOnly] = useState(false);
  const [policyAllowAgentUpgrade, setPolicyAllowAgentUpgrade] = useState(false);
  const [policyCapabilities, setPolicyCapabilities] = useState<string[]>([]);
  const [policyAllowedDbs, setPolicyAllowedDbs] = useState('');
  const [policyAllowedVfsPrefixes, setPolicyAllowedVfsPrefixes] = useState('');
  const [policyAllowedKvPrefixes, setPolicyAllowedKvPrefixes] = useState('');
  const [policyEmailDailyCap, setPolicyEmailDailyCap] = useState('');
  const [policyExpiresAt, setPolicyExpiresAt] = useState('');

  // Live /.well-known/mcp.json discovery viewer state
  const [showDiscovery, setShowDiscovery] = useState(false);
  const [loadingDiscovery, setLoadingDiscovery] = useState(false);
  const [discoveryJson, setDiscoveryJson] = useState<string | null>(null);
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);

  const [creatingToken, setCreatingToken] = useState(false);
  const [newlyCreatedToken, setNewlyCreatedToken] = useState<string | null>(null);
  const [newlyCreatedTarget, setNewlyCreatedTarget] = useState<'control-plane' | 'direct-php'>(
    'control-plane'
  );
  const [testingNewToken, setTestingNewToken] = useState(false);
  const [newTokenTestResult, setNewTokenTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [controlPlaneCustomToken, setControlPlaneCustomToken] = useState('');
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const effectiveScopeHostId = scopeHostId || activeHost?.id || hosts[0]?.id || '';
  const targetHost = activeHost || hosts.find((h) => h.id === effectiveScopeHostId) || hosts[0] || null;

  // Direct PHP /mcp Live Conformance Probe state
  const [probeUrlOverride, setProbeUrlOverride] = useState<string>('');
  const [directTokenSource, setDirectTokenSource] = useState<'env' | 'custom'>(
    directEnvMcpConfigured || envMcpActive ? 'env' : 'custom'
  );
  const [customDirectToken, setCustomDirectToken] = useState<string>('');
  const [includeHealthCheck, setIncludeHealthCheck] = useState<boolean>(true);
  const [runningProbe, setRunningProbe] = useState<boolean>(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [probeTokenOrigin, setProbeTokenOrigin] = useState<string | null>(null);
  const [probeSummary, setProbeSummary] = useState<DirectMcpProbeSummary | null>(null);

  // Live MCP Inspector state
  const [selectedPreset, setSelectedPreset] = useState<string>('tools/list');
  const [rpcMethod, setRpcMethod] = useState<string>(initialInspectorDraft?.method || 'tools/list');
  const [rpcParams, setRpcParams] = useState<string>(initialInspectorDraft?.params || '{}');
  const [runningRpc, setRunningRpc] = useState(false);
  const [rpcOutput, setRpcOutput] = useState<{
    status: number;
    durationMs: number;
    targetLabel: string;
    body: string;
    hasStructuredContent?: boolean;
  } | null>(null);

  const origin = useSyncExternalStore(
    () => () => {},
    () => window.location.origin || 'https://your-papihost-url.run.app',
    () => 'https://your-papihost-url.run.app'
  );

  const directPhpMcpUrl = useMemo(() => {
    if (probeUrlOverride.trim()) {
      return deriveDirectMcpUrl(probeUrlOverride.trim());
    }
    if (!targetHost?.endpointUrl) {
      return 'https://applh.com/mcp';
    }
    return deriveDirectMcpUrl(targetHost.endpointUrl);
  }, [targetHost, probeUrlOverride]);

  const controlPlaneMcpUrl = `${origin}/api/mcp`;
  const mcpUrl = endpointMode === 'direct-php' ? directPhpMcpUrl : controlPlaneMcpUrl;
  const displayToken =
    endpointMode === 'direct-php'
      ? (newlyCreatedTarget === 'direct-php' && newlyCreatedToken) ||
        customDirectToken.trim() ||
        '<YOUR_PHP_HOST_MCP_TOKEN>'
      : (newlyCreatedTarget === 'control-plane' && newlyCreatedToken) ||
        '<YOUR_CONTROL_PLANE_MCP_TOKEN>';

  const presets = useMemo(() => {
    const all = buildPresets(targetHost?.id || '');
    return all.filter((p) => p.modes.includes(endpointMode));
  }, [endpointMode, targetHost]);

  const snippets = useMemo(() => {
    const firstHostId = targetHost?.id || 'host_xxxxxxxxxxxx';
    const exampleArgs =
      endpointMode === 'direct-php'
        ? `// Example: check live PHP host health on ${mcpUrl}\n// await callPapiHostTool("papihost_host_health", {});\n// Example: write a file into a member's ZIP virtual filesystem\n// await callPapiHostTool("papihost_workspace_vfs_write", {\n//   member_id: "ada-dev",\n//   path: "notes/hello.md",\n//   content: "# Hello from Direct PHP MCP"\n// });`
        : `// Example: write a file into a member's ZIP virtual filesystem via /api/mcp\n// await callPapiHostTool("papihost_workspace_vfs_write", {\n//   host_id: "${firstHostId}",\n//   member_id: "ada-dev",\n//   path: "notes/hello.md",\n//   content: "# Hello from MCP"\n// });`;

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
      "Accept": "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-03-26",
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

${exampleArgs}`,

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
  -H "Accept: application/json, text/event-stream" \\
  -H "MCP-Protocol-Version: 2025-03-26" \\
  -H "Authorization: Bearer ${displayToken}" \\
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/list",
    "params": {}
  }'`,
    };
  }, [mcpUrl, displayToken, targetHost, endpointMode]);

  async function copyText(id: string, value: string) {
    await navigator.clipboard.writeText(value);
    setCopiedKey(id);
    setTimeout(() => setCopiedKey(null), 1800);
  }

  function handleModeSwitch(mode: 'direct-php' | 'control-plane') {
    setEndpointMode(mode);
    setSelectedPreset('tools/list');
    setRpcMethod('tools/list');
    setRpcParams('{}');
    setRpcOutput(null);
  }

  async function loadWellKnownDiscovery() {
    setLoadingDiscovery(true);
    setDiscoveryError(null);
    try {
      const res = await fetch('/.well-known/mcp.json', {
        headers: { Accept: 'application/json' },
      });
      const text = await res.text();
      if (!res.ok) {
        setDiscoveryError(`HTTP ${res.status}: could not load /.well-known/mcp.json`);
        return;
      }
      try {
        setDiscoveryJson(JSON.stringify(JSON.parse(text), null, 2));
      } catch {
        setDiscoveryJson(text);
      }
    } catch {
      setDiscoveryError('Network error while fetching /.well-known/mcp.json.');
    } finally {
      setLoadingDiscovery(false);
    }
  }

  function handleToggleDiscovery() {
    const next = !showDiscovery;
    setShowDiscovery(next);
    if (next && !discoveryJson && !loadingDiscovery) {
      void loadWellKnownDiscovery();
    }
  }

  function togglePolicyCapability(cap: string) {
    setPolicyCapabilities((prev) =>
      prev.includes(cap) ? prev.filter((c) => c !== cap) : [...prev, cap]
    );
  }

  function buildDraftPolicy(): McpTokenPolicy | undefined {
    const splitCsv = (raw: string) =>
      raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

    const policy: McpTokenPolicy = {};
    if (policyReadOnly) policy.read_only = true;
    if (policyAllowAgentUpgrade && tokenScopeKind === 'admin') policy.allow_agent_upgrade = true;
    if (policyCapabilities.length > 0) policy.capabilities = policyCapabilities;
    const dbs = splitCsv(policyAllowedDbs);
    if (dbs.length > 0) policy.allowed_dbs = dbs;
    const vfs = splitCsv(policyAllowedVfsPrefixes);
    if (vfs.length > 0) policy.allowed_vfs_prefixes = vfs;
    const kv = splitCsv(policyAllowedKvPrefixes);
    if (kv.length > 0) policy.allowed_kv_prefixes = kv;
    if (policyEmailDailyCap.trim()) {
      const cap = Number(policyEmailDailyCap.trim());
      if (Number.isFinite(cap) && cap >= 0) policy.email_daily_cap = Math.round(cap);
    }
    if (policyExpiresAt.trim()) {
      const d = new Date(policyExpiresAt.trim());
      if (!Number.isNaN(d.getTime())) policy.expires_at = d.toISOString();
    }

    return Object.keys(policy).length > 0 ? policy : undefined;
  }

  async function handleRunDirectProbe() {
    setRunningProbe(true);
    setProbeError(null);
    setProbeSummary(null);
    setProbeTokenOrigin(null);
    try {
      const payload: Record<string, unknown> = {
        mode: 'probe',
        tokenSource: directTokenSource,
        includeHealthCall: includeHealthCheck,
      };
      if (probeUrlOverride.trim()) {
        payload.mcpUrl = probeUrlOverride.trim();
      } else if (targetHost?.id) {
        payload.hostId = targetHost.id;
      } else {
        payload.mcpUrl = directPhpMcpUrl;
      }
      if (directTokenSource === 'custom') {
        payload.customToken = customDirectToken.trim();
      }

      const res = await fetch('/api/mcp/direct', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setProbeError(data.error || `Probe failed (HTTP ${res.status}).`);
        return;
      }
      setProbeSummary(data.summary as DirectMcpProbeSummary);
      setProbeTokenOrigin(data.tokenOrigin || null);
      void onRefreshActivity?.();
    } catch {
      setProbeError('Network error while running direct PHP /mcp conformance test.');
    } finally {
      setRunningProbe(false);
    }
  }

  async function handleTestControlPlaneToken(rawToken: string) {
    setTestingNewToken(true);
    setNewTokenTestResult(null);
    const started = performance.now();
    try {
      const res = await fetch('/api/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'MCP-Protocol-Version': '2025-03-26',
          Authorization: `Bearer ${rawToken}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: Date.now(),
          method: 'tools/call',
          params: { name: 'papihost_whoami', arguments: {} },
        }),
      });
      const durationMs = Math.round(performance.now() - started);
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || data.error) {
        const errMsg =
          data?.error?.message || data?.error || `Token rejected (HTTP ${res.status}).`;
        setNewTokenTestResult({ ok: false, message: errMsg });
      } else {
        const sc = data?.result?.structuredContent;
        const actor = typeof sc?.actor === 'string' ? sc.actor : 'verified';
        const tier = typeof sc?.tier === 'string' ? sc.tier : 'admin';
        const toolsCount = typeof sc?.toolsCount === 'number' ? sc.toolsCount : null;
        setNewTokenTestResult({
          ok: true,
          message: `Verified on /api/mcp (HTTP ${res.status} · ${actor} · ${tier}${toolsCount !== null ? ` · ${toolsCount} tools` : ''})`,
        });
      }
      setRpcOutput({
        status: res.status,
        durationMs,
        targetLabel: '/api/mcp (issued bearer token)',
        body: data ? JSON.stringify(data, null, 2) : `HTTP ${res.status}`,
        hasStructuredContent: Boolean(data?.result?.structuredContent),
      });
    } catch {
      setNewTokenTestResult({
        ok: false,
        message: 'Network error while verifying token against /api/mcp.',
      });
    } finally {
      setTestingNewToken(false);
    }
  }

  async function handleCreateToken(e: React.FormEvent) {
    e.preventDefault();
    setTokenError(null);
    setNewTokenTestResult(null);

    const trimmedLabel = newTokenLabel.trim();
    if (trimmedLabel.length < 2) {
      setTokenError('Token label must be at least 2 characters.');
      return;
    }

    if (policyExpiresAt.trim()) {
      const expMs = Date.parse(policyExpiresAt.trim());
      if (!Number.isFinite(expMs)) {
        setTokenError('Invalid expiration date/time.');
        return;
      }
      if (expMs <= Date.now()) {
        setTokenError('Token expiration date must be in the future.');
        return;
      }
    }

    setCreatingToken(true);
    try {
      const draftPolicy = buildDraftPolicy();

      // Mint directly on the active PHP host when in Direct PHP (/mcp) mode
      if (endpointMode === 'direct-php') {
        if (!targetHost?.id) {
          setTokenError(
            'No PHP host is registered yet. Register a host first or switch to Control Plane (/api/mcp) mode.'
          );
          return;
        }
        const memberIdClean = scopeMemberId.trim().toLowerCase();
        if (tokenScopeKind === 'member' && !memberIdClean) {
          setTokenError('Enter the member ID for a member-scoped Direct PHP token.');
          return;
        }

        const proxyPayload: Record<string, unknown> = {
          scope: tokenScopeKind,
          label: trimmedLabel,
          allow_email: tokenScopeKind === 'admin' ? true : scopeAllowEmail,
        };
        if (memberIdClean) {
          proxyPayload.member_id = memberIdClean;
        }
        if (draftPolicy?.expires_at) {
          proxyPayload.expires_at = draftPolicy.expires_at;
        }
        if (draftPolicy) {
          proxyPayload.policy = draftPolicy;
        }

        const res = await fetch(`/api/hosts/${encodeURIComponent(targetHost.id)}/proxy`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            action: 'tokens.create',
            payload: proxyPayload,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 401) {
          setTokenError(
            'Your console admin session expired. Sign out and sign in again to issue tokens.'
          );
          return;
        }
        const mintedRaw = data?.data?.token;
        if (!res.ok || !data.ok || typeof mintedRaw !== 'string') {
          setTokenError(
            data.error ||
              data?.data?.error ||
              `Could not mint Direct PHP /mcp token on ${targetHost.name}.`
          );
          return;
        }

        setNewlyCreatedToken(mintedRaw);
        setNewlyCreatedTarget('direct-php');
        setDirectTokenSource('custom');
        setCustomDirectToken(mintedRaw);
        setNewTokenLabel('');
        if (tokenScopeKind === 'member') {
          setScopeMemberId('');
        }
        setPolicyReadOnly(false);
        setPolicyCapabilities([]);
        setPolicyAllowedDbs('');
        setPolicyAllowedVfsPrefixes('');
        setPolicyAllowedKvPrefixes('');
        setPolicyEmailDailyCap('');
        setPolicyExpiresAt('');
        onClearTokenDraft?.();
        void onRefreshActivity?.();
        return;
      }

      // Control Plane (/api/mcp) token issuance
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
        body: JSON.stringify({
          label: trimmedLabel,
          scope,
          ...(draftPolicy ? { policy: draftPolicy } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        setTokenError(
          'Your console admin session expired. Sign out and sign in again to issue tokens.'
        );
        return;
      }
      if (!res.ok || !data.ok) {
        setTokenError(data.error || 'Could not create MCP token.');
        return;
      }
      setNewlyCreatedToken(data.token.token);
      setNewlyCreatedTarget('control-plane');
      setControlPlaneCustomToken(data.token.token);
      setNewTokenLabel('');
      if (tokenScopeKind === 'member') {
        setScopeMemberId('');
      }
      setPolicyReadOnly(false);
      setPolicyCapabilities([]);
      setPolicyAllowedDbs('');
      setPolicyAllowedVfsPrefixes('');
      setPolicyAllowedKvPrefixes('');
      setPolicyEmailDailyCap('');
      setPolicyExpiresAt('');
      onClearTokenDraft?.();
      await onRefreshTokens();
    } catch {
      setTokenError('Network error while creating token.');
    } finally {
      setCreatingToken(false);
    }
  }

  async function handleRevokeToken(id: string) {
    setTokenError(null);
    try {
      const res = await fetch(`/api/mcp-tokens?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) {
        setTokenError(data.error || `Failed to revoke token (${res.status}).`);
        return;
      }
      setConfirmRevokeId(null);
      await onRefreshTokens();
    } catch {
      setTokenError('Network error while revoking token.');
    }
  }

  function handlePresetChange(presetId: string) {
    setSelectedPreset(presetId);
    const found = presets.find((m) => m.id === presetId);
    if (!found) return;
    setRpcMethod(found.method);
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

      const rpcBody = {
        jsonrpc: '2.0',
        id: Date.now(),
        method: rpcMethod.trim(),
        params: parsedParams,
      };

      if (endpointMode === 'direct-php') {
        const directPayload: Record<string, unknown> = {
          mode: 'rpc',
          tokenSource: directTokenSource,
          rpcBody,
        };
        if (probeUrlOverride.trim()) {
          directPayload.mcpUrl = probeUrlOverride.trim();
        } else if (targetHost?.id) {
          directPayload.hostId = targetHost.id;
        } else {
          directPayload.mcpUrl = directPhpMcpUrl;
        }
        if (directTokenSource === 'custom') {
          directPayload.customToken = customDirectToken.trim();
        }

        const res = await fetch('/api/mcp/direct', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(directPayload),
        });
        const data = await res.json();
        const durationMs = Math.round(performance.now() - started);

        if (!res.ok || !data.ok) {
          setRpcOutput({
            status: res.status,
            durationMs,
            targetLabel: directPhpMcpUrl,
            body: JSON.stringify({ error: data.error || 'Direct PHP /mcp call failed.' }, null, 2),
          });
          return;
        }

        const result = data.result;
        const hasStructuredContent = Boolean(
          result.response &&
            typeof result.response === 'object' &&
            'result' in result.response &&
            result.response.result &&
            typeof result.response.result === 'object' &&
            'structuredContent' in result.response.result
        );
        setRpcOutput({
          status: result.httpStatus,
          durationMs: result.latencyMs ?? durationMs,
          targetLabel: `${result.mcpUrl} (${data.tokenOrigin || directTokenSource})`,
          body:
            result.response !== null && result.response !== undefined
              ? JSON.stringify(result.response, null, 2)
              : result.rawPreview || result.error || 'Empty response',
          hasStructuredContent,
        });
        void onRefreshActivity?.();
        return;
      }

      // Control Plane Proxy (/api/mcp)
      const bearerForControlPlane = controlPlaneCustomToken.trim() || token;
      const res = await fetch('/api/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'MCP-Protocol-Version': '2025-03-26',
          Authorization: `Bearer ${bearerForControlPlane}`,
        },
        body: JSON.stringify(rpcBody),
      });
      const durationMs = Math.round(performance.now() - started);
      const text = await res.text();
      let formatted = text;
      let hasStructuredContent = false;
      try {
        const parsed = JSON.parse(text);
        formatted = JSON.stringify(parsed, null, 2);
        hasStructuredContent = Boolean(
          parsed &&
            typeof parsed === 'object' &&
            parsed.result &&
            typeof parsed.result === 'object' &&
            'structuredContent' in parsed.result
        );
      } catch {
        // Leave raw text
      }
      setRpcOutput({
        status: res.status,
        durationMs,
        targetLabel: controlPlaneCustomToken.trim()
          ? '/api/mcp (custom MCP token)'
          : '/api/mcp (console session)',
        body: formatted,
        hasStructuredContent,
      });
    } catch (err) {
      setRpcOutput({
        status: 0,
        durationMs: Math.round(performance.now() - started),
        targetLabel: endpointMode === 'direct-php' ? directPhpMcpUrl : '/api/mcp',
        body: err instanceof Error ? err.message : 'Failed to parse JSON or execute MCP request.',
      });
    } finally {
      setRunningRpc(false);
    }
  }

  function hostNameForId(hostId: string): string {
    return hosts.find((h) => h.id === hostId)?.name || hostId;
  }

  const hasAnyEnvDirectToken = directEnvMcpConfigured || envMcpActive;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-bold text-slate-900">
            MCP Server &amp; AI Agent Connections
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Streamable HTTP Model Context Protocol server (<span className="font-mono text-xs">2025-03-26</span>) with live direct PHP <span className="font-mono text-xs">/mcp</span> verification and per-member workspace token scoping.
          </p>
        </div>
        {onOpenDocs && (
          <button
            type="button"
            onClick={onOpenDocs}
            className="h-9 px-3.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 self-start"
          >
            <BookOpen className="w-3.5 h-3.5 text-blue-600" />
            <span>Full Integration Docs</span>
          </button>
        )}
      </div>

      {initialInspectorDraft && (
        <div className="bg-blue-50/70 border border-blue-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-blue-900">
          <span>
            Loaded{' '}
            <span className="font-mono font-medium">
              {initialInspectorDraft.label || initialInspectorDraft.method}
            </span>{' '}
            from MCP Docs into the Live JSON-RPC Inspector below.
          </span>
          {onClearInspectorDraft && (
            <button
              type="button"
              onClick={onClearInspectorDraft}
              className="text-blue-700 hover:text-blue-900 font-medium whitespace-nowrap"
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      {/* Live Endpoint Bar */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col gap-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="w-full sm:w-auto inline-flex flex-wrap sm:flex-nowrap items-center p-0.5 bg-slate-100 rounded-lg max-w-full">
            <button
              type="button"
              onClick={() => handleModeSwitch('direct-php')}
              className={`flex-1 sm:flex-initial px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap text-center ${
                endpointMode === 'direct-php'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Direct PHP (/mcp)
            </button>
            <button
              type="button"
              onClick={() => handleModeSwitch('control-plane')}
              className={`flex-1 sm:flex-initial px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap text-center ${
                endpointMode === 'control-plane'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Control Plane (/api/mcp)
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-expanded={showDiscovery}
              onClick={handleToggleDiscovery}
              className="h-9 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Globe className="w-3.5 h-3.5 text-blue-600" />
              <span>/.well-known/mcp.json</span>
              {showDiscovery ? (
                <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
              )}
            </button>
            <button
              type="button"
              onClick={() => void copyText('url', mcpUrl)}
              className="h-9 px-3.5 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              {copiedKey === 'url' ? (
                <Check className="w-3.5 h-3.5 text-green-700" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copiedKey === 'url' ? 'Copied URL' : 'Copy Endpoint URL'}</span>
            </button>
          </div>
        </div>

        <div className="min-w-0">
          <div className="text-xs font-medium text-slate-500">
            {endpointMode === 'direct-php'
              ? `Direct PHP Shared Host MCP v1.5.0 Endpoint${targetHost ? ` · Active Host: ${targetHost.name}` : ''}`
              : 'Control Plane Multi-Host MCP v1.5.0 Endpoint (Streamable HTTP)'}
          </div>
          <div className="mt-1 font-mono text-sm text-slate-900 truncate">{mcpUrl}</div>
          <div className="mt-1 text-xs text-slate-500">
            {endpointMode === 'direct-php'
              ? '125 native PHP tools (SQLite/MariaDB batch, VFS ETag/TTL/presign, KV store, scheduled webhooks, scoped token policies) · /.well-known/mcp.json discovery · Fallback: /index.php?__route=mcp'
              : '119 proxy tools across registered hosts · 7 agent prompts · /.well-known/mcp.json discovery · Scoped token policies'}
          </div>
        </div>

        {showDiscovery && (
          <div className="border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2 text-xs">
              <span className="font-mono text-slate-700">GET /.well-known/mcp.json</span>
              <button
                type="button"
                disabled={loadingDiscovery}
                onClick={() => void loadWellKnownDiscovery()}
                className="text-slate-600 hover:text-slate-900 inline-flex items-center gap-1 whitespace-nowrap"
              >
                <RefreshCw className={`w-3 h-3 ${loadingDiscovery ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>
            {discoveryError ? (
              <div className="p-3 text-xs text-red-700 bg-red-50">{discoveryError}</div>
            ) : (
              <pre className="p-3.5 bg-slate-950 text-slate-100 font-mono text-[11px] leading-relaxed overflow-auto max-h-[240px]">
                <code>{loadingDiscovery ? 'Fetching /.well-known/mcp.json...' : discoveryJson || '{}'}</code>
              </pre>
            )}
          </div>
        )}
      </section>

      {/* Direct PHP /mcp Live Conformance Tester */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 text-blue-600 mt-0.5 shrink-0" />
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Direct PHP /mcp Live Conformance Test
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Runs the full MCP Streamable HTTP <span className="font-mono">2025-03-26</span> handshake, SSE 405 negotiation, tools/prompts discovery, identity check, and session cleanup server-side.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={runningProbe}
            onClick={() => void handleRunDirectProbe()}
            className="h-9 px-4 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 self-start"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{runningProbe ? 'Testing /mcp...' : 'Run Conformance Test'}</span>
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
            <div className="md:col-span-5">
              <label
                htmlFor="direct-mcp-url-override"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Target /mcp URL (optional override)
              </label>
              <input
                id="direct-mcp-url-override"
                type="url"
                value={probeUrlOverride}
                onChange={(e) => setProbeUrlOverride(e.target.value)}
                placeholder={targetHost ? deriveDirectMcpUrl(targetHost.endpointUrl) : 'https://applh.com/mcp'}
                className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
              />
            </div>

            <div className="md:col-span-4">
              <label
                htmlFor="direct-mcp-token-source"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Authentication Source
              </label>
              <select
                id="direct-mcp-token-source"
                value={directTokenSource}
                onChange={(e) => setDirectTokenSource(e.target.value as 'env' | 'custom')}
                className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
              >
                <option value="env" disabled={!hasAnyEnvDirectToken}>
                  {directEnvMcpConfigured
                    ? 'Server Secret (PAPIHOST_MCP_TOKEN)'
                    : envMcpActive
                      ? 'Server Secret (PAPIHOST_CONFIG.mcp)'
                      : 'Server Secret (not configured)'}
                </option>
                <option value="custom">Custom Bearer Token</option>
              </select>
            </div>

            <div className="md:col-span-3 flex flex-col justify-end">
              <label className="inline-flex items-center gap-2 h-9 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeHealthCheck}
                  onChange={(e) => setIncludeHealthCheck(e.target.checked)}
                  className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600"
                />
                <span>Include host health call</span>
              </label>
            </div>
          </div>

          {directTokenSource === 'custom' ? (
            <div>
              <label
                htmlFor="direct-mcp-custom-token"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Custom PHP Host Bearer Token (sent server-side only, never stored)
              </label>
              <input
                id="direct-mcp-custom-token"
                type="password"
                value={customDirectToken}
                onChange={(e) => setCustomDirectToken(e.target.value)}
                placeholder="ph_mcp_... or ph_pmcp_..."
                className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
              />
            </div>
          ) : (
            <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
              <span>
                Using server-side secret{' '}
                <span className="font-mono font-medium text-slate-900">
                  {directEnvMcpSource || (directEnvMcpConfigured ? 'PAPIHOST_MCP_TOKEN' : 'PAPIHOST_CONFIG.mcp')}
                </span>{' '}
                for both the conformance suite and Direct PHP JSON-RPC Inspector calls.
              </span>
              <span className="font-mono text-green-700 font-medium">Loaded on server</span>
            </div>
          )}

          {probeError && (
            <div
              role="alert"
              className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3.5 py-2.5"
            >
              {probeError}
            </div>
          )}

          {probeSummary && (
            <div className="space-y-4 pt-1">
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <div className="text-slate-500">Checks Passed</div>
                  <div
                    className={`mt-1 font-mono tabular-nums text-base font-semibold ${
                      probeSummary.allPassed ? 'text-green-700' : 'text-red-700'
                    }`}
                  >
                    {probeSummary.passedCount} / {probeSummary.totalCount}
                  </div>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <div className="text-slate-500">Protocol</div>
                  <div className="mt-1 font-mono text-sm font-medium text-slate-900">
                    {probeSummary.protocolVersion}
                  </div>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <div className="text-slate-500">Detected Tier</div>
                  <div className="mt-1 font-mono text-sm font-medium text-slate-900 truncate">
                    {probeSummary.tier || '—'}
                  </div>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <div className="text-slate-500">Tools / Prompts</div>
                  <div className="mt-1 font-mono tabular-nums text-sm font-medium text-slate-900">
                    {probeSummary.toolsCount ?? '—'} / {probeSummary.promptsCount ?? '—'}
                  </div>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <div className="text-slate-500">PHP / Total Time</div>
                  <div className="mt-1 font-mono tabular-nums text-sm font-medium text-slate-900 truncate">
                    {probeSummary.phpVersion ? `${probeSummary.phpVersion} · ` : ''}
                    {probeSummary.totalLatencyMs} ms
                  </div>
                </div>
              </div>

              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-4 py-2 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                  <span className="font-mono truncate">{probeSummary.mcpUrl}</span>
                  {probeTokenOrigin && (
                    <span className="font-mono text-slate-500">Auth: {probeTokenOrigin}</span>
                  )}
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500 bg-slate-50/50">
                        <th className="py-2 px-4 font-medium">Check</th>
                        <th className="py-2 px-3 font-medium">Method</th>
                        <th className="py-2 px-3 font-medium">HTTP</th>
                        <th className="py-2 px-3 font-medium">Latency</th>
                        <th className="py-2 px-4 font-medium">Result</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {probeSummary.checks.map((c) => (
                        <tr key={c.id} className="hover:bg-slate-50/60">
                          <td className="py-2 px-4 font-medium text-slate-900 whitespace-nowrap">
                            <span className="inline-flex items-center gap-1.5">
                              {c.ok ? (
                                <CheckCircle2 className="w-3.5 h-3.5 text-green-600 shrink-0" />
                              ) : (
                                <XCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                              )}
                              <span>{c.label}</span>
                            </span>
                          </td>
                          <td className="py-2 px-3 font-mono text-slate-600 whitespace-nowrap">
                            {c.method}
                          </td>
                          <td className="py-2 px-3 font-mono tabular-nums whitespace-nowrap">
                            <span className={c.ok ? 'text-slate-700' : 'text-red-700 font-medium'}>
                              {c.httpStatus || 'ERR'}
                            </span>
                          </td>
                          <td className="py-2 px-3 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                            {c.latencyMs} ms
                          </td>
                          <td className="py-2 px-4 text-slate-600">{c.detail}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Token Management + Agent Integration Configs */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <section className="xl:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200">
            <div className="flex items-center gap-2 min-w-0">
              <KeyRound className="w-4 h-4 text-blue-600 shrink-0" />
              <h2 className="font-display text-sm font-semibold text-slate-900 truncate">
                {endpointMode === 'direct-php'
                  ? 'Direct PHP /mcp Tokens'
                  : 'Control Plane MCP Tokens'}
              </h2>
            </div>
            <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-md shrink-0">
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

          <div className="text-[11px] text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 leading-relaxed">
            {endpointMode === 'direct-php' ? (
              <>
                Mints a token stored in <span className="font-mono text-slate-900">members.sqlite</span> on{' '}
                <span className="font-medium text-slate-900">{targetHost?.name || 'your PHP host'}</span>.
                Valid only for Direct PHP <span className="font-mono text-slate-900">{directPhpMcpUrl}</span>.
              </>
            ) : (
              <>
                Issues a token stored in Control Plane <span className="font-mono text-slate-900">auth.json</span>.
                Valid only for <span className="font-mono text-slate-900">/api/mcp</span> (do not send to Direct PHP <span className="font-mono">/mcp</span>).
              </>
            )}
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
                    : endpointMode === 'direct-php'
                      ? 'Direct PHP label (e.g. Cursor Direct Agent)'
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
                <span>
                  {creatingToken
                    ? 'Issuing...'
                    : endpointMode === 'direct-php'
                      ? 'Mint PHP Token'
                      : 'Issue Token'}
                </span>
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
                  <span>
                    Allow <span className="font-mono">papihost_send_email</span> for this member token
                  </span>
                </label>
              </div>
            )}

            {/* Collapsible Scoped Token Policy (v1.4) Builder */}
            <div className="border border-slate-200 rounded-lg overflow-hidden">
              <button
                type="button"
                aria-expanded={showPolicyBuilder}
                onClick={() => setShowPolicyBuilder((v) => !v)}
                className="w-full px-3 py-2 bg-slate-50 hover:bg-slate-100/80 text-xs font-medium text-slate-700 flex items-center justify-between gap-2"
              >
                <span className="inline-flex items-center gap-1.5">
                  <SlidersHorizontal className="w-3.5 h-3.5 text-blue-600" />
                  <span>Scoped Token Policy</span>
                </span>
                {showPolicyBuilder ? (
                  <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
                )}
              </button>

              {showPolicyBuilder && (
                <div className="p-3 space-y-3 bg-white text-xs border-t border-slate-200">
                  <div className="flex flex-wrap items-center gap-4">
                    <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={policyReadOnly}
                        onChange={(e) => setPolicyReadOnly(e.target.checked)}
                        className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600"
                      />
                      <span>Read-only policy (blocks all mutating tools)</span>
                    </label>

                    <label
                      className={`inline-flex items-center gap-2 cursor-pointer ${
                        tokenScopeKind === 'admin' ? 'text-slate-700' : 'text-slate-400 cursor-not-allowed'
                      }`}
                      title="Allows admin Direct PHP /mcp tokens to invoke papihost_agent_upgrade and papihost_agent_rollback"
                    >
                      <input
                        type="checkbox"
                        checked={tokenScopeKind === 'admin' ? policyAllowAgentUpgrade : false}
                        disabled={tokenScopeKind !== 'admin'}
                        onChange={(e) => setPolicyAllowAgentUpgrade(e.target.checked)}
                        className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600"
                      />
                      <span>Allow PHP agent self-upgrade (admin only)</span>
                    </label>
                  </div>

                  <div>
                    <div className="text-[11px] font-medium text-slate-600 mb-1.5">
                      Allowed Capabilities (leave unchecked for all)
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {['sqlite', 'mariadb', 'vfs', 'kv', 'schedules', 'email', 'files', 'deploy', 'domains'].map(
                        (cap) => (
                          <label
                            key={cap}
                            className="inline-flex items-center gap-1.5 px-2 py-1 bg-slate-50 border border-slate-200 rounded text-[11px] font-mono text-slate-700 cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={policyCapabilities.includes(cap)}
                              onChange={() => togglePolicyCapability(cap)}
                              className="w-3 h-3 rounded border-slate-300 text-blue-600"
                            />
                            <span>{cap}</span>
                          </label>
                        )
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label htmlFor="policy-dbs" className="block text-[11px] font-medium text-slate-600 mb-1">
                        Allowed DBs (CSV)
                      </label>
                      <input
                        id="policy-dbs"
                        type="text"
                        value={policyAllowedDbs}
                        onChange={(e) => setPolicyAllowedDbs(e.target.value)}
                        placeholder="main, analytics"
                        className="w-full h-8 px-2.5 font-mono text-xs bg-white border border-slate-300 rounded-md"
                      />
                    </div>
                    <div>
                      <label htmlFor="policy-vfs" className="block text-[11px] font-medium text-slate-600 mb-1">
                        Allowed VFS Prefixes (CSV)
                      </label>
                      <input
                        id="policy-vfs"
                        type="text"
                        value={policyAllowedVfsPrefixes}
                        onChange={(e) => setPolicyAllowedVfsPrefixes(e.target.value)}
                        placeholder="docs/, exports/"
                        className="w-full h-8 px-2.5 font-mono text-xs bg-white border border-slate-300 rounded-md"
                      />
                    </div>
                    <div>
                      <label htmlFor="policy-kv" className="block text-[11px] font-medium text-slate-600 mb-1">
                        Allowed KV Prefixes (CSV)
                      </label>
                      <input
                        id="policy-kv"
                        type="text"
                        value={policyAllowedKvPrefixes}
                        onChange={(e) => setPolicyAllowedKvPrefixes(e.target.value)}
                        placeholder="cache:, rate:"
                        className="w-full h-8 px-2.5 font-mono text-xs bg-white border border-slate-300 rounded-md"
                      />
                    </div>
                    <div>
                      <label htmlFor="policy-email-cap" className="block text-[11px] font-medium text-slate-600 mb-1">
                        Email Daily Cap
                      </label>
                      <input
                        id="policy-email-cap"
                        type="number"
                        min={0}
                        value={policyEmailDailyCap}
                        onChange={(e) => setPolicyEmailDailyCap(e.target.value)}
                        placeholder="25"
                        className="w-full h-8 px-2.5 font-mono text-xs bg-white border border-slate-300 rounded-md"
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="policy-expires" className="block text-[11px] font-medium text-slate-600 mb-1">
                      Token Expiration (ISO UTC or local date/time)
                    </label>
                    <input
                      id="policy-expires"
                      type="datetime-local"
                      value={policyExpiresAt}
                      onChange={(e) => setPolicyExpiresAt(e.target.value)}
                      className="w-full h-8 px-2.5 font-mono text-xs bg-white border border-slate-300 rounded-md"
                    />
                  </div>
                </div>
              )}
            </div>
          </form>

          {tokenError && (
            <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
              {tokenError}
            </div>
          )}

          {newlyCreatedToken && (
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-3.5 space-y-2.5">
              <div className="text-xs font-semibold text-amber-900">
                {newlyCreatedTarget === 'direct-php'
                  ? `Direct PHP /mcp Token minted (${directPhpMcpUrl}) — copy now, shown once.`
                  : 'Control Plane /api/mcp Token issued — copy now, shown once.'}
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
              <div className="flex flex-wrap items-center gap-2">
                {newlyCreatedTarget === 'control-plane' ? (
                  <button
                    type="button"
                    disabled={testingNewToken}
                    onClick={() => void handleTestControlPlaneToken(newlyCreatedToken)}
                    className="h-7 px-2.5 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-[11px] font-medium rounded inline-flex items-center gap-1.5"
                  >
                    <Play className="w-3 h-3" />
                    <span>{testingNewToken ? 'Verifying...' : 'Verify Token on /api/mcp'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={runningProbe}
                    onClick={() => void handleRunDirectProbe()}
                    className="h-7 px-2.5 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-[11px] font-medium rounded inline-flex items-center gap-1.5"
                  >
                    <Play className="w-3 h-3" />
                    <span>Loaded in Conformance Test · Run Probe</span>
                  </button>
                )}
              </div>
              {newTokenTestResult && (
                <div
                  className={`text-[11px] font-mono px-2.5 py-1.5 rounded border ${
                    newTokenTestResult.ok
                      ? 'bg-green-50 border-green-200 text-green-800'
                      : 'bg-red-50 border-red-200 text-red-700'
                  }`}
                >
                  {newTokenTestResult.message}
                </div>
              )}
            </div>
          )}

          <div className="divide-y divide-slate-100 text-xs">
            {directEnvMcpConfigured && (
              <div className="py-2.5 flex items-center justify-between gap-2">
                <div>
                  <div className="font-medium text-slate-900">
                    Direct PHP MCP Secret (<span className="font-mono">PAPIHOST_MCP_TOKEN</span>)
                  </div>
                  <div className="text-slate-500">Used server-side for Direct PHP /mcp testing</div>
                </div>
                <span className="font-mono text-green-700">Active</span>
              </div>
            )}

            {envMcpActive && (
              <div className="py-2.5 flex items-center justify-between gap-2">
                <div>
                  <div className="font-medium text-slate-900">
                    Control Plane Env Token (<span className="font-mono">PAPIHOST_CONFIG</span>)
                  </div>
                  <div className="text-slate-500">Admin scope · Configured via server secrets</div>
                </div>
                <span className="font-mono text-green-700">Active</span>
              </div>
            )}

            {mcpTokens.length === 0 && !envMcpActive && !directEnvMcpConfigured ? (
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
                    {t.policy && (
                      <div className="mt-1 flex flex-wrap gap-1 font-mono text-[10px] text-slate-600">
                        {t.policy.read_only && (
                          <span className="px-1.5 py-0.5 bg-amber-50 border border-amber-200 text-amber-800 rounded">
                            read_only
                          </span>
                        )}
                        {t.policy.capabilities && t.policy.capabilities.length > 0 && (
                          <span className="px-1.5 py-0.5 bg-slate-100 border border-slate-200 rounded">
                            caps:{t.policy.capabilities.join(',')}
                          </span>
                        )}
                        {t.policy.allowed_dbs && t.policy.allowed_dbs.length > 0 && (
                          <span className="px-1.5 py-0.5 bg-slate-100 border border-slate-200 rounded">
                            dbs:{t.policy.allowed_dbs.join(',')}
                          </span>
                        )}
                        {t.policy.allowed_vfs_prefixes && t.policy.allowed_vfs_prefixes.length > 0 && (
                          <span className="px-1.5 py-0.5 bg-slate-100 border border-slate-200 rounded">
                            vfs:{t.policy.allowed_vfs_prefixes.join(',')}
                          </span>
                        )}
                        {t.policy.allowed_kv_prefixes && t.policy.allowed_kv_prefixes.length > 0 && (
                          <span className="px-1.5 py-0.5 bg-slate-100 border border-slate-200 rounded">
                            kv:{t.policy.allowed_kv_prefixes.join(',')}
                          </span>
                        )}
                        {typeof t.policy.email_daily_cap === 'number' && (
                          <span className="px-1.5 py-0.5 bg-slate-100 border border-slate-200 rounded">
                            email_cap:{t.policy.email_daily_cap}/d
                          </span>
                        )}
                        {t.policy.expires_at && (
                          <span className="px-1.5 py-0.5 bg-slate-100 border border-slate-200 rounded">
                            exp:{formatShortTime(t.policy.expires_at)}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  {confirmRevokeId === t.id ? (
                    <div className="inline-flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleRevokeToken(t.id)}
                        className="h-7 px-2 bg-red-600 hover:bg-red-700 text-white text-[11px] font-medium rounded"
                      >
                        Revoke
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmRevokeId(null)}
                        className="h-7 px-1.5 text-[11px] text-slate-600 hover:text-slate-900"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmRevokeId(t.id)}
                      title="Revoke token"
                      className="p-1.5 text-slate-400 hover:text-red-700 rounded shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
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
            <Terminal className="w-4 h-4 text-blue-600 shrink-0" />
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Live MCP JSON-RPC Inspector ({endpointMode === 'direct-php' ? 'Direct PHP /mcp' : 'Control Plane /api/mcp'})
              </h2>
              <p className="text-xs text-slate-500">
                {endpointMode === 'direct-php'
                  ? `Sends authenticated JSON-RPC 2.0 calls server-side to ${directPhpMcpUrl} using the selected auth source above.`
                  : 'Sends authenticated JSON-RPC 2.0 requests directly to /api/mcp using your admin session.'}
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
                {presets.map((m) => (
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

            {endpointMode === 'control-plane' && (
              <div>
                <label
                  htmlFor="cp-inspector-token"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Control Plane Bearer Token (optional — defaults to console session)
                </label>
                <input
                  id="cp-inspector-token"
                  type="password"
                  value={controlPlaneCustomToken}
                  onChange={(e) => setControlPlaneCustomToken(e.target.value)}
                  placeholder="Leave blank for admin session, or paste ph_mcp_..."
                  className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                />
              </div>
            )}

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
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5 text-xs">
              <div className="flex items-center gap-2">
                <span className="font-medium text-slate-700">Live Response</span>
                {rpcOutput?.hasStructuredContent && (
                  <span className="font-mono text-[11px] text-green-700 bg-green-50 border border-green-200 px-1.5 py-0.5 rounded">
                    structuredContent ✓
                  </span>
                )}
              </div>
              {rpcOutput && (
                <span className="font-mono tabular-nums text-slate-500">
                  HTTP {rpcOutput.status} · {rpcOutput.durationMs} ms · {rpcOutput.targetLabel}
                </span>
              )}
            </div>
            <pre className="flex-1 min-h-[260px] max-h-[420px] p-4 bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed rounded-lg overflow-auto">
              <code>
                {rpcOutput
                  ? rpcOutput.body
                  : endpointMode === 'direct-php'
                    ? `Click "Execute JSON-RPC" to invoke ${directPhpMcpUrl} via the server-side Direct MCP proxy.`
                    : 'Click "Execute JSON-RPC" to invoke the live /api/mcp server.'}
              </code>
            </pre>
          </div>
        </div>
      </section>
    </div>
  );
}
