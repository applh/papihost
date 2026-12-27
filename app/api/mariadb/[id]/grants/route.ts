import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  isValidHostId,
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
  getMariaDbProfileDecrypted,
  listMariaDbOverview,
  upsertMariaDbGrant,
} from '@/lib/server/mariadbStore';
import { callPhpAgent } from '@/lib/server/phpClient';

export const runtime = 'nodejs';

const DB_ID_REGEX = /^mdb_[a-f0-9]{12}$/;
const GRANT_ID_REGEX = /^mbg_[a-f0-9]{12}$/;

const UpsertGrantSchema = z.object({
  hostId: z.string().min(3).max(64).optional(),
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
  hostId: z.string().min(3).max(64).optional(),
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

  const { hostId, ...grantInput } = parsed.data;
  if (hostId && !isValidHostId(hostId)) {
    return jsonError('Invalid target PHP host ID.', 400);
  }

  const saved = upsertMariaDbGrant({
    databaseId: id,
    ...grantInput,
  });
  if (!saved.ok) {
    return jsonError(saved.error, saved.status ?? 400);
  }

  let syncedToHost = false;
  let syncWarning: string | undefined;

  if (hostId) {
    const grantPayload = {
      database_alias: saved.grant.databaseAlias,
      target_type: saved.grant.targetType,
      target_id: saved.grant.targetId,
      permission: saved.grant.permission,
      allow_ddl: saved.grant.allowDdl,
      table_prefix: saved.grant.tablePrefix,
      max_rows: saved.grant.maxRows,
      enabled: saved.grant.enabled,
      notes: saved.grant.notes,
    };

    let syncRes = await callPhpAgent(hostId, 'db.mariadb.grants.set', grantPayload, 'console-admin');
    if (!syncRes.ok && /not registered|not found/i.test(syncRes.error || '')) {
      try {
        const decrypted = getMariaDbProfileDecrypted(id);
        if (decrypted) {
          const upsertRes = await callPhpAgent(
            hostId,
            'db.mariadb.upsert',
            {
              alias: decrypted.alias,
              label: decrypted.label,
              provider: decrypted.provider,
              host: decrypted.host,
              port: decrypted.port,
              socket: decrypted.socket,
              database: decrypted.database,
              username: decrypted.username,
              password: decrypted.password,
              charset: decrypted.charset,
              tls_mode: decrypted.tlsMode,
              allow_writes: decrypted.allowWrites,
              max_connections: decrypted.maxConnections,
              notes: decrypted.notes,
            },
            'console-admin'
          );
          if (upsertRes.ok) {
            syncRes = await callPhpAgent(
              hostId,
              'db.mariadb.grants.set',
              grantPayload,
              'console-admin'
            );
          }
        }
      } catch (err) {
        syncWarning =
          err instanceof Error ? err.message : 'Saved locally, but could not auto-sync profile.';
      }
    }

    if (syncRes.ok) {
      syncedToHost = true;
    } else if (!syncWarning) {
      syncWarning =
        syncRes.error || 'Saved in control plane, but remote PHP host did not accept grant sync.';
    }
  }

  recordActivity({
    actor: 'console-admin',
    hostId,
    action: saved.created ? 'mariadb.grant.create' : 'mariadb.grant.update',
    status: 'ok',
    detail: `${saved.grant.enabled ? 'Granted' : 'Paused'} ${saved.grant.permission} on "${saved.grant.databaseAlias}" for ${saved.grant.targetType}:${saved.grant.targetId}${syncedToHost ? ' (synced to PHP host)' : ''}`,
  });

  return NextResponse.json({
    ok: true,
    grant: saved.grant,
    created: saved.created,
    syncedToHost,
    syncWarning,
    ...listMariaDbOverview(),
  });
});

export const DELETE = withAdminRoute<RouteContext<{ id: string }>>(async (req, context) => {
  const { id } = await context.params;
  if (!DB_ID_REGEX.test(id)) {
    return jsonError('Invalid MariaDB profile ID.', 400);
  }

  const queryGrantId = req.nextUrl.searchParams.get('grantId')?.trim() || '';
  const queryHostId = req.nextUrl.searchParams.get('hostId')?.trim() || '';

  let grantId = queryGrantId;
  let hostId: string | undefined = queryHostId || undefined;

  if (!grantId) {
    const parsed = await parseValidatedJson(req, DeleteGrantSchema, {
      fallbackValidationMessage: 'Provide a valid grantId to revoke.',
    });
    if (!parsed.ok) return parsed.response;
    grantId = parsed.data.grantId;
    hostId = parsed.data.hostId ?? hostId;
  } else if (!GRANT_ID_REGEX.test(grantId)) {
    return jsonError('Invalid grant ID.', 400);
  }

  if (hostId && !isValidHostId(hostId)) {
    return jsonError('Invalid target PHP host ID.', 400);
  }

  const existingGrant = listMariaDbOverview().grants.find(
    (g) => g.id === grantId && g.databaseId === id
  );

  const removed = deleteMariaDbGrant(id, grantId);
  if (!removed) {
    return jsonError('MariaDB access grant not found.', 404);
  }

  let syncedToHost = false;
  let syncWarning: string | undefined;

  if (hostId && existingGrant) {
    const revokeRes = await callPhpAgent(
      hostId,
      'db.mariadb.grants.revoke',
      {
        database_alias: existingGrant.databaseAlias,
        target_type: existingGrant.targetType,
        target_id: existingGrant.targetId,
      },
      'console-admin'
    );
    if (revokeRes.ok) {
      syncedToHost = true;
    } else {
      syncWarning =
        revokeRes.error || 'Revoked locally, but could not push revocation to remote PHP host.';
    }
  }

  recordActivity({
    actor: 'console-admin',
    hostId,
    action: 'mariadb.grant.revoke',
    status: 'ok',
    detail: `Revoked MariaDB grant ${grantId} from database ${id}${syncedToHost ? ' (synced to PHP host)' : ''}`,
  });

  return NextResponse.json({
    ok: true,
    syncedToHost,
    syncWarning,
    ...listMariaDbOverview(),
  });
});
