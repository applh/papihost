import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { runAgentSelfUpgrade } from '@/lib/server/agentUpgrade';
import { requireAdminSession } from '@/lib/server/security';

export const runtime = 'nodejs';

const UpgradeAgentSchema = z.object({
  dry_run: z.boolean().optional().default(false),
  clear_opcache: z.boolean().optional().default(true),
  step: z.enum(['auto', 'bootstrap', 'full']).optional().default('auto'),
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
    const rawBody = await req.json().catch(() => ({}));
    const parsed = UpgradeAgentSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: parsed.error.issues[0]?.message || 'Invalid upgrade payload.' },
        { status: 400 }
      );
    }

    // Always source agent files strictly from the trusted server-side php-src bundle
    const result = await runAgentSelfUpgrade(
      id,
      {
        dryRun: parsed.data.dry_run,
        clearOpcache: parsed.data.clear_opcache,
        step: parsed.data.step,
      },
      'console-admin'
    );

    return NextResponse.json(result, { status: result.ok ? 200 : Math.max(400, result.httpStatus) });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Agent upgrade failed.' },
      { status: 400 }
    );
  }
}
