import { NextResponse } from 'next/server';
import { z } from 'zod';
import { jsonError, parseValidatedJson, withAdminRoute } from '@/lib/server/apiMiddleware';
import {
  commentOnHubFeature,
  createHubFeature,
  getHubFeature,
  searchHubFeatures,
  triageHubFeature,
  voteHubFeature,
} from '@/lib/server/agentHubStore';
import { recordActivity } from '@/lib/server/hosts';
import { callPhpAgent } from '@/lib/server/phpClient';

export const runtime = 'nodejs';

const CreateFeatureSchema = z.object({
  hostId: z.string().max(64).optional(),
  title: z.string().min(6).max(140),
  problem_statement: z.string().min(15).max(32768),
  proposed_solution: z.string().max(32768).optional(),
  target_area: z.string().max(32).optional(),
  priority: z.enum(['low', 'medium', 'high', 'blocker']).optional(),
  use_case_project: z.string().max(80).optional(),
  workaround_standard_slug: z.string().max(80).nullable().optional(),
  dry_run: z.boolean().optional(),
});

const PatchFeatureSchema = z.discriminatedUnion('operation', [
  z.object({
    operation: z.literal('vote'),
    hostId: z.string().max(64).optional(),
    id: z.string().min(1).max(80),
    project_name: z.string().max(80).optional(),
    use_case_note: z.string().max(600).optional(),
    dry_run: z.boolean().optional(),
  }),
  z.object({
    operation: z.literal('comment'),
    hostId: z.string().max(64).optional(),
    id: z.string().min(1).max(80),
    body_markdown: z.string().min(3).max(8192),
    dry_run: z.boolean().optional(),
  }),
  z.object({
    operation: z.literal('triage'),
    hostId: z.string().max(64).optional(),
    id: z.string().min(1).max(80),
    status: z
      .enum(['submitted', 'triaged', 'planned', 'in_progress', 'shipped', 'declined', 'duplicate'])
      .optional(),
    priority: z.enum(['low', 'medium', 'high', 'blocker']).optional(),
    duplicate_of_id: z.string().max(80).nullable().optional(),
    workaround_standard_slug: z.string().max(80).nullable().optional(),
    admin_response: z.string().max(2000).optional(),
    shipped_in_version: z.string().max(32).nullable().optional(),
    dry_run: z.boolean().optional(),
  }),
]);

export const GET = withAdminRoute(async (req) => {
  const hostId = req.nextUrl.searchParams.get('hostId')?.trim() || undefined;
  const id = req.nextUrl.searchParams.get('id')?.trim() || undefined;

  if (id) {
    if (hostId) {
      const res = await callPhpAgent(hostId, 'hub.features.get', { id }, 'console-admin');
      if (!res.ok) return jsonError(res.error || 'Feature request not found.', res.httpStatus || 404);
      return NextResponse.json({ ok: true, ...(res.data as Record<string, unknown>) });
    }
    try {
      const data = getHubFeature(id);
      return NextResponse.json({ ok: true, ...data });
    } catch (err) {
      return jsonError(err instanceof Error ? err.message : 'Feature request not found.', 404);
    }
  }

  const query = req.nextUrl.searchParams.get('query')?.trim() || undefined;
  const status = req.nextUrl.searchParams.get('status')?.trim() || 'all';
  const targetArea = req.nextUrl.searchParams.get('target_area')?.trim() || 'all';
  const priority = req.nextUrl.searchParams.get('priority')?.trim() || 'all';
  const updatedSince = req.nextUrl.searchParams.get('updated_since')?.trim() || undefined;
  const sortBy = req.nextUrl.searchParams.get('sort_by')?.trim() || undefined;
  const compact = req.nextUrl.searchParams.get('compact') === 'true' || req.nextUrl.searchParams.get('compact') === '1';

  if (hostId) {
    const res = await callPhpAgent(
      hostId,
      'hub.features.search',
      {
        query,
        status,
        target_area: targetArea,
        priority,
        updated_since: updatedSince,
        sort_by: sortBy,
        compact,
        limit: 100,
      },
      'console-admin'
    );
    if (!res.ok) return jsonError(res.error || 'Failed to search feature requests.', res.httpStatus || 502);
    return NextResponse.json({ ok: true, ...(res.data as Record<string, unknown>) });
  }

  try {
    const data = searchHubFeatures({
      query,
      status,
      target_area: targetArea,
      priority,
      updated_since: updatedSince,
      sort_by: sortBy,
      compact,
      limit: 100,
    });
    return NextResponse.json({ ok: true, ...data });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : 'Invalid feature search filter.', 400);
  }
});

export const POST = withAdminRoute(async (req) => {
  const parsed = await parseValidatedJson(req, CreateFeatureSchema, {
    fallbackValidationMessage: 'Invalid feature request payload.',
  });
  if (!parsed.ok) return parsed.response;

  const { hostId, ...payload } = parsed.data;
  if (hostId) {
    const res = await callPhpAgent(hostId, 'hub.features.request', payload, 'console-admin');
    if (!res.ok) return jsonError(res.error || 'Failed to create feature request.', res.httpStatus || 400);
    recordActivity({
      actor: 'console-admin',
      hostId,
      action: 'hub.features.request',
      status: 'ok',
      detail: `Submitted feature request "${payload.title}" on host ${hostId}`,
    });
    return NextResponse.json({ ok: true, ...(res.data as Record<string, unknown>) }, { status: 201 });
  }

  try {
    const result = createHubFeature(payload, { tier: 'root_admin', actor: 'console-admin' });
    recordActivity({
      actor: 'console-admin',
      action: 'hub.features.request',
      status: 'ok',
      detail: `Submitted feature request "${payload.title}"`,
    });
    return NextResponse.json({ ok: true, ...result }, { status: 201 });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : 'Failed to create feature request.', 400);
  }
});

export const PATCH = withAdminRoute(async (req) => {
  const parsed = await parseValidatedJson(req, PatchFeatureSchema, {
    fallbackValidationMessage: 'Invalid feature request update payload.',
  });
  if (!parsed.ok) return parsed.response;

  const data = parsed.data;
  if (data.operation === 'vote') {
    if (data.hostId) {
      const res = await callPhpAgent(
        data.hostId,
        'hub.features.vote',
        {
          id: data.id,
          project_name: data.project_name,
          use_case_note: data.use_case_note,
          dry_run: data.dry_run,
        },
        'console-admin'
      );
      if (!res.ok) return jsonError(res.error || 'Failed to vote.', res.httpStatus || 400);
      return NextResponse.json({ ok: true, ...(res.data as Record<string, unknown>) });
    }
    try {
      const result = voteHubFeature(
        {
          id: data.id,
          project_name: data.project_name,
          use_case_note: data.use_case_note,
          dry_run: data.dry_run,
        },
        { tier: 'root_admin', actor: 'console-admin' }
      );
      return NextResponse.json({ ok: true, ...result });
    } catch (err) {
      return jsonError(err instanceof Error ? err.message : 'Failed to record vote.', 400);
    }
  }

  if (data.operation === 'comment') {
    if (data.hostId) {
      const res = await callPhpAgent(
        data.hostId,
        'hub.features.comment',
        { id: data.id, body_markdown: data.body_markdown, dry_run: data.dry_run },
        'console-admin'
      );
      if (!res.ok) return jsonError(res.error || 'Failed to add comment.', res.httpStatus || 400);
      return NextResponse.json({ ok: true, ...(res.data as Record<string, unknown>) });
    }
    try {
      const result = commentOnHubFeature(
        { id: data.id, body_markdown: data.body_markdown, dry_run: data.dry_run },
        { tier: 'root_admin', actor: 'console-admin' }
      );
      return NextResponse.json({ ok: true, ...result });
    } catch (err) {
      return jsonError(err instanceof Error ? err.message : 'Failed to add comment.', 400);
    }
  }

  if (data.hostId) {
    const res = await callPhpAgent(
      data.hostId,
      'hub.features.triage',
      {
        id: data.id,
        status: data.status,
        priority: data.priority,
        duplicate_of_id: data.duplicate_of_id,
        workaround_standard_slug: data.workaround_standard_slug,
        admin_response: data.admin_response,
        shipped_in_version: data.shipped_in_version,
        dry_run: data.dry_run,
      },
      'console-admin'
    );
    if (!res.ok) return jsonError(res.error || 'Failed to triage feature request.', res.httpStatus || 400);
    return NextResponse.json({ ok: true, ...(res.data as Record<string, unknown>) });
  }

  try {
    const result = triageHubFeature(
      {
        id: data.id,
        status: data.status,
        priority: data.priority,
        duplicate_of_id: data.duplicate_of_id,
        workaround_standard_slug: data.workaround_standard_slug,
        admin_response: data.admin_response,
        shipped_in_version: data.shipped_in_version,
        dry_run: data.dry_run,
      },
      { tier: 'root_admin', actor: 'console-admin' }
    );
    recordActivity({
      actor: 'console-admin',
      action: 'hub.features.triage',
      status: 'ok',
      detail: `Triaged feature "${data.id}" to ${data.status ?? 'updated'}`,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : 'Failed to triage feature request.', 400);
  }
});
