import { NextResponse } from 'next/server';
import { z } from 'zod';
import { runAgentSelfUpgrade } from '@/lib/server/agentUpgrade';
import {
  isValidHostId,
  jsonError,
  parseValidatedJson,
  withAdminRoute,
  type RouteContext,
} from '@/lib/server/apiMiddleware';

export const runtime = 'nodejs';

const UpgradeAgentSchema = z
  .object({
    dry_run: z.boolean().optional().default(false),
    clear_opcache: z.boolean().optional().default(true),
    step: z.enum(['auto', 'bootstrap', 'full']).optional().default('auto'),
  })
  .optional()
  .default({ dry_run: false, clear_opcache: true, step: 'auto' });

export const POST = withAdminRoute<RouteContext<{ id: string }>>(async (req, context) => {
  const { id } = await context.params;
  if (!isValidHostId(id)) {
    return jsonError('Invalid host ID.', 400);
  }

  const parsed = await parseValidatedJson(req, UpgradeAgentSchema, {
    allowEmpty: true,
    fallbackValidationMessage: 'Invalid upgrade payload.',
  });
  if (!parsed.ok) return parsed.response;

  try {
    // Always source agent files strictly from the trusted server-side php-src bundle
    const result = await runAgentSelfUpgrade(
      id,
      {
        dryRun: parsed.data.dry_run,
        clearOpcache: parsed.data.clear_opcache,
        step: parsed.data.step,
      },
      'console-admin'
    );

    return NextResponse.json(result, { status: result.ok ? 200 : Math.max(400, result.httpStatus) });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : 'Agent upgrade failed.', 400);
  }
});
