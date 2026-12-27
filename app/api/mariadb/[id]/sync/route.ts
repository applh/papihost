import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  isValidHostId,
  jsonError,
  parseValidatedJson,
  withAdminRoute,
  type RouteContext,
} from '@/lib/server/apiMiddleware';
import {
  getMariaDbProfileDecrypted,
  listMariaDbOverview,
  updateMariaDbTestStatus,
} from '@/lib/server/mariadbStore';
import { callPhpAgent } from '@/lib/server/phpClient';

export const runtime = 'nodejs';

const DB_ID_REGEX = /^mdb_[a-f0-9]{12}$/;

const SyncRequestSchema = z.object({
  hostId: z.string().min(3).max(64),
  mode: z.enum(['sync', 'test', 'sync_and_test']).optional().default('sync_and_test'),
});

export const POST = withAdminRoute<RouteContext<{ id: string }>>(async (req, context) => {
  const { id } = await context.params;
  if (!DB_ID_REGEX.test(id)) {
    return jsonError('Invalid MariaDB profile ID.', 400);
  }

  const parsed = await parseValidatedJson(req, SyncRequestSchema, {
    fallbackValidationMessage: 'Provide a valid hostId to sync or test MariaDB.',
  });
  if (!parsed.ok) return parsed.response;

  if (!isValidHostId(parsed.data.hostId)) {
    return jsonError('Invalid target PHP host ID.', 400);
  }

  let profile;
  try {
    profile = getMariaDbProfileDecrypted(id);
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : 'Unable to decrypt credentials.', 400);
  }

  if (!profile) {
    return jsonError('MariaDB profile not found.', 404);
  }

  const overview = listMariaDbOverview();
  const profileGrants = overview.grants.filter((g) => g.databaseId === id);

  let syncedGrants = 0;

  if (parsed.data.mode === 'sync' || parsed.data.mode === 'sync_and_test') {
    const upsertRes = await callPhpAgent(
      parsed.data.hostId,
      'db.mariadb.upsert',
      {
        alias: profile.alias,
        label: profile.label,
        provider: profile.provider,
        host: profile.host,
        port: profile.port,
        socket: profile.socket,
        database: profile.database,
        username: profile.username,
        password: profile.password,
        charset: profile.charset,
        tls_mode: profile.tlsMode,
        allow_writes: profile.allowWrites,
        max_connections: profile.maxConnections,
        notes: profile.notes,
      },
      'console-admin'
    );

    if (!upsertRes.ok) {
      updateMariaDbTestStatus(id, {
        status: 'error',
        message: upsertRes.error || 'Failed to push MariaDB profile to remote PHP host.',
      });
      return NextResponse.json(
        {
          ok: false,
          error:
            upsertRes.error ||
            'Remote PHP host rejected db.mariadb.upsert. Upgrade php-src on the host first.',
          ...listMariaDbOverview(),
        },
        { status: 422 }
      );
    }

    for (const grant of profileGrants) {
      const grantRes = await callPhpAgent(
        parsed.data.hostId,
        'db.mariadb.grants.set',
        {
          database_alias: profile.alias,
          target_type: grant.targetType,
          target_id: grant.targetId,
          permission: grant.permission,
          allow_ddl: grant.allowDdl,
          table_prefix: grant.tablePrefix,
          max_rows: grant.maxRows,
          enabled: grant.enabled,
          notes: grant.notes,
        },
        'console-admin'
      );
      if (grantRes.ok) {
        syncedGrants++;
      }
    }
  }

  let testResult: Record<string, unknown> | null = null;
  if (parsed.data.mode === 'test' || parsed.data.mode === 'sync_and_test') {
    const testRes = await callPhpAgent(
      parsed.data.hostId,
      'db.mariadb.test',
      { alias: profile.alias },
      'console-admin'
    );
    if (!testRes.ok) {
      updateMariaDbTestStatus(id, {
        status: 'error',
        message: testRes.error || 'MariaDB connection test failed on PHP host.',
      });
      return NextResponse.json(
        {
          ok: false,
          error: testRes.error || 'MariaDB connection test failed.',
          syncedGrants,
          ...listMariaDbOverview(),
        },
        { status: 422 }
      );
    }
    testResult = (testRes.data as Record<string, unknown>) || null;
    const serverVersion =
      typeof testResult?.server_version === 'string' ? testResult.server_version : undefined;
    updateMariaDbTestStatus(id, {
      status: 'ok',
      message: serverVersion
        ? `Connected to ${serverVersion} (${String(testResult?.latency_ms ?? 0)} ms)`
        : 'Connection verified on PHP host.',
      serverVersion,
    });
  } else {
    updateMariaDbTestStatus(id, {
      status: profile.lastTestStatus,
      message: `Synced profile and ${syncedGrants} grant(s) to PHP host.`,
    });
  }

  return NextResponse.json({
    ok: true,
    syncedGrants,
    testResult,
    ...listMariaDbOverview(),
  });
});
