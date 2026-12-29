import { NextResponse } from 'next/server';
import { z } from 'zod';
import { jsonError, parseValidatedJson, withAdminRoute } from '@/lib/server/apiMiddleware';
import { configureHubStorage, getHubStorageStatus } from '@/lib/server/agentHubStore';
import { recordActivity } from '@/lib/server/hosts';
import { listMariaDbOverview } from '@/lib/server/mariadbStore';
import { callPhpAgent } from '@/lib/server/phpClient';

export const runtime = 'nodejs';

const ConfigureStorageSchema = z.object({
  hostId: z.string().max(64).optional(),
  driver: z.enum(['sqlite', 'mariadb']),
  mariadb_alias: z.string().max(48).nullable().optional(),
  table_prefix: z.string().max(24).nullable().optional(),
  require_approval: z.boolean().optional(),
  allow_collaborative_edits: z.boolean().optional(),
  migrate_from_sqlite: z.boolean().optional(),
  dry_run: z.boolean().optional(),
});

export const GET = withAdminRoute(async (req) => {
  const hostId = req.nextUrl.searchParams.get('hostId')?.trim() || undefined;
  const mariaDb = listMariaDbOverview({ hostId });
  const availableMariaDbAliases = mariaDb.databases.map((db) => ({
    alias: db.alias,
    label: db.label,
    database: db.database,
    allowWrites: db.allowWrites,
    host: db.host,
    port: db.port,
  }));

  if (hostId) {
    const res = await callPhpAgent(hostId, 'hub.storage.status', {}, 'console-admin');
    if (!res.ok) return jsonError(res.error || 'Failed to read hub storage status.', res.httpStatus || 502);
    return NextResponse.json({
      ok: true,
      source: 'php_host',
      storage: res.data,
      availableMariaDbAliases,
    });
  }

  return NextResponse.json({
    ok: true,
    source: 'control_plane',
    storage: getHubStorageStatus(),
    availableMariaDbAliases,
  });
});

export const POST = withAdminRoute(async (req) => {
  const parsed = await parseValidatedJson(req, ConfigureStorageSchema, {
    fallbackValidationMessage: 'Invalid Agent Hub storage configuration payload.',
  });
  if (!parsed.ok) return parsed.response;

  const { hostId, ...payload } = parsed.data;
  if (hostId) {
    const res = await callPhpAgent(hostId, 'hub.storage.configure', payload, 'console-admin');
    if (!res.ok) return jsonError(res.error || 'Failed to configure hub storage.', res.httpStatus || 400);
    recordActivity({
      actor: 'console-admin',
      hostId,
      action: 'hub.storage.configure',
      status: 'ok',
      detail: `Configured Agent Hub storage on ${hostId}: driver=${payload.driver}${payload.mariadb_alias ? ` (${payload.mariadb_alias})` : ''}`,
    });
    return NextResponse.json({ ok: true, ...(res.data as Record<string, unknown>) });
  }

  try {
    const result = configureHubStorage(payload, 'console-admin');
    recordActivity({
      actor: 'console-admin',
      action: 'hub.storage.configure',
      status: 'ok',
      detail: `Configured Agent Hub storage: driver=${payload.driver}${payload.mariadb_alias ? ` (${payload.mariadb_alias})` : ''}${payload.dry_run ? ' [dry_run]' : ''}`,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : 'Failed to configure hub storage.', 400);
  }
});
