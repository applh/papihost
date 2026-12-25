import { NextResponse } from 'next/server';
import { buildDefaultRegistryFeed } from '@/lib/server/pluginSigning';

export const runtime = 'nodejs';

/**
 * Serves the built-in `papihost.plugin_registry/v1` static JSON catalog
 * backed by the 4 bundled example PHP plugins and their real SHA-256 digests.
 */
export async function GET() {
  const feed = await buildDefaultRegistryFeed();
  return NextResponse.json(feed, {
    status: 200,
    headers: {
      'Cache-Control': 'public, max-age=60',
    },
  });
}
