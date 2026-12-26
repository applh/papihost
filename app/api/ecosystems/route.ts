import { NextResponse } from 'next/server';
import { ECOSYSTEM_SHOWCASES } from '@/lib/ecosystemShowcases';
import { getExamplePluginById } from '@/lib/examplePlugins';

export const runtime = 'nodejs';

export async function GET() {
  const ecosystems = ECOSYSTEM_SHOWCASES.map((stack) => {
    const siteApp = stack.siteAppSlug ? getExamplePluginById(stack.siteAppSlug) : null;
    return {
      ...stack,
      siteApp: siteApp
        ? {
            id: siteApp.id,
            slug: siteApp.slug,
            name: siteApp.name,
            version: siteApp.version,
            zipUrl: `/api/plugins/examples/${encodeURIComponent(siteApp.id)}/zip`,
            fileCount: Object.keys(siteApp.files).length,
            mountPrefix: siteApp.manifest.site?.mount_prefix ?? '/api',
            cacheHtml: Boolean(siteApp.manifest.site?.cache_html),
            spaFallback: Boolean(siteApp.manifest.site?.spa_fallback),
            dynamicFallback: Boolean(siteApp.manifest.site?.dynamic_fallback),
            safeModeStaticFallback: Boolean(siteApp.manifest.site?.safe_mode_static_fallback),
          }
        : null,
      companionPlugins: stack.companionPlugins.map((cp) => {
        const plugin = getExamplePluginById(cp.slug);
        return {
          ...cp,
          name: plugin?.name ?? cp.slug,
          version: plugin?.version ?? '1.0.0',
          category: plugin?.category ?? 'plugin',
          zipUrl: `/api/plugins/examples/${encodeURIComponent(cp.slug)}/zip`,
        };
      }),
    };
  });

  return NextResponse.json(
    {
      ok: true,
      count: ecosystems.length,
      ecosystems,
    },
    {
      status: 200,
      headers: {
        'Cache-Control': 'public, max-age=60',
      },
    }
  );
}
