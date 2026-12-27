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
  MARIADB_DEFAULT_MAX_ROWS,
  MARIADB_MAX_ROWS_LIMIT,
} from '@/lib/mariadbCatalog';
import {
  deleteMariaDbGrant,
  listMariaDbOverview,
  upsertMariaDbGrant,
} from '@/lib/server/mariadbStore';

export const runtime = 'nodejs';

const DB_ID_REGEX = /^mdb_[a-f0-9]{12}$/;
const GRANT_ID_REGEX = /^mbg_[a-f0-9]{12}$/;

const UpsertGrantSchema = z.object({
  targetType: z.enum(['site', 'workspace']),
  targetId: z.string().min(2).max(128),
  permission: z.enum(['read_only', 'read_write']).optional().default('read_only'),
  allowDdl: z.boolean().optional().default(false),
  tablePrefix: z.string().max(32).optional().default(''),
  maxRows: z.coerce
    .number()
    .int()
    .min(1)
    .max(MARIADB_MAX_ROWS_LIMIT)
    .optional()
    .default(MARIADB_DEFAULT_MAX_ROWS),
  enabled: z.boolean().optional().default(true),
  notes: z.string().max(300).optional().default(''),
});

const DeleteGrantSchema = z.object({
  grantId: z.string().regex(GRANT_ID_REGEX, 'Invalid grant ID.'),
});

export const POST = withAdminRoute<RouteContext<{ id: string }>>(async (req, context) => {
  const { id } = await context.params;
  if (!DB_ID_REGEX.test(id)) {
    return jsonError('Invalid MariaDB profile ID.', 400);
  }

  const parsed = await parseValidatedJson(req, UpsertGrantSchema, {
    fallbackValidationMessage: 'Invalid MariaDB access grant payload.',
  });
  if (!parsed.ok) return parsed.response;

  const saved = upsertMariaDbGrant({
    databaseId: id,
    ...parsed.data,
  });
  if (!saved.ok) {
    return jsonError(saved.error, saved.status ?? 400);
  }

  recordActivity({
    actor: 'console-admin',
    action: saved.created ? 'mariadb.grant.create' : 'mariadb.grant.update',
    status: 'ok',
    detail: `${saved.grant.enabled ? 'Granted' : 'Paused'} ${saved.grant.permission} on "${saved.grant.databaseAlias}" for ${saved.grant.targetType}:${saved.grant.targetId}`,
  });

  return NextResponse.json({
    ok: true,
    grant: saved.grant,
    created: saved.created,
    ...listMariaDbOverview(),
  });
});

export const DELETE = withAdminRoute<RouteContext<{ id: string }>>(async (req, context) => {
  const { id } = await context.params;
  if (!DB_ID_REGEX.test(id)) {
    return jsonError('Invalid MariaDB profile ID.', 400);
  }

  const parsed = await parseValidatedJson(req, DeleteGrantSchema, {
    fallbackValidationMessage: 'Provide a valid grantId to revoke.',
  });
  if (!parsed.ok) return parsed.response;

  const removed = deleteMariaDbGrant(id, parsed.data.grantId);
  if (!removed) {
    return jsonError('MariaDB access grant not found.', 404);
  }

  recordActivity({
    actor: 'console-admin',
    action: 'mariadb.grant.revoke',
    status: 'ok',
    detail: `Revoked MariaDB grant ${parsed.data.grantId} from database ${id}`,
  });

  return NextResponse.json({
    ok: true,
    ...listMariaDbOverview(),
  });
});
