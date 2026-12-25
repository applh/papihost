import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  jsonError,
  parseValidatedJson,
  withAdminRoute,
} from '@/lib/server/apiMiddleware';
import {
  createHost,
  listActivity,
  listPublicHosts,
  recordActivity,
} from '@/lib/server/hosts';
import { validateOutboundTargetUrl } from '@/lib/server/security';

export const runtime = 'nodejs';

const CreateHostSchema = z.object({
  name: z.string().min(2).max(80),
  endpointUrl: z.string().url().max(300),
  environment: z.enum(['production', 'staging', 'development']).default('production'),
  provider: z.string().max(60).optional().default('Shared Hosting'),
  apiKey: z.string().min(8).max(200),
  hmacSecret: z.string().min(16).max(256),
  readOnly: z.boolean().optional().default(false),
});

export const GET = withAdminRoute(() =>
  NextResponse.json({
    ok: true,
    hosts: listPublicHosts(),
    activity: listActivity(),
  })
);

export const POST = withAdminRoute(async (req) => {
  const parsed = await parseValidatedJson(req, CreateHostSchema, {
    fallbackValidationMessage: 'Invalid host payload.',
  });
  if (!parsed.ok) return parsed.response;

  try {
    await validateOutboundTargetUrl(parsed.data.endpointUrl);

    const host = createHost(parsed.data);
    recordActivity({
      actor: 'console-admin',
      hostId: host.id,
      hostName: host.name,
      action: 'host.create',
      status: 'ok',
      detail: `Registered ${host.endpointUrl}`,
    });

    return NextResponse.json({ ok: true, host }, { status: 201 });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : 'Unable to register host.', 400);
  }
});
