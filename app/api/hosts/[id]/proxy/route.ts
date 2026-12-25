import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  isValidHostId,
  jsonError,
  parseValidatedJson,
  withAdminRoute,
  type RouteContext,
} from '@/lib/server/apiMiddleware';
import { ALLOWED_PHP_ACTIONS, callPhpAgent } from '@/lib/server/phpClient';

export const runtime = 'nodejs';

const ProxySchema = z.object({
  action: z.string().min(1).max(64),
  payload: z.record(z.string(), z.unknown()).optional().default({}),
});

export const POST = withAdminRoute<RouteContext<{ id: string }>>(async (req, context) => {
  const { id } = await context.params;
  if (!isValidHostId(id)) {
    return jsonError('Invalid host ID.', 400);
  }

  const parsed = await parseValidatedJson(req, ProxySchema, {
    fallbackValidationMessage: 'Invalid proxy payload.',
  });
  if (!parsed.ok) return parsed.response;

  if (!ALLOWED_PHP_ACTIONS.has(parsed.data.action)) {
    return jsonError(`Unsupported action: ${parsed.data.action}`, 400);
  }

  try {
    const result = await callPhpAgent(id, parsed.data.action, parsed.data.payload, 'console-admin');
    return NextResponse.json(result, { status: result.ok ? 200 : Math.max(400, result.httpStatus) });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : 'Proxy call failed.', 400);
  }
});
