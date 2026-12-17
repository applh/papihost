import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthStatus, issueSessionToken, verifyAdminPasscode } from '@/lib/server/security';
import { recordActivity } from '@/lib/server/hosts';

export const runtime = 'nodejs';

const LoginSchema = z.object({
  passcode: z.string().min(1).max(128),
});

export async function POST(req: NextRequest) {
  try {
    const status = getAuthStatus();
    if (status.mode === 'bootstrap_required') {
      return NextResponse.json(
        { ok: false, error: 'Complete first-run admin setup before signing in.' },
        { status: 409 }
      );
    }

    const body = await req.json();
    const parsed = LoginSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ ok: false, error: 'Passcode is required.' }, { status: 400 });
    }

    if (!verifyAdminPasscode(parsed.data.passcode)) {
      recordActivity({
        actor: 'anonymous',
        action: 'auth.login',
        status: 'error',
        detail: 'Invalid admin passcode attempt',
      });
      return NextResponse.json({ ok: false, error: 'Invalid admin passcode.' }, { status: 401 });
    }

    const session = issueSessionToken();
    recordActivity({
      actor: 'console-admin',
      action: 'auth.login',
      status: 'ok',
      detail: 'Signed in to PapiHost control plane',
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
