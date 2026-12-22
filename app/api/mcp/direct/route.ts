import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { deriveDirectMcpUrl } from '@/lib/papihostUrls';
import {
  proxyDirectMcpJsonRpc,
  runDirectMcpConformanceProbe,
} from '@/lib/server/directMcpProbe';
import { resolvePapiHostEnv } from '@/lib/server/envConfig';
import { getHostCredentials, recordActivity } from '@/lib/server/hosts';
import { requireAdminSession, validateOutboundTargetUrl } from '@/lib/server/security';

export const runtime = 'nodejs';

const DirectMcpRequestSchema = z.object({
  mode: z.enum(['probe', 'rpc']),
  hostId: z.string().trim().max(120).optional(),
  mcpUrl: z.string().trim().max(500).optional(),
  tokenSource: z.enum(['env', 'custom']).default('env'),
  customToken: z.string().max(512).optional(),
  includeHealthCall: z.boolean().optional(),
  rpcBody: z.unknown().optional(),
});

function resolveServerEnvDirectToken(): {
  token: string;
  sourceLabel: 'PAPIHOST_MCP_TOKEN' | 'PAPIHOST_CONFIG.mcp' | null;
} {
  const dedicated = (process.env.PAPIHOST_MCP_TOKEN || '').trim();
  if (dedicated.length > 0) {
    return { token: dedicated, sourceLabel: 'PAPIHOST_MCP_TOKEN' };
  }
  const { mcpToken } = resolvePapiHostEnv();
  if (mcpToken.length > 0) {
    return { token: mcpToken, sourceLabel: 'PAPIHOST_CONFIG.mcp' };
  }
  return { token: '', sourceLabel: null };
}

export async function GET(req: NextRequest) {
  if (!requireAdminSession(req)) {
    return NextResponse.json({ ok: false, error: 'Unauthorized.' }, { status: 401 });
  }

  const dedicated = (process.env.PAPIHOST_MCP_TOKEN || '').trim();
  const { mcpToken } = resolvePapiHostEnv();

  return NextResponse.json({
    ok: true,
    directEnvTokenConfigured: dedicated.length > 0,
    configMcpTokenConfigured: mcpToken.length > 0,
    activeEnvSource: dedicated.length > 0
      ? 'PAPIHOST_MCP_TOKEN'
      : mcpToken.length > 0
        ? 'PAPIHOST_CONFIG.mcp'
        : null,
  });
}

export async function POST(req: NextRequest) {
  if (!requireAdminSession(req)) {
    return NextResponse.json({ ok: false, error: 'Unauthorized.' }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = DirectMcpRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message || 'Invalid request payload.' },
      { status: 400 }
    );
  }

  const input = parsed.data;

  // Resolve target /mcp URL from hostId or explicit mcpUrl
  let resolvedMcpUrl = '';
  let resolvedHostName: string | undefined;
  let resolvedHostId: string | undefined;

  if (input.hostId) {
    const creds = getHostCredentials(input.hostId);
    if (!creds) {
      return NextResponse.json(
        { ok: false, error: `Host "${input.hostId}" not found.` },
        { status: 404 }
      );
    }
    resolvedHostId = creds.id;
    resolvedHostName = creds.name;
    resolvedMcpUrl = deriveDirectMcpUrl(creds.endpointUrl);
  } else if (input.mcpUrl) {
    resolvedMcpUrl = deriveDirectMcpUrl(input.mcpUrl);
  } else {
    return NextResponse.json(
      { ok: false, error: 'Select a PHP host or provide a target HTTPS URL.' },
      { status: 400 }
    );
  }

  // Strict SSRF validation before any outbound request
  try {
    await validateOutboundTargetUrl(resolvedMcpUrl);
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'Target URL blocked by security policy.',
      },
      { status: 400 }
    );
  }

  // Resolve Bearer token server-side
  let bearerToken = '';
  let tokenOrigin: 'PAPIHOST_MCP_TOKEN' | 'PAPIHOST_CONFIG.mcp' | 'custom' = 'custom';

  if (input.tokenSource === 'env') {
    const envResolved = resolveServerEnvDirectToken();
    if (!envResolved.token || !envResolved.sourceLabel) {
      return NextResponse.json(
        {
          ok: false,
          error:
            'No server environment MCP token is configured. Set PAPIHOST_MCP_TOKEN in Secrets or choose Custom Token.',
        },
        { status: 400 }
      );
    }
    bearerToken = envResolved.token;
    tokenOrigin = envResolved.sourceLabel;
  } else {
    bearerToken = (input.customToken || '').trim();
    if (!bearerToken) {
      return NextResponse.json(
        { ok: false, error: 'Enter a custom Bearer token or switch to Server Env Secret.' },
        { status: 400 }
      );
    }
  }

  if (input.mode === 'probe') {
    const summary = await runDirectMcpConformanceProbe({
      mcpUrl: resolvedMcpUrl,
      bearerToken,
      includeHealthCall: input.includeHealthCall ?? true,
    });

    recordActivity({
      actor: 'console-admin',
      hostId: resolvedHostId,
      hostName: resolvedHostName || resolvedMcpUrl,
      action: 'mcp.direct.probe',
      status: summary.allPassed ? 'ok' : 'error',
      detail: `${summary.passedCount}/${summary.totalCount} checks passed (${summary.totalLatencyMs} ms via ${tokenOrigin})`,
    });

    return NextResponse.json({
      ok: true,
      mode: 'probe',
      tokenOrigin,
      summary,
    });
  }

  // mode === 'rpc'
  if (
    input.rpcBody === null ||
    input.rpcBody === undefined ||
    (typeof input.rpcBody !== 'object')
  ) {
    return NextResponse.json(
      { ok: false, error: 'Provide a valid JSON-RPC object or batch array in rpcBody.' },
      { status: 400 }
    );
  }

  const rpcResult = await proxyDirectMcpJsonRpc({
    mcpUrl: resolvedMcpUrl,
    bearerToken,
    rpcBody: input.rpcBody,
  });

  const rpcMethod =
    !Array.isArray(input.rpcBody) && typeof (input.rpcBody as { method?: unknown }).method === 'string'
      ? (input.rpcBody as { method: string }).method
      : 'batch';

  recordActivity({
    actor: 'console-admin',
    hostId: resolvedHostId,
    hostName: resolvedHostName || resolvedMcpUrl,
    action: `mcp.direct.${rpcMethod}`,
    status: rpcResult.ok ? 'ok' : 'error',
    detail: rpcResult.ok
      ? `HTTP ${rpcResult.httpStatus} in ${rpcResult.latencyMs} ms (${tokenOrigin})`
      : rpcResult.error || `HTTP ${rpcResult.httpStatus}`,
  });

  return NextResponse.json({
    ok: true,
    mode: 'rpc',
    tokenOrigin,
    result: rpcResult,
  });
}
