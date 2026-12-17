import { NextRequest, NextResponse } from 'next/server';
import { getAuthStatus, requireAdminSession } from '@/lib/server/security';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const status = getAuthStatus();
  const authenticated = requireAdminSession(req);
  return NextResponse.json({
    ok: true,
    authenticated,
    ...status,
  });
}
