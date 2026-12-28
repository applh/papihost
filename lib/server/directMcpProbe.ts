export const DIRECT_MCP_PROTOCOL_VERSION = '2025-03-26';

export interface DirectMcpCheckResult {
  id: string;
  label: string;
  method: string;
  ok: boolean;
  httpStatus: number;
  latencyMs: number;
  detail: string;
}

export interface DirectMcpProbeSummary {
  mcpUrl: string;
  protocolVersion: string;
  serverName?: string;
  serverVersion?: string;
  tier?: string;
  actor?: string;
  toolsCount?: number;
  promptsCount?: number;
  phpVersion?: string;
  siteRootWritable?: boolean;
  passedCount: number;
  totalCount: number;
  allPassed: boolean;
  totalLatencyMs: number;
  checks: DirectMcpCheckResult[];
}

export interface DirectMcpRpcResult {
  ok: boolean;
  mcpUrl: string;
  httpStatus: number;
  latencyMs: number;
  contentType: string;
  protocolVersionHeader: string | null;
  response: unknown;
  rawPreview?: string;
  error?: string;
}

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

function redactToken(text: string, token: string): string {
  if (!text || !token) return text;
  const trimmed = token.trim();
  if (trimmed.length < 4) return text;
  return text.split(trimmed).join('[REDACTED]');
}

function parseJsonSafe(raw: string): { ok: true; value: unknown } | { ok: false } {
  if (!raw.trim()) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false };
  }
}

function extractToolTextJson(rpcResponse: unknown): Record<string, unknown> | null {
  if (!rpcResponse || typeof rpcResponse !== 'object') return null;
  const res = rpcResponse as {
    result?: {
      content?: Array<{ type?: string; text?: string }>;
      structuredContent?: Record<string, unknown>;
      isError?: boolean;
    };
  };
  const firstText = res.result?.content?.find((c) => typeof c.text === 'string')?.text;
  if (firstText) {
    const parsed = parseJsonSafe(firstText);
    if (parsed.ok && parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value)) {
      return parsed.value as Record<string, unknown>;
    }
  }
  if (
    res.result?.structuredContent &&
    typeof res.result.structuredContent === 'object' &&
    !Array.isArray(res.result.structuredContent)
  ) {
    return res.result.structuredContent;
  }
  return null;
}

async function timedFetch(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<{ res: Response; text: string; latencyMs: number }> {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      ...init,
      redirect: 'manual',
      signal: controller.signal,
    });
    const text = await res.text();
    return { res, text, latencyMs: Date.now() - startedAt };
  } finally {
    clearTimeout(timer);
  }
}

export async function runDirectMcpConformanceProbe(options: {
  mcpUrl: string;
  bearerToken: string;
  includeHealthCall?: boolean;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}): Promise<DirectMcpProbeSummary> {
  const {
    mcpUrl,
    bearerToken,
    includeHealthCall = true,
    timeoutMs = 12000,
    fetchImpl = fetch,
  } = options;

  const cleanToken = bearerToken.trim();
  const checks: DirectMcpCheckResult[] = [];
  const suiteStartedAt = Date.now();

  let detectedProtocolVersion = DIRECT_MCP_PROTOCOL_VERSION;
  let serverName: string | undefined;
  let serverVersion: string | undefined;
  let tier: string | undefined;
  let actor: string | undefined;
  let toolsCount: number | undefined;
  let promptsCount: number | undefined;
  let phpVersion: string | undefined;
  let siteRootWritable: boolean | undefined;

  const baseAuthHeaders: Record<string, string> = {
    Authorization: `Bearer ${cleanToken}`,
    'User-Agent': 'PapiHost-ControlPlane-Probe/1.0',
    'MCP-Protocol-Version': DIRECT_MCP_PROTOCOL_VERSION,
  };

  async function runStep(
    id: string,
    label: string,
    method: string,
    init: RequestInit,
    evaluate: (res: Response, text: string) => { ok: boolean; detail: string }
  ): Promise<void> {
    const started = Date.now();
    try {
      const { res, text, latencyMs } = await timedFetch(fetchImpl, mcpUrl, init, timeoutMs);
      if (res.status >= 300 && res.status < 400) {
        checks.push({
          id,
          label,
          method,
          ok: false,
          httpStatus: res.status,
          latencyMs,
          detail: `Unexpected redirect (HTTP ${res.status}). Configure the canonical /mcp URL directly.`,
        });
        return;
      }
      const evaluation = evaluate(res, text);
      checks.push({
        id,
        label,
        method,
        ok: evaluation.ok,
        httpStatus: res.status,
        latencyMs,
        detail: redactToken(evaluation.detail, cleanToken),
      });
    } catch (err) {
      const latencyMs = Date.now() - started;
      const msg =
        err instanceof Error && err.name === 'AbortError'
          ? `Timed out after ${Math.round(timeoutMs / 1000)}s`
          : err instanceof Error
            ? err.message
            : 'Network error';
      checks.push({
        id,
        label,
        method,
        ok: false,
        httpStatus: 0,
        latencyMs,
        detail: redactToken(msg, cleanToken),
      });
    }
  }

  // 1. GET /mcp discovery metadata
  await runStep(
    'get_discovery',
    'GET discovery metadata',
    'GET',
    {
      method: 'GET',
      headers: {
        ...baseAuthHeaders,
        Accept: 'application/json',
      },
    },
    (res, text) => {
      const parsed = parseJsonSafe(text);
      const headerVer = res.headers.get('mcp-protocol-version');
      if (headerVer) detectedProtocolVersion = headerVer;
      if (res.status === 401) {
        return { ok: false, detail: 'HTTP 401 Unauthorized — check PAPIHOST_MCP_TOKEN or custom token.' };
      }
      if (!res.ok || !parsed.ok || typeof parsed.value !== 'object' || !parsed.value) {
        return {
          ok: false,
          detail: `HTTP ${res.status} non-JSON response (verify public/index.php and .htaccess).`,
        };
      }
      const obj = parsed.value as Record<string, unknown>;
      if (typeof obj.protocolVersion === 'string') detectedProtocolVersion = obj.protocolVersion;
      if (typeof obj.server === 'string') serverName = obj.server;
      if (typeof obj.version === 'string') serverVersion = obj.version;
      if (typeof obj.tier === 'string') tier = obj.tier;
      if (typeof obj.toolsCount === 'number') toolsCount = obj.toolsCount;
      if (typeof obj.promptsCount === 'number') promptsCount = obj.promptsCount;
      const ok = obj.ok === true && obj.transport === 'streamable-http';
      return {
        ok,
        detail: ok
          ? `transport=streamable-http · protocol=${detectedProtocolVersion}${typeof obj.toolsCount === 'number' ? ` · ${obj.toolsCount} tools` : ''}`
          : `Unexpected metadata payload: ${text.slice(0, 140)}`,
      };
    }
  );

  // 2. GET /mcp with SSE-only Accept header -> 405 Method Not Allowed (stateless Streamable HTTP spec)
  await runStep(
    'get_sse_405',
    'GET SSE-only negotiation (405)',
    'GET',
    {
      method: 'GET',
      headers: {
        ...baseAuthHeaders,
        Accept: 'text/event-stream',
      },
    },
    (res) => {
      const ok = res.status === 405;
      return {
        ok,
        detail: ok
          ? 'Returned HTTP 405 as required for stateless Streamable HTTP servers without SSE stream.'
          : `Expected HTTP 405 for SSE-only GET, received HTTP ${res.status}.`,
      };
    }
  );

  const jsonPostHeaders: Record<string, string> = {
    ...baseAuthHeaders,
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };

  // 3. POST initialize
  await runStep(
    'rpc_initialize',
    'JSON-RPC initialize',
    'POST',
    {
      method: 'POST',
      headers: jsonPostHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: DIRECT_MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'papihost-console-probe', version: '1.0.0' },
        },
      }),
    },
    (res, text) => {
      const parsed = parseJsonSafe(text);
      if (!res.ok || !parsed.ok || typeof parsed.value !== 'object' || !parsed.value) {
        return { ok: false, detail: `HTTP ${res.status}: ${text.slice(0, 140)}` };
      }
      const rpc = parsed.value as {
        result?: {
          protocolVersion?: string;
          serverInfo?: { name?: string; version?: string };
          capabilities?: Record<string, unknown>;
        };
        error?: { message?: string };
      };
      if (rpc.error) {
        return { ok: false, detail: `JSON-RPC error: ${rpc.error.message || 'unknown'}` };
      }
      const proto = rpc.result?.protocolVersion;
      if (proto) detectedProtocolVersion = proto;
      if (rpc.result?.serverInfo?.name) serverName = rpc.result.serverInfo.name;
      if (rpc.result?.serverInfo?.version) serverVersion = rpc.result.serverInfo.version;
      const ok = Boolean(proto && rpc.result?.capabilities);
      return {
        ok,
        detail: ok
          ? `${serverName || 'mcp'} ${serverVersion || ''} · protocol ${proto}`.trim()
          : 'Missing protocolVersion or capabilities in initialize result.',
      };
    }
  );

  // 4. POST notifications/initialized -> HTTP 202
  await runStep(
    'rpc_initialized',
    'Notification initialized (202)',
    'POST',
    {
      method: 'POST',
      headers: jsonPostHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      }),
    },
    (res) => {
      const ok = res.status === 202;
      return {
        ok,
        detail: ok
          ? 'Accepted notification with HTTP 202 (no response body).'
          : `Expected HTTP 202 for notification, received HTTP ${res.status}.`,
      };
    }
  );

  // 5. POST ping
  await runStep(
    'rpc_ping',
    'JSON-RPC ping',
    'POST',
    {
      method: 'POST',
      headers: jsonPostHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
    },
    (res, text) => {
      const parsed = parseJsonSafe(text);
      if (!res.ok || !parsed.ok || typeof parsed.value !== 'object' || !parsed.value) {
        return { ok: false, detail: `HTTP ${res.status}: ${text.slice(0, 120)}` };
      }
      const rpc = parsed.value as { result?: unknown; error?: { message?: string } };
      const ok = !rpc.error && rpc.result !== undefined;
      return {
        ok,
        detail: ok ? 'Pong received cleanly.' : `Ping error: ${rpc.error?.message || 'missing result'}`,
      };
    }
  );

  // 6. POST tools/list
  await runStep(
    'rpc_tools_list',
    'List MCP tools (tools/list)',
    'POST',
    {
      method: 'POST',
      headers: jsonPostHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
    },
    (res, text) => {
      const parsed = parseJsonSafe(text);
      if (!res.ok || !parsed.ok || typeof parsed.value !== 'object' || !parsed.value) {
        return { ok: false, detail: `HTTP ${res.status}: ${text.slice(0, 120)}` };
      }
      const rpc = parsed.value as {
        result?: { tools?: Array<{ name?: string }> };
        error?: { message?: string };
      };
      const tools = rpc.result?.tools;
      const ok = !rpc.error && Array.isArray(tools) && tools.length > 0;
      if (Array.isArray(tools)) toolsCount = tools.length;
      return {
        ok,
        detail: ok
          ? `${tools!.length} tools registered and discoverable.`
          : `tools/list failed: ${rpc.error?.message || 'empty tools array'}`,
      };
    }
  );

  // 7. POST prompts/list
  await runStep(
    'rpc_prompts_list',
    'List MCP prompts (prompts/list)',
    'POST',
    {
      method: 'POST',
      headers: jsonPostHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'prompts/list' }),
    },
    (res, text) => {
      const parsed = parseJsonSafe(text);
      if (!res.ok || !parsed.ok || typeof parsed.value !== 'object' || !parsed.value) {
        return { ok: false, detail: `HTTP ${res.status}: ${text.slice(0, 120)}` };
      }
      const rpc = parsed.value as {
        result?: { prompts?: Array<{ name?: string }> };
        error?: { message?: string };
      };
      const prompts = rpc.result?.prompts;
      const ok = !rpc.error && Array.isArray(prompts);
      if (Array.isArray(prompts)) promptsCount = prompts.length;
      return {
        ok,
        detail: ok
          ? `${prompts!.length} prompts available.`
          : `prompts/list failed: ${rpc.error?.message || 'invalid response'}`,
      };
    }
  );

  // 8. POST tools/call -> papihost_whoami
  await runStep(
    'rpc_whoami',
    'Call tool papihost_whoami',
    'POST',
    {
      method: 'POST',
      headers: jsonPostHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'papihost_whoami', arguments: {} },
      }),
    },
    (res, text) => {
      const parsed = parseJsonSafe(text);
      if (!res.ok || !parsed.ok || typeof parsed.value !== 'object' || !parsed.value) {
        return { ok: false, detail: `HTTP ${res.status}: ${text.slice(0, 120)}` };
      }
      const rpc = parsed.value as { result?: { isError?: boolean }; error?: { message?: string } };
      if (rpc.error || rpc.result?.isError) {
        return { ok: false, detail: rpc.error?.message || 'papihost_whoami returned tool error.' };
      }
      const payload = extractToolTextJson(rpc);
      if (payload) {
        if (typeof payload.tier === 'string') tier = payload.tier;
        if (typeof payload.actor === 'string') actor = payload.actor;
      }
      return {
        ok: true,
        detail: payload
          ? `tier=${String(payload.tier ?? tier ?? 'unknown')} · actor=${String(payload.actor ?? actor ?? 'unknown')}`
          : 'Authenticated identity returned.',
      };
    }
  );

  // 9. Optional POST tools/call -> papihost_host_health (admin/root_admin tokens)
  if (includeHealthCall) {
    await runStep(
      'rpc_host_health',
      'Call tool papihost_host_health',
      'POST',
      {
        method: 'POST',
        headers: jsonPostHeaders,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 6,
          method: 'tools/call',
          params: { name: 'papihost_host_health', arguments: {} },
        }),
      },
      (res, text) => {
        const parsed = parseJsonSafe(text);
        if (!res.ok || !parsed.ok || typeof parsed.value !== 'object' || !parsed.value) {
          return { ok: false, detail: `HTTP ${res.status}: ${text.slice(0, 120)}` };
        }
        const rpc = parsed.value as { result?: { isError?: boolean }; error?: { message?: string } };
        if (rpc.error || rpc.result?.isError) {
          return {
            ok: false,
            detail:
              rpc.error?.message ||
              'Host health tool denied (member-scoped tokens do not have host health access).',
          };
        }
        const payload = extractToolTextJson(rpc);
        if (payload) {
          if (typeof payload.php_version === 'string') phpVersion = payload.php_version;
          if (typeof payload.site_root_writable === 'boolean') {
            siteRootWritable = payload.site_root_writable;
          }
        }
        return {
          ok: true,
          detail: payload
            ? `PHP ${String(payload.php_version ?? 'unknown')} · site_root_writable=${String(payload.site_root_writable ?? 'unknown')}`
            : 'Host health returned cleanly.',
        };
      }
    );
  }

  // 10. DELETE /mcp stateless session termination -> HTTP 204
  await runStep(
    'delete_session',
    'DELETE session cleanup (204)',
    'DELETE',
    {
      method: 'DELETE',
      headers: baseAuthHeaders,
    },
    (res) => {
      const ok = res.status === 204 || res.status === 200;
      return {
        ok,
        detail: ok
          ? `Returned HTTP ${res.status} for stateless session cleanup.`
          : `Expected HTTP 204/200 on DELETE, received HTTP ${res.status}.`,
      };
    }
  );

  const passedCount = checks.filter((c) => c.ok).length;
  return {
    mcpUrl,
    protocolVersion: detectedProtocolVersion,
    serverName,
    serverVersion,
    tier,
    actor,
    toolsCount,
    promptsCount,
    phpVersion,
    siteRootWritable,
    passedCount,
    totalCount: checks.length,
    allPassed: passedCount === checks.length && checks.length > 0,
    totalLatencyMs: Date.now() - suiteStartedAt,
    checks,
  };
}

export async function proxyDirectMcpJsonRpc(options: {
  mcpUrl: string;
  bearerToken: string;
  rpcBody: unknown;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}): Promise<DirectMcpRpcResult> {
  const { mcpUrl, bearerToken, rpcBody, timeoutMs = 20000, fetchImpl = fetch } = options;
  const cleanToken = bearerToken.trim();
  const startedAt = Date.now();

  try {
    const { res, text, latencyMs } = await timedFetch(
      fetchImpl,
      mcpUrl,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cleanToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'MCP-Protocol-Version': DIRECT_MCP_PROTOCOL_VERSION,
          'User-Agent': 'PapiHost-ControlPlane-Inspector/1.0',
        },
        body: JSON.stringify(rpcBody),
      },
      timeoutMs
    );

    const contentType = res.headers.get('content-type') || '';
    const protocolVersionHeader = res.headers.get('mcp-protocol-version');

    if (res.status >= 300 && res.status < 400) {
      return {
        ok: false,
        mcpUrl,
        httpStatus: res.status,
        latencyMs,
        contentType,
        protocolVersionHeader,
        response: null,
        error: `Target /mcp endpoint returned redirect (HTTP ${res.status}). Configure the canonical URL directly.`,
      };
    }

    if (res.status === 202 || !text.trim()) {
      return {
        ok: res.ok,
        mcpUrl,
        httpStatus: res.status,
        latencyMs,
        contentType,
        protocolVersionHeader,
        response: { accepted: true, status: res.status },
      };
    }

    const sanitizedText = redactToken(text, cleanToken);
    const parsed = parseJsonSafe(sanitizedText);
    if (!parsed.ok) {
      return {
        ok: false,
        mcpUrl,
        httpStatus: res.status,
        latencyMs,
        contentType,
        protocolVersionHeader,
        response: null,
        rawPreview: sanitizedText.slice(0, 600),
        error: `PHP /mcp returned non-JSON response (HTTP ${res.status}).`,
      };
    }

    return {
      ok: res.ok,
      mcpUrl,
      httpStatus: res.status,
      latencyMs,
      contentType,
      protocolVersionHeader,
      response: parsed.value,
      error: res.ok ? undefined : `HTTP ${res.status}`,
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const rawMsg =
      err instanceof Error && err.name === 'AbortError'
        ? `Request timed out after ${Math.round(timeoutMs / 1000)}s.`
        : err instanceof Error
          ? err.message
          : 'Network error calling PHP /mcp endpoint.';
    return {
      ok: false,
      mcpUrl,
      httpStatus: 502,
      latencyMs,
      contentType: '',
      protocolVersionHeader: null,
      response: null,
      error: redactToken(rawMsg, cleanToken),
    };
  }
}
