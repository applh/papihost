import { NextResponse } from 'next/server';
import { z } from 'zod';
import { parseValidatedJson, withAdminRoute } from '@/lib/server/apiMiddleware';
import { resolveSeoConfig, writeSeoRuntimeOverride } from '@/lib/server/seoConfig';

export const runtime = 'nodejs';

const UpdateSeoSwitchSchema = z.object({
  enabled: z.boolean().nullable(),
});

export const GET = withAdminRoute(() =>
  NextResponse.json(
    {
      ok: true,
      seo: resolveSeoConfig(),
    },
    { headers: { 'Cache-Control': 'no-store' } }
  )
);

export const POST = withAdminRoute(async (req) => {
  const parsed = await parseValidatedJson(req, UpdateSeoSwitchSchema, {
    invalidJsonMessage: 'Invalid JSON payload.',
    fallbackValidationMessage: 'Expected { "enabled": true | false | null }.',
  });
  if (!parsed.ok) return parsed.response;

  writeSeoRuntimeOverride(parsed.data.enabled);
  return NextResponse.json(
    {
      ok: true,
      seo: resolveSeoConfig(),
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
});
