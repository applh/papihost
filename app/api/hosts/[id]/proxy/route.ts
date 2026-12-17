import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { ALLOWED_PHP_ACTIONS, callPhpAgent } from '@/lib/server/phpClient';
import { requireAdminSession } from '@/lib/server/security';

export const runtime = 'nodejs';

const ProxySchema = z.object({
  action: z.string().min(1).max(64),
  payload: z.record(z.string(), z.unknown()).optional().default({}),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  if (!requireAdminSession(req)) {
    return NextResponse.json({ ok: false, error: 'Authentication required.' }, { status: 401 });
  }

  const { id } = await context.params;
  if (!/^[a-zA-Z0-9_-]{3,64}$/.test(id)) {
    return NextResponse.json({ ok: false, error: 'Invalid host ID.' }, { status: 400 });
  }

  try {
    const body = await req.json();
    const parsed = ProxySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: parsed.error.issues[0]?.message || 'Invalid proxy payload.' },
        { status: 400 }
      );
    }

    if (!ALLOWED_PHP_ACTIONS.has(parsed.data.action)) {
      return NextResponse.json(
        { ok: false, error: `Unsupported action: ${parsed.data.action}` },
        { status: 400 }
      );
    }

    const result = await callPhpAgent(id, parsed.data.action, parsed.data.payload, 'console-admin');
    return NextResponse.json(result, { status: result.ok ? 200 : Math.max(400, result.httpStatus) });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Proxy call failed.';
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}
