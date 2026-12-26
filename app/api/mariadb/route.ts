import { NextResponse } from 'next/server';
import { z } from 'zod';
import { jsonError, parseValidatedJson, withAdminRoute } from '@/lib/server/apiMiddleware';
import { recordActivity } from '@/lib/server/hosts';
import { createMariaDbProfile, listMariaDbOverview } from '@/lib/server/mariadbStore';

export const runtime = 'nodejs';

const CreateMariaDbSchema = z.object({
  alias: z.string().min(2).max(48),
  label: z.string().min(2).max(80),
  hostId: z.string().max(64).optional(),
  provider: z.string().max(64).optional(),
  host: z.string().max(253).optional().default('localhost'),
  port: z.coerce.number().int().min(1).max(65535).optional().default(3306),
  socket: z.string().max(255).optional().default(''),
  database: z.string().min(1).max(64),
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(512),
  charset: z.enum(['utf8mb4', 'utf8mb3', 'latin1']).optional().default('utf8mb4'),
  tlsMode: z.enum(['disabled', 'preferred', 'required']).optional().default('preferred'),
  allowWrites: z.boolean().optional().default(false),
  maxConnections: z.coerce.number().int().min(1).max(500).optional().default(15),
  notes: z.string().max(400).optional().default(''),
});

export const GET = withAdminRoute(async (req) => {
  const hostId = req.nextUrl.searchParams.get('hostId')?.trim() || undefined;
  const overview = listMariaDbOverview({ hostId });
  return NextResponse.json({
    ok: true,
    ...overview,
  });
});

export const POST = withAdminRoute(async (req) => {
  const parsed = await parseValidatedJson(req, CreateMariaDbSchema, {
    fallbackValidationMessage: 'Invalid MariaDB credential payload.',
  });
  if (!parsed.ok) return parsed.response;

  const created = createMariaDbProfile(parsed.data);
  if (!created.ok) {
    return jsonError(created.error, 400);
  }

  recordActivity({
    actor: 'console-admin',
    hostId: created.database.hostId || undefined,
    action: 'mariadb.profile.create',
    status: 'ok',
    detail: `Registered MariaDB alias "${created.database.alias}" (${created.database.host}:${created.database.port}/${created.database.database})`,
  });

  return NextResponse.json(
    {
      ok: true,
      database: created.database,
      ...listMariaDbOverview({ hostId: parsed.data.hostId || undefined }),
    },
    { status: 201 }
  );
});
