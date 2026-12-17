import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { recordActivity } from '@/lib/server/hosts';
import {
  createMcpToken,
  getAuthStatus,
  listMcpTokens,
  requireAdminSession,
  revokeMcpToken,
} from '@/lib/server/security';

export const runtime = 'nodejs';

const CreateTokenSchema = z.object({
  label: z.string().min(2).max(64),
});

export async function GET(req: NextRequest) {
  if (!requireAdminSession(req)) {
    return NextResponse.json({ ok: false, error: 'Authentication required.' }, { status: 401 });
  }

  const status = getAuthStatus();
  return NextResponse.json({
    ok: true,
    envTokenActive: status.envMcpTokenConfigured,
    tokens: listMcpTokens(),
  });
}

export async function POST(req: NextRequest) {
  if (!requireAdminSession(req)) {
    return NextResponse.json({ ok: false, error: 'Authentication required.' }, { status: 401 });
  }

  try {
    const body = await req.json();
    const parsed = CreateTokenSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ ok: false, error: 'Provide a label (2-64 chars).' }, { status: 400 });
    }

    const created = createMcpToken(parsed.data.label);
    recordActivity({
      actor: 'console-admin',
      action: 'mcp.token.create',
      status: 'ok',
      detail: `Issued MCP token "${created.label}" (${created.prefix})`,
    });

    return NextResponse.json({ ok: true, token: created }, { status: 201 });
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid request body.' }, { status: 400 });
  }
}

export async function DELETE(req: NextRequest) {
  if (!requireAdminSession(req)) {
    return NextResponse.json({ ok: false, error: 'Authentication required.' }, { status: 401 });
  }

  const id = req.nextUrl.searchParams.get('id') || '';
  if (!/^tok_[a-f0-9]{12}$/.test(id)) {
    return NextResponse.json({ ok: false, error: 'Invalid token ID.' }, { status: 400 });
  }

  const revoked = revokeMcpToken(id);
  if (!revoked) {
    return NextResponse.json({ ok: false, error: 'Token not found.' }, { status: 404 });
  }

  recordActivity({
    actor: 'console-admin',
    action: 'mcp.token.revoke',
    status: 'ok',
    detail: `Revoked MCP token ${id}`,
  });

  return NextResponse.json({ ok: true });
}
