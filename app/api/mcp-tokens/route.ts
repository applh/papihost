import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  jsonError,
  parseValidatedJson,
  withAdminRoute,
} from '@/lib/server/apiMiddleware';
import { recordActivity } from '@/lib/server/hosts';
import {
  createMcpToken,
  getAuthStatus,
  listMcpTokens,
  revokeMcpToken,
} from '@/lib/server/security';

export const runtime = 'nodejs';

const TokenScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('admin') }),
  z.object({
    kind: z.literal('member'),
    hostId: z.string().regex(/^[a-zA-Z0-9_-]{3,64}$/, 'Invalid host ID for member scope.'),
    memberId: z
      .string()
      .regex(/^[a-z0-9][a-z0-9_-]{1,47}$/, 'Member ID must be 2-48 lowercase alphanumeric/hyphen/underscore chars.'),
    allowEmail: z.boolean().optional().default(false),
  }),
]);

const TokenPolicySchema = z
  .object({
    capabilities: z.array(z.string().min(1).max(40)).max(32).optional(),
    allowed_dbs: z.array(z.string().min(1).max(48)).max(64).optional(),
    allowed_vfs_prefixes: z.array(z.string().min(1).max(160)).max(64).optional(),
    allowed_kv_prefixes: z.array(z.string().min(1).max(120)).max(64).optional(),
    email_daily_cap: z.number().int().min(0).max(10000).optional(),
    read_only: z.boolean().optional(),
    expires_at: z.string().max(64).optional(),
  })
  .optional();

const CreateTokenSchema = z.object({
  label: z.string().trim().min(2, 'Token label must be at least 2 characters.').max(64),
  scope: TokenScopeSchema.optional(),
  policy: TokenPolicySchema,
});

export const GET = withAdminRoute(() => {
  const status = getAuthStatus();
  return NextResponse.json({
    ok: true,
    envTokenActive: status.envMcpTokenConfigured,
    tokens: listMcpTokens(),
  });
});

export const POST = withAdminRoute(async (req) => {
  const parsed = await parseValidatedJson(req, CreateTokenSchema, {
    invalidJsonMessage: 'Invalid request body.',
    fallbackValidationMessage: 'Provide a label (2-64 chars) and valid scope/policy.',
  });
  if (!parsed.ok) return parsed.response;

  const rawExpires = parsed.data.policy?.expires_at?.trim();
  if (rawExpires) {
    const expMs = Date.parse(rawExpires);
    if (!Number.isFinite(expMs)) {
      return jsonError('Invalid policy.expires_at timestamp. Use a valid ISO-8601 date.', 400);
    }
    if (expMs <= Date.now()) {
      return jsonError('Token expiration date must be in the future.', 400);
    }
  }

  const created = createMcpToken(parsed.data.label, parsed.data.scope, parsed.data.policy);
  const scopeNote =
    created.scope.kind === 'member'
      ? ` [member:${created.scope.memberId}@${created.scope.hostId}${created.scope.allowEmail ? '+email' : ''}]`
      : ' [admin]';
  const policyNote = created.policy ? ' [scoped-policy]' : '';

  recordActivity({
    actor: 'console-admin',
    action: 'mcp.token.create',
    status: 'ok',
    detail: `Issued MCP token "${created.label}" (${created.prefix})${scopeNote}${policyNote}`,
  });

  return NextResponse.json({ ok: true, token: created }, { status: 201 });
});

export const DELETE = withAdminRoute((req) => {
  const id = req.nextUrl.searchParams.get('id') || '';
  if (!/^tok_[a-f0-9]{12}$/.test(id)) {
    return jsonError('Invalid token ID.', 400);
  }

  const revoked = revokeMcpToken(id);
  if (!revoked) {
    return jsonError('Token not found.', 404);
  }

  recordActivity({
    actor: 'console-admin',
    action: 'mcp.token.revoke',
    status: 'ok',
    detail: `Revoked MCP token ${id}`,
  });

  return NextResponse.json({ ok: true });
});
