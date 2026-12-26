import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  jsonError,
  parseValidatedJson,
  withAdminRoute,
  type RouteContext,
} from '@/lib/server/apiMiddleware';
import { recordActivity } from '@/lib/server/hosts';
import {
  deleteMariaDbProfile,
  listMariaDbOverview,
  updateMariaDbProfile,
} from '@/lib/server/mariadbStore';

export const runtime = 'nodejs';

const ID_REGEX = /^mdb_[a-f0-9]{12}$/;

const UpdateMariaDbSchema = z.object({
  alias: z.string().min(2).max(48).optional(),
  label: z.string().min(2).max(80).optional(),
  hostId: z.string().max(64).optional(),
  provider: z.string().max(64).optional(),
  host: z.string().max(253).optional(),
  port: z.coerce.number().int().min(1).max(65535).optional(),
  socket: z.string().max(255).optional(),
  database: z.string().min(1).max(64).optional(),
  username: z.string().min(1).max(64).optional(),
  password: z.string().max(512).optional(),
  charset: z.enum(['utf8mb4', 'utf8mb3', 'latin1']).optional(),
  tlsMode: z.enum(['disabled', 'preferred', 'required']).optional(),
  allowWrites: z.boolean().optional(),
  maxConnections: z.coerce.number().int().min(1).max(500).optional(),
  notes: z.string().max(400).optional(),
});

export const PATCH = withAdminRoute<RouteContext<{ id: string }>>(async (req, context) => {
  const { id } = await context.params;
  if (!ID_REGEX.test(id)) {
    return jsonError('Invalid MariaDB profile ID.', 400);
  }

  const parsed = await parseValidatedJson(req, UpdateMariaDbSchema, {
    fallbackValidationMessage: 'Invalid MariaDB update payload.',
  });
  if (!parsed.ok) return parsed.response;

  const updated = updateMariaDbProfile(id, parsed.data);
  if (!updated.ok) {
    return jsonError(updated.error, updated.status ?? 400);
  }

  recordActivity({
    actor: 'console-admin',
    hostId: updated.database.hostId || undefined,
    action: 'mariadb.profile.update',
    status: 'ok',
    detail: `Updated MariaDB alias "${updated.database.alias}"${parsed.data.password ? ' (password rotated)' : ''}`,
  });

  return NextResponse.json({
    ok: true,
    database: updated.database,
    ...listMariaDbOverview(),
  });
});

export const DELETE = withAdminRoute<RouteContext<{ id: string }>>(async (_req, context) => {
  const { id } = await context.params;
  if (!ID_REGEX.test(id)) {
    return jsonError('Invalid MariaDB profile ID.', 400);
  }

  const deleted = deleteMariaDbProfile(id);
  if (!deleted.ok) {
    return jsonError(deleted.error, 404);
  }

  recordActivity({
    actor: 'console-admin',
    action: 'mariadb.profile.delete',
    status: 'ok',
    detail: `Removed MariaDB profile ${id} and ${deleted.removedGrants} bound grant(s)`,
  });

  return NextResponse.json({
    ok: true,
    removedGrants: deleted.removedGrants,
    ...listMariaDbOverview(),
  });
});
