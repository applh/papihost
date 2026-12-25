import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  isValidHostId,
  jsonError,
  parseValidatedJson,
  withAdminRoute,
  type RouteContext,
} from '@/lib/server/apiMiddleware';
import { deleteHost, recordActivity, updateHostStatus } from '@/lib/server/hosts';

export const runtime = 'nodejs';

const PatchHostSchema = z.object({
  readOnly: z.boolean(),
});

export const PATCH = withAdminRoute<RouteContext<{ id: string }>>(async (req, context) => {
  const { id } = await context.params;
  if (!isValidHostId(id)) {
    return jsonError('Invalid host ID.', 400);
  }

  const parsed = await parseValidatedJson(req, PatchHostSchema, {
    invalidJsonMessage: 'Invalid request body.',
    fallbackValidationMessage: 'Invalid update payload.',
  });
  if (!parsed.ok) return parsed.response;

  updateHostStatus(id, {
    lastStatus: 'unverified',
    readOnly: parsed.data.readOnly,
  });
  recordActivity({
    actor: 'console-admin',
    hostId: id,
    action: 'host.update',
    status: 'ok',
    detail: `Set readOnly=${parsed.data.readOnly}`,
  });

  return NextResponse.json({ ok: true });
});

export const DELETE = withAdminRoute<RouteContext<{ id: string }>>(async (_req, context) => {
  const { id } = await context.params;
  if (!isValidHostId(id)) {
    return jsonError('Invalid host ID.', 400);
  }

  const removed = deleteHost(id);
  if (!removed) {
    return jsonError('Host not found or managed via environment variables.', 404);
  }

  recordActivity({
    actor: 'console-admin',
    hostId: id,
    action: 'host.delete',
    status: 'ok',
    detail: 'Removed host from registry',
  });

  return NextResponse.json({ ok: true });
});
