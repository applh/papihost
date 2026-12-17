import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  createHost,
  listActivity,
  listPublicHosts,
  recordActivity,
} from '@/lib/server/hosts';
import { requireAdminSession, validateOutboundTargetUrl } from '@/lib/server/security';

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

export async function GET(req: NextRequest) {
  if (!requireAdminSession(req)) {
    return NextResponse.json({ ok: false, error: 'Authentication required.' }, { status: 401 });
  }

  return NextResponse.json({
    ok: true,
    hosts: listPublicHosts(),
    activity: listActivity(),
  });
}

export async function POST(req: NextRequest) {
  if (!requireAdminSession(req)) {
    return NextResponse.json({ ok: false, error: 'Authentication required.' }, { status: 401 });
  }

  try {
    const body = await req.json();
    const parsed = CreateHostSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: parsed.error.issues[0]?.message || 'Invalid host payload.' },
        { status: 400 }
      );
    }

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
    const message = err instanceof Error ? err.message : 'Unable to register host.';
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}
