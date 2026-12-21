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

const TokenScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('admin') }),
  z.object({
    kind: z.literal('member'),
    hostId: z.string().regex(/^[a-zA-Z0-9_-]{3,64}$/, 'Invalid host ID for member scope.'),
    memberId: z
      .string()
      .regex(/^[a-z0-9][a-z0-9_-]{1,47}$/, 'Member ID must be 2-48 lowercase alphanumeric/hyphen/underscore chars.'),
    allowEmail: z.boolean().optional().default(false),
  }),
]);

const CreateTokenSchema = z.object({
  label: z.string().min(2).max(64),
  scope: TokenScopeSchema.optional(),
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
      return NextResponse.json(
        { ok: false, error: parsed.error.issues[0]?.message || 'Provide a label (2-64 chars) and valid scope.' },
        { status: 400 }
      );
    }

    const created = createMcpToken(parsed.data.label, parsed.data.scope);
    const scopeNote =
      created.scope.kind === 'member'
        ? ` [member:${created.scope.memberId}@${created.scope.hostId}${created.scope.allowEmail ? '+email' : ''}]`
        : ' [admin]';

    recordActivity({
      actor: 'console-admin',
      action: 'mcp.token.create',
      status: 'ok',
      detail: `Issued MCP token "${created.label}" (${created.prefix})${scopeNote}`,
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
