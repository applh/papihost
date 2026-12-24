import { NextRequest, NextResponse } from 'next/server';
import {
  generateSampleSiteZipUint8Array,
  getSampleSiteById,
} from '@/lib/sampleSites';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const sample = getSampleSiteById(id || '');
  if (!sample) {
    return NextResponse.json(
      { ok: false, error: 'Starter sample site not found.' },
      { status: 404 }
    );
  }

  const sp = req.nextUrl.searchParams;
  const enableEmailParam = (sp.get('enableEmail') || '').trim().toLowerCase();
  const enableEmail =
    enableEmailParam === '1' || enableEmailParam === 'true' || enableEmailParam === 'yes';

  try {
    const { built, bytes } = await generateSampleSiteZipUint8Array(sample.id, {
      siteName: sp.get('siteName') ?? undefined,
      tagline: sp.get('tagline') ?? undefined,
      accentColor: sp.get('accentColor') ?? undefined,
      enableEmail,
      emailAlias: sp.get('emailAlias') ?? undefined,
    });

    const body = Buffer.from(bytes);

    return new NextResponse(body, {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${built.zipFileName}"`,
        'Content-Length': String(body.byteLength),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to build starter sample ZIP.',
      },
      { status: 500 }
    );
  }
}
