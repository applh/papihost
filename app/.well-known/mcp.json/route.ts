import { NextRequest, NextResponse } from 'next/server';
import { MCP_PROTOCOL_VERSION, buildWellKnownMcpManifest } from '@/lib/server/mcpProtocol';

export const runtime = 'nodejs';

function resolveOrigin(req: NextRequest): string {
  const proto = req.headers.get('x-forwarded-proto') || req.nextUrl.protocol.replace(':', '') || 'https';
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host') || req.nextUrl.host;
  return host ? `${proto}://${host}` : req.nextUrl.origin;
}

export async function GET(req: NextRequest) {
  const manifest = buildWellKnownMcpManifest(resolveOrigin(req));
  return NextResponse.json(manifest, {
    status: 200,
    headers: {
      'Cache-Control': 'public, max-age=300',
      'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
    },
  });
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      Allow: 'GET, OPTIONS',
      'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
    },
  });
}
