import { NextRequest, NextResponse } from 'next/server';
import { listPhpSrcFiles } from '@/lib/server/phpSrc';
import { requireAdminSession } from '@/lib/server/security';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  if (!requireAdminSession(req)) {
    return NextResponse.json({ ok: false, error: 'Authentication required.' }, { status: 401 });
  }

  const files = listPhpSrcFiles();
  return NextResponse.json({
    ok: true,
    count: files.length,
    totalBytes: files.reduce((sum, f) => sum + f.size, 0),
    files,
  });
}
