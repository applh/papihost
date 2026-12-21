import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { buildPhpSrcZip } from '@/lib/server/phpSrc';
import { requireAdminSession } from '@/lib/server/security';

export const runtime = 'nodejs';

const DownloadConfigSchema = z
  .object({
    apiKey: z.string().min(8).max(200).optional(),
    hmacSecret: z.string().min(16).max(256).optional(),
    mcpToken: z.string().min(16).max(256).optional(),
    siteRoot: z.enum(['self_site', 'public_html', 'parent']).optional().default('self_site'),
    readOnly: z.boolean().optional().default(false),
    allowDbWrites: z.boolean().optional().default(false),
    contactFrom: z.string().email().max(254).optional(),
    contactTo: z.string().email().max(254).optional(),
    seoIndexing: z.boolean().optional().default(false),
    mailRateLimitPerHour: z.number().int().min(1).max(500).optional().default(30),
    mailAllowedDomains: z.array(z.string().max(120)).max(50).optional().default([]),
    workspaceQuotaMb: z.number().int().min(1).max(250).optional().default(25),
  })
  .optional();

export async function POST(req: NextRequest) {
  if (!requireAdminSession(req)) {
    return NextResponse.json({ ok: false, error: 'Authentication required.' }, { status: 401 });
  }

  try {
    const raw = await req.text();
    const json = raw ? JSON.parse(raw) : undefined;
    const parsed = DownloadConfigSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json({ ok: false, error: 'Invalid archive configuration.' }, { status: 400 });
    }

    const zipBuffer = await buildPhpSrcZip(parsed.data);
    return new NextResponse(new Uint8Array(zipBuffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': 'attachment; filename="papihost-php-src.zip"',
        'Cache-Control': 'no-store',
      },
    });
  } catch {
    return NextResponse.json({ ok: false, error: 'Failed to generate php-src zip archive.' }, { status: 500 });
  }
}
