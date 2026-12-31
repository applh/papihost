import { NextResponse } from 'next/server';
import { z } from 'zod';
import { jsonError, parseValidatedJson, withAdminRoute } from '@/lib/server/apiMiddleware';
import {
  endorseHubStandard,
  getHubStandard,
  publishHubStandard,
  reviewHubStandard,
  reviewHubStandardsBatch,
  searchHubStandards,
} from '@/lib/server/agentHubStore';
import { recordActivity } from '@/lib/server/hosts';
import { callPhpAgent } from '@/lib/server/phpClient';

export const runtime = 'nodejs';

const PublishStandardSchema = z.object({
  hostId: z.string().max(64).optional(),
  slug: z.string().max(80).optional(),
  title: z.string().min(4).max(140),
  category: z.string().max(32).optional(),
  tags: z.union([z.array(z.string().max(32)).max(12), z.string().max(300)]).optional(),
  severity: z.enum(['must', 'should', 'tip']).optional(),
  summary: z.string().min(10).max(400),
  content_markdown: z.string().min(20).max(65536),
  examples_markdown: z.string().max(32768).optional(),
  anti_patterns_markdown: z.string().max(32768).optional(),
  author_project: z.string().max(80).optional(),
  supersedes_slug: z.string().max(80).nullable().optional(),
  min_server_version: z.string().max(32).nullable().optional(),
  max_server_version: z.string().max(32).nullable().optional(),
  visibility: z.enum(['global', 'member_only']).optional(),
  trust_level: z.enum(['community', 'verified']).optional(),
  expected_version: z.coerce.number().int().min(1).optional(),
  change_note: z.string().max(300).optional(),
  dry_run: z.boolean().optional(),
});

const PatchStandardSchema = z.discriminatedUnion('operation', [
  z.object({
    operation: z.literal('review'),
    hostId: z.string().max(64).optional(),
    slug: z.string().min(1).max(80),
    trust_level: z.enum(['verified', 'community', 'deprecated', 'archived']),
    moderation_notes: z.string().max(1000).optional(),
    supersedes_slug: z.string().max(80).nullable().optional(),
    dry_run: z.boolean().optional(),
  }),
  z.object({
    operation: z.literal('review_batch'),
    hostId: z.string().max(64).optional(),
    items: z
      .array(
        z.object({
          slug: z.string().min(1).max(80),
          trust_level: z.enum(['verified', 'community', 'deprecated', 'archived']),
          moderation_notes: z.string().max(1000).optional(),
          supersedes_slug: z.string().max(80).nullable().optional(),
        })
      )
      .min(1)
      .max(25),
    dry_run: z.boolean().optional(),
  }),
  z.object({
    operation: z.literal('endorse'),
    hostId: z.string().max(64).optional(),
    slug: z.string().min(1).max(80),
    kind: z.enum(['adopted', 'helpful']).optional().default('adopted'),
    project_name: z.string().max(80).optional(),
    note: z.string().max(400).optional(),
    dry_run: z.boolean().optional(),
  }),
]);

export const GET = withAdminRoute(async (req) => {
  const hostId = req.nextUrl.searchParams.get('hostId')?.trim() || undefined;
  const slug = req.nextUrl.searchParams.get('slug')?.trim() || undefined;

  if (slug) {
    if (hostId) {
      const res = await callPhpAgent(
        hostId,
        'hub.kb.get',
        { slug, include_revisions: true },
        'console-admin'
      );
      if (!res.ok) return jsonError(res.error || 'Standard not found.', res.httpStatus || 404);
      return NextResponse.json({ ok: true, ...(res.data as Record<string, unknown>) });
    }
    try {
      const data = getHubStandard(slug, true, { tier: 'root_admin', actor: 'console-admin' });
      return NextResponse.json({ ok: true, ...data });
    } catch (err) {
      return jsonError(err instanceof Error ? err.message : 'Standard not found.', 404);
    }
  }

  const query = req.nextUrl.searchParams.get('query')?.trim() || undefined;
  const category = req.nextUrl.searchParams.get('category')?.trim() || undefined;
  const tag = req.nextUrl.searchParams.get('tag')?.trim() || undefined;
  const trustLevel = req.nextUrl.searchParams.get('trust_level')?.trim() || 'all';
  const severity = req.nextUrl.searchParams.get('severity')?.trim() || undefined;
  const updatedSince = req.nextUrl.searchParams.get('updated_since')?.trim() || undefined;
  const sortBy = req.nextUrl.searchParams.get('sort_by')?.trim() || undefined;
  const compact = req.nextUrl.searchParams.get('compact') === 'true' || req.nextUrl.searchParams.get('compact') === '1';

  if (hostId) {
    const res = await callPhpAgent(
      hostId,
      'hub.kb.search',
      {
        query,
        category,
        tag,
        severity,
        trust_level: trustLevel,
        include_community: true,
        updated_since: updatedSince,
        sort_by: sortBy,
        compact,
        limit: 100,
      },
      'console-admin'
    );
    if (!res.ok) return jsonError(res.error || 'Failed to search standards.', res.httpStatus || 502);
    return NextResponse.json({ ok: true, ...(res.data as Record<string, unknown>) });
  }

  try {
    const data = searchHubStandards({
      query,
      category,
      tag,
      severity,
      trust_level: trustLevel,
      include_community: true,
      updated_since: updatedSince,
      sort_by: sortBy,
      compact,
      limit: 100,
    });
    return NextResponse.json({ ok: true, ...data });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : 'Invalid standards search filter.', 400);
  }
});

export const POST = withAdminRoute(async (req) => {
  const parsed = await parseValidatedJson(req, PublishStandardSchema, {
    fallbackValidationMessage: 'Invalid best-practice standard payload.',
  });
  if (!parsed.ok) return parsed.response;

  const { hostId, ...payload } = parsed.data;
  if (hostId) {
    const res = await callPhpAgent(hostId, 'hub.kb.publish', payload, 'console-admin');
    if (!res.ok) return jsonError(res.error || 'Failed to publish standard.', res.httpStatus || 400);
    recordActivity({
      actor: 'console-admin',
      hostId,
      action: 'hub.kb.publish',
      status: 'ok',
      detail: `Published standard "${payload.title}" on host ${hostId}`,
    });
    return NextResponse.json({ ok: true, ...(res.data as Record<string, unknown>) }, { status: 201 });
  }

  try {
    const result = publishHubStandard(payload, { tier: 'root_admin', actor: 'console-admin' });
    recordActivity({
      actor: 'console-admin',
      action: 'hub.kb.publish',
      status: 'ok',
      detail: `Published standard "${payload.title}" (${'mode' in result ? result.mode : 'dry_run'})`,
    });
    return NextResponse.json({ ok: true, ...result }, { status: 201 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to publish standard.';
    const status = msg.toLowerCase().includes('version conflict') ? 409 : 400;
    return jsonError(msg, status);
  }
});

export const PATCH = withAdminRoute(async (req) => {
  const parsed = await parseValidatedJson(req, PatchStandardSchema, {
    fallbackValidationMessage: 'Invalid standard update payload.',
  });
  if (!parsed.ok) return parsed.response;

  const data = parsed.data;
  if (data.operation === 'review') {
    if (data.hostId) {
      const res = await callPhpAgent(
        data.hostId,
        'hub.kb.review',
        {
          slug: data.slug,
          trust_level: data.trust_level,
          moderation_notes: data.moderation_notes,
          supersedes_slug: data.supersedes_slug,
          dry_run: data.dry_run,
        },
        'console-admin'
      );
      if (!res.ok) return jsonError(res.error || 'Failed to review standard.', res.httpStatus || 400);
      return NextResponse.json({ ok: true, ...(res.data as Record<string, unknown>) });
    }
    try {
      const result = reviewHubStandard(
        {
          slug: data.slug,
          trust_level: data.trust_level,
          moderation_notes: data.moderation_notes,
          supersedes_slug: data.supersedes_slug,
          dry_run: data.dry_run,
        },
        { tier: 'root_admin', actor: 'console-admin' }
      );
      recordActivity({
        actor: 'console-admin',
        action: 'hub.kb.review',
        status: 'ok',
        detail: `Set standard "${data.slug}" trust level to ${data.trust_level}`,
      });
      return NextResponse.json({ ok: true, ...result });
    } catch (err) {
      return jsonError(err instanceof Error ? err.message : 'Failed to review standard.', 400);
    }
  }

  if (data.operation === 'review_batch') {
    if (data.hostId) {
      const res = await callPhpAgent(
        data.hostId,
        'hub.kb.review_batch',
        {
          items: data.items,
          dry_run: data.dry_run,
        },
        'console-admin'
      );
      if (!res.ok) return jsonError(res.error || 'Failed to batch-review standards.', res.httpStatus || 400);
      if (!data.dry_run) {
        recordActivity({
          actor: 'console-admin',
          hostId: data.hostId,
          action: 'hub.kb.review_batch',
          status: 'ok',
          detail: `Batch-reviewed ${data.items.length} standard(s) on host ${data.hostId}`,
        });
      }
      return NextResponse.json({ ok: true, ...(res.data as Record<string, unknown>) });
    }
    try {
      const result = reviewHubStandardsBatch(
        {
          items: data.items,
          dry_run: data.dry_run,
        },
        { tier: 'root_admin', actor: 'console-admin' }
      );
      if (!data.dry_run) {
        recordActivity({
          actor: 'console-admin',
          action: 'hub.kb.review_batch',
          status: 'ok',
          detail: `Batch-reviewed ${result.count} standard(s) (${result.error_count} error(s))`,
        });
      }
      return NextResponse.json({ ok: true, ...result });
    } catch (err) {
      return jsonError(err instanceof Error ? err.message : 'Failed to batch-review standards.', 400);
    }
  }

  if (data.hostId) {
    const res = await callPhpAgent(
      data.hostId,
      'hub.kb.endorse',
      {
        slug: data.slug,
        kind: data.kind,
        project_name: data.project_name,
        note: data.note,
        dry_run: data.dry_run,
      },
      'console-admin'
    );
    if (!res.ok) return jsonError(res.error || 'Failed to endorse standard.', res.httpStatus || 400);
    return NextResponse.json({ ok: true, ...(res.data as Record<string, unknown>) });
  }

  try {
    const result = endorseHubStandard(
      {
        slug: data.slug,
        kind: data.kind,
        project_name: data.project_name,
        note: data.note,
        dry_run: data.dry_run,
      },
      { tier: 'root_admin', actor: 'console-admin' }
    );
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : 'Failed to endorse standard.', 400);
  }
});
