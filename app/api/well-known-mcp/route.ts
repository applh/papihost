import { NextRequest, NextResponse } from 'next/server';
import {
  buildWellKnownMcpManifest,
  MCP_PROTOCOL_VERSION,
} from '@/lib/server/mcpProtocol';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const origin = req.nextUrl.origin;
  const manifest = buildWellKnownMcpManifest(origin);

  return NextResponse.json(manifest, {
    status: 200,
    headers: {
      'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
      'Cache-Control': 'public, max-age=300',
    },
  });
}
