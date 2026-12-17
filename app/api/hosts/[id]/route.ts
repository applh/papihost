import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { deleteHost, recordActivity, updateHostStatus } from '@/lib/server/hosts';
import { requireAdminSession } from '@/lib/server/security';

export const runtime = 'nodejs';

const PatchHostSchema = z.object({
  readOnly: z.boolean(),
});

export async function PATCH(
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
    const parsed = PatchHostSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ ok: false, error: 'Invalid update payload.' }, { status: 400 });
    }

    updateHostStatus(id, {
      lastStatus: 'unverified',
      readOnly: parsed.data.readOnly,
    });
    recordActivity({
      actor: 'console-admin',
      hostId: id,
      action: 'host.update',
      status: 'ok',
      detail: `Set readOnly=${parsed.data.readOnly}`,
    });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid request body.' }, { status: 400 });
  }
}

export async function DELETE(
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

  const removed = deleteHost(id);
  if (!removed) {
    return NextResponse.json(
      { ok: false, error: 'Host not found or managed via environment variables.' },
      { status: 404 }
    );
  }

  recordActivity({
    actor: 'console-admin',
    hostId: id,
    action: 'host.delete',
    status: 'ok',
    detail: 'Removed host from registry',
  });

  return NextResponse.json({ ok: true });
}
