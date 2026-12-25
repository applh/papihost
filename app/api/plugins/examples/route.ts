import { NextResponse } from 'next/server';
import { EXAMPLE_PLUGINS } from '@/lib/examplePlugins';

export const runtime = 'nodejs';

export async function GET() {
  const items = EXAMPLE_PLUGINS.map((p) => ({
    id: p.id,
    slug: p.slug,
    name: p.name,
    version: p.version,
    category: p.category,
    summary: p.summary,
    highlights: p.highlights,
    testScenario: p.testScenario,
    manifest: p.manifest,
    files: p.files,
    zipUrl: `/api/plugins/examples/${p.id}/zip`,
  }));

  return NextResponse.json({
    ok: true,
    count: items.length,
    examples: items,
  });
}
