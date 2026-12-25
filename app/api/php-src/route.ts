import { NextResponse } from 'next/server';
import { withAdminRoute } from '@/lib/server/apiMiddleware';
import { listPhpSrcFiles } from '@/lib/server/phpSrc';

export const runtime = 'nodejs';

export const GET = withAdminRoute(() => {
  const files = listPhpSrcFiles();
  return NextResponse.json({
    ok: true,
    count: files.length,
    totalBytes: files.reduce((sum, f) => sum + f.size, 0),
    files,
  });
});
