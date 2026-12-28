import { NextRequest, NextResponse } from 'next/server';
import { buildWellKnownManifest, MCP_PROTOCOL_VERSION } from '@/lib/server/mcpProtocol';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const forwardedProto = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const forwardedHost = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  const host = forwardedHost || req.headers.get('host') || 'localhost:3000';
  const proto =
    forwardedProto === 'https' || forwardedProto === 'http'
      ? forwardedProto
      : req.nextUrl.protocol.replace(':', '') || 'http';
  const baseUrl = `${proto}://${host}`;

  return NextResponse.json(buildWellKnownManifest(baseUrl), {
    status: 200,
    headers: {
      'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
      'Cache-Control': 'public, max-age=300',
    },
  });
}
