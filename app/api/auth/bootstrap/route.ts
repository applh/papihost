import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { claimFirstRunAdmin, issueSessionToken } from '@/lib/server/security';
import { recordActivity } from '@/lib/server/hosts';

export const runtime = 'nodejs';

const BootstrapSchema = z.object({
  passcode: z.string().min(8, 'Passcode must be at least 8 characters.').max(128),
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = BootstrapSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: parsed.error.issues[0]?.message || 'Invalid passcode.' },
        { status: 400 }
      );
    }

    const result = claimFirstRunAdmin(parsed.data.passcode);
    if (!result.ok) {
      return NextResponse.json({ ok: false, error: result.error }, { status: 409 });
    }

    const session = issueSessionToken();
    recordActivity({
      actor: 'console-admin',
      action: 'auth.bootstrap',
      status: 'ok',
      detail: 'First-run admin passcode claimed',
    });

    return NextResponse.json({
      ok: true,
      token: session.token,
      expiresAt: session.expiresAt,
    });
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid request body.' }, { status: 400 });
  }
}
