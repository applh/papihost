import { NextRequest, NextResponse } from 'next/server';
import { buildExamplePluginZip, getExamplePluginById } from '@/lib/examplePlugins';

export const runtime = 'nodejs';

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const plugin = getExamplePluginById(id);
  if (!plugin) {
    return NextResponse.json({ ok: false, error: `Example plugin "${id}" not found.` }, { status: 404 });
  }

  const buffer = await buildExamplePluginZip(plugin.id);
  const filename = `${plugin.slug}-${plugin.version}.zip`;

  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': String(buffer.byteLength),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    },
  });
}
