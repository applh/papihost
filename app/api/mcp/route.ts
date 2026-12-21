import { NextRequest, NextResponse } from 'next/server';
import {
  getPermittedToolsForScope,
  handleMcpJsonRpc,
  MCP_PROMPTS,
  MCP_PROTOCOL_VERSION,
  type JsonRpcRequest,
} from '@/lib/server/mcpServer';
import { verifyMcpAccess } from '@/lib/server/security';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const access = verifyMcpAccess(req);
  if (!access.ok) {
    return NextResponse.json(
      {
        ok: false,
        error: 'Unauthorized. Provide Authorization: Bearer <MCP_TOKEN>.',
      },
      { status: 401, headers: { 'WWW-Authenticate': 'Bearer realm="papihost-mcp"' } }
    );
  }

  return NextResponse.json({
    ok: true,
    server: 'papihost-mcp',
    transport: 'streamable-http',
    protocolVersion: MCP_PROTOCOL_VERSION,
    scope: access.scope,
    toolsCount: getPermittedToolsForScope(access.scope).length,
    promptsCount: access.scope.kind === 'member' ? 1 : MCP_PROMPTS.length,
  });
}

export async function POST(req: NextRequest) {
  const access = verifyMcpAccess(req);
  if (!access.ok) {
    return NextResponse.json(
      {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32001,
          message: 'Unauthorized. Provide Authorization: Bearer <MCP_TOKEN>.',
        },
      },
      { status: 401, headers: { 'WWW-Authenticate': 'Bearer realm="papihost-mcp"' } }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: invalid JSON.' },
      },
      { status: 400 }
    );
  }

  if (Array.isArray(body)) {
    const responses = [];
    for (const item of body) {
      const resp = await handleMcpJsonRpc(item as JsonRpcRequest, access.actor, access.scope);
      if (resp !== null) responses.push(resp);
    }
    if (responses.length === 0) {
      return new NextResponse(null, { status: 202 });
    }
    return NextResponse.json(responses);
  }

  const response = await handleMcpJsonRpc(body as JsonRpcRequest, access.actor, access.scope);
  if (response === null) {
    return new NextResponse(null, { status: 202 });
  }
  return NextResponse.json(response);
}
