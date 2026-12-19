import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdminSession } from '@/lib/server/security';
import { resolveSeoConfig, writeSeoRuntimeOverride } from '@/lib/server/seoConfig';

export const runtime = 'nodejs';

const UpdateSeoSwitchSchema = z.object({
  enabled: z.boolean().nullable(),
});

export async function GET(req: NextRequest) {
  if (!requireAdminSession(req)) {
    return NextResponse.json({ ok: false, error: 'Authentication required.' }, { status: 401 });
  }

  return NextResponse.json(
    {
      ok: true,
      seo: resolveSeoConfig(),
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}

export async function POST(req: NextRequest) {
  if (!requireAdminSession(req)) {
    return NextResponse.json({ ok: false, error: 'Authentication required.' }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON payload.' }, { status: 400 });
  }

  const parsed = UpdateSeoSwitchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: 'Expected { "enabled": true | false | null }.' },
      { status: 400 }
    );
  }

  writeSeoRuntimeOverride(parsed.data.enabled);
  return NextResponse.json(
    {
      ok: true,
      seo: resolveSeoConfig(),
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
