import { NextRequest, NextResponse } from 'next/server';
import {
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
} from '@/lib/server/mcpProtocol';
import {
  getPermittedToolsForScope,
  handleMcpJsonRpc,
  MCP_PROMPTS,
  type JsonRpcRequest,
} from '@/lib/server/mcpServer';
import { verifyMcpAccess } from '@/lib/server/security';

export const runtime = 'nodejs';

const MCP_COMMON_HEADERS: Record<string, string> = {
  'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
  'Cache-Control': 'no-store',
};

function wantsSsePostResponse(req: NextRequest): boolean {
  const accept = (req.headers.get('accept') || '').toLowerCase();
  return accept.includes('text/event-stream') && !accept.includes('application/json');
}

function buildRpcPostResponse(req: NextRequest, payload: unknown): NextResponse {
  if (wantsSsePostResponse(req)) {
    const body = `event: message\ndata: ${JSON.stringify(payload)}\n\n`;
    return new NextResponse(body, {
      status: 200,
      headers: {
        ...MCP_COMMON_HEADERS,
        'Content-Type': 'text/event-stream; charset=utf-8',
      },
    });
  }
  return NextResponse.json(payload, { headers: MCP_COMMON_HEADERS });
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      ...MCP_COMMON_HEADERS,
      Allow: 'GET, POST, DELETE, OPTIONS',
    },
  });
}

export async function GET(req: NextRequest) {
  const access = verifyMcpAccess(req);
  if (!access.ok) {
    return NextResponse.json(
      {
        ok: false,
        error: access.error || 'Unauthorized. Provide Authorization: Bearer <MCP_TOKEN>.',
      },
      {
        status: 401,
        headers: {
          ...MCP_COMMON_HEADERS,
          'WWW-Authenticate': 'Bearer realm="papihost-mcp"',
        },
      }
    );
  }

  // Per MCP Streamable HTTP 2025-03-26: if client requests SSE-only stream on a stateless server, return 405
  const accept = (req.headers.get('accept') || '').toLowerCase();
  const wantsSseOnly =
    accept.includes('text/event-stream') &&
    !accept.includes('application/json') &&
    !accept.includes('*/*');

  if (wantsSseOnly) {
    return new NextResponse(null, {
      status: 405,
      headers: {
        ...MCP_COMMON_HEADERS,
        Allow: 'GET, POST, DELETE, OPTIONS',
      },
    });
  }

  return NextResponse.json(
    {
      ok: true,
      server: MCP_SERVER_NAME,
      serverVersion: MCP_SERVER_VERSION,
      transport: 'streamable-http',
      protocolVersion: MCP_PROTOCOL_VERSION,
      scope: access.scope,
      policy: access.policy ?? null,
      toolsCount: getPermittedToolsForScope(access.scope, access.policy).length,
      promptsCount: access.scope.kind === 'member' ? 1 : MCP_PROMPTS.length,
      discovery: '/.well-known/mcp.json',
    },
    { headers: MCP_COMMON_HEADERS }
  );
}

export async function DELETE(req: NextRequest) {
  const access = verifyMcpAccess(req);
  if (!access.ok) {
    return NextResponse.json(
      {
        ok: false,
        error: access.error || 'Unauthorized. Provide Authorization: Bearer <MCP_TOKEN>.',
      },
      {
        status: 401,
        headers: {
          ...MCP_COMMON_HEADERS,
          'WWW-Authenticate': 'Bearer realm="papihost-mcp"',
        },
      }
    );
  }

  return new NextResponse(null, {
    status: 204,
    headers: MCP_COMMON_HEADERS,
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
          message: access.error || 'Unauthorized. Provide Authorization: Bearer <MCP_TOKEN>.',
        },
      },
      {
        status: 401,
        headers: {
          ...MCP_COMMON_HEADERS,
          'WWW-Authenticate': 'Bearer realm="papihost-mcp"',
        },
      }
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
      { status: 400, headers: MCP_COMMON_HEADERS }
    );
  }

  if (Array.isArray(body)) {
    const responses = [];
    for (const item of body) {
      const resp = await handleMcpJsonRpc(item as JsonRpcRequest, access.actor, access.scope, {
        policy: access.policy,
      });
      if (resp !== null) responses.push(resp);
    }
    if (responses.length === 0) {
      return new NextResponse(null, { status: 202, headers: MCP_COMMON_HEADERS });
    }
    return buildRpcPostResponse(req, responses);
  }

  const response = await handleMcpJsonRpc(body as JsonRpcRequest, access.actor, access.scope, {
    policy: access.policy,
  });
  if (response === null) {
    return new NextResponse(null, { status: 202, headers: MCP_COMMON_HEADERS });
  }
  return buildRpcPostResponse(req, response);
}
