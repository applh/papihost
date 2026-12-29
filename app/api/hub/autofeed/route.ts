import { GoogleGenAI } from '@google/genai';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { HUB_STANDARD_CATEGORIES, type HubStandardRecord } from '@/lib/agentHub';
import {
  sanitizeDistilledCandidate,
  type DistilledStandardInput,
  type NormalizedAutoFeedCandidate,
} from '@/lib/hubAutoFeed';
import { publishHubStandard, searchHubStandards } from '@/lib/server/agentHubStore';
import { isValidHostId, jsonError, parseValidatedJson } from '@/lib/server/apiMiddleware';
import { recordActivity } from '@/lib/server/hosts';
import { callPhpAgent } from '@/lib/server/phpClient';
import { verifyMcpAccess } from '@/lib/server/security';

export const runtime = 'nodejs';

const AutoFeedRequestSchema = z.object({
  projectName: z.string().trim().min(1).max(80).default('applh-project'),
  rawNotes: z.string().trim().min(15, 'Provide at least 15 characters of engineering notes or commit history.').max(20000),
  dryRun: z.boolean().optional().default(true),
  hostId: z.string().trim().max(64).optional(),
});

const DISTILL_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    should_publish: {
      type: 'boolean',
      description:
        'True only if the input contains a reusable, verified engineering lesson worth sharing across projects. False for trivial typos, routine merges, or duplicates.',
    },
    skip_reason: {
      type: 'string',
      description: 'Short explanation when should_publish is false; empty string when true.',
    },
    slug: {
      type: 'string',
      description:
        'Lowercase kebab-case slug (3-79 chars). Reuse an existing catalog slug if updating an existing standard.',
    },
    title: {
      type: 'string',
      description: 'Clear, action-oriented engineering standard title (10-120 chars).',
    },
    category: {
      type: 'string',
      enum: [...HUB_STANDARD_CATEGORIES],
      description: 'Best matching PapiHost Agent Hub category.',
    },
    severity: {
      type: 'string',
      enum: ['must', 'should', 'tip'],
      description: 'Use must for security/data-loss rules, should for strong conventions, tip for optimizations.',
    },
    tags: {
      type: 'array',
      items: { type: 'string' },
      description: '3 to 6 concise lowercase tags.',
    },
    summary: {
      type: 'string',
      description: '1-2 sentence executive summary of the rule and why it matters.',
    },
    content_markdown: {
      type: 'string',
      description: 'Actionable Markdown guidance with clear steps and rationale. Never include real secrets or private URLs.',
    },
    examples_markdown: {
      type: 'string',
      description: 'Short sanitized code or configuration snippet illustrating the correct pattern.',
    },
    anti_patterns_markdown: {
      type: 'string',
      description: 'Bullet list of concrete anti-patterns to avoid.',
    },
    change_note: {
      type: 'string',
      description: 'Short revision note describing what was added or updated.',
    },
  },
  required: [
    'should_publish',
    'skip_reason',
    'slug',
    'title',
    'category',
    'severity',
    'tags',
    'summary',
    'content_markdown',
    'examples_markdown',
    'anti_patterns_markdown',
    'change_note',
  ],
};

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

async function fetchExistingStandards(
  hostId: string | undefined,
  actor: string
): Promise<Array<Pick<HubStandardRecord, 'slug' | 'title' | 'version' | 'category' | 'summary'>>> {
  if (hostId) {
    const res = await callPhpAgent(
      hostId,
      'hub.kb.search',
      { trust_level: 'all', include_community: true, limit: 60 },
      actor
    );
    if (res.ok && res.data && typeof res.data === 'object') {
      const items = (res.data as { standards?: unknown }).standards;
      if (Array.isArray(items)) {
        return items
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .map((item) => ({
            slug: String(item.slug || ''),
            title: String(item.title || ''),
            version: Number(item.version || 1),
            category: String(item.category || 'operations') as HubStandardRecord['category'],
            summary: String(item.summary || ''),
          }))
          .filter((item) => item.slug.length > 0);
      }
    }
    return [];
  }

  const local = searchHubStandards({
    trust_level: 'all',
    include_community: true,
    limit: 60,
  });
  return local.standards.map((s) => ({
    slug: s.slug,
    title: s.title,
    version: s.version,
    category: s.category,
    summary: s.summary,
  }));
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const access = verifyMcpAccess(req);
  if (!access.ok) {
    return jsonError(
      access.error || 'Unauthorized. Provide an admin session or MCP Bearer token.',
      401,
      { 'WWW-Authenticate': 'Bearer realm="papihost-mcp"' }
    );
  }

  const parsed = await parseValidatedJson(req, AutoFeedRequestSchema, {
    fallbackValidationMessage: 'Invalid Auto-Feed request payload.',
  });
  if (!parsed.ok) return parsed.response;

  const { projectName, rawNotes, dryRun, hostId } = parsed.data;
  if (hostId && !isValidHostId(hostId)) {
    return jsonError('Invalid hostId format.', 400);
  }

  const effectiveHostId =
    access.scope.kind === 'member' ? access.scope.hostId : hostId || undefined;

  const ai = getGeminiClient();
  if (!ai) {
    return jsonError(
      'GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets to enable Gemini Auto-Feed distillation.',
      503
    );
  }

  const existing = await fetchExistingStandards(effectiveHostId, access.actor);
  const catalogPreview =
    existing.length > 0
      ? existing
          .slice(0, 40)
          .map((s) => `- slug: ${s.slug} (v${s.version}, ${s.category}) — ${s.title}: ${s.summary}`)
          .join('\n')
      : '(catalog is currently empty)';

  let distilledRaw: DistilledStandardInput;
  try {
    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      store: false,
      system_instruction: [
        'You are the PapiHost Agent Hub Knowledge Base curator for applh.com/mcp.',
        'Your job is to distill raw developer notes, git logs, or incident summaries into AT MOST ONE high-signal, reusable engineering standard.',
        'Quality gate rules:',
        '1. Set should_publish=false if the notes are routine churn, typo fixes, unverified guesses, or already fully covered by an existing standard.',
        '2. If the notes meaningfully improve an existing standard in the catalog, reuse its EXACT slug so the hub updates it cleanly.',
        '3. Strip ALL secrets, API keys, Bearer tokens, passwords, database DSNs, emails, and internal customer URLs, replacing them with generic placeholders like <YOUR_TOKEN>.',
        '4. Keep Markdown concise, factual, and immediately actionable for other AI agents.',
      ].join('\n'),
      input: [
        `Project: ${projectName}`,
        '',
        'Existing Knowledge Base Catalog (for deduplication):',
        catalogPreview,
        '',
        'Raw Engineering Notes / Recent Commits:',
        rawNotes,
      ].join('\n'),
      generation_config: {
        thinking_level: 'low',
      },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: DISTILL_RESPONSE_SCHEMA,
      },
    });

    const outputText = interaction.output_text?.trim();
    if (!outputText) {
      return jsonError('Gemini returned an empty response during distillation.', 502);
    }
    distilledRaw = JSON.parse(outputText) as DistilledStandardInput;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gemini distillation failed.';
    return jsonError(`Gemini Auto-Feed error: ${message}`, 502);
  }

  const candidate: NormalizedAutoFeedCandidate = sanitizeDistilledCandidate(
    distilledRaw,
    existing,
    projectName
  );

  if (!candidate.should_publish || !candidate.standard) {
    return NextResponse.json({
      ok: true,
      dry_run: dryRun,
      published: false,
      target: effectiveHostId ? 'php_host' : 'control_plane',
      host_id: effectiveHostId ?? null,
      candidate,
    });
  }

  if (candidate.secret_findings.length > 0) {
    return NextResponse.json(
      {
        ok: false,
        error: `Blocked by secret scanner: ${candidate.secret_findings.map((f) => f.label).join(', ')}.`,
        dry_run: dryRun,
        published: false,
        candidate,
      },
      { status: 422 }
    );
  }

  if (dryRun) {
    return NextResponse.json({
      ok: true,
      dry_run: true,
      published: false,
      target: effectiveHostId ? 'php_host' : 'control_plane',
      host_id: effectiveHostId ?? null,
      candidate,
    });
  }

  const publishPayload = {
    slug: candidate.standard.slug,
    title: candidate.standard.title,
    category: candidate.standard.category,
    severity: candidate.standard.severity,
    tags: candidate.standard.tags,
    summary: candidate.standard.summary,
    content_markdown: candidate.standard.content_markdown,
    examples_markdown: candidate.standard.examples_markdown || undefined,
    anti_patterns_markdown: candidate.standard.anti_patterns_markdown || undefined,
    author_project: candidate.standard.author_project,
    expected_version: candidate.expected_version,
    change_note: candidate.standard.change_note,
    dry_run: false,
  };

  if (effectiveHostId) {
    const remoteRes = await callPhpAgent(
      effectiveHostId,
      'hub.kb.publish',
      publishPayload,
      access.actor
    );
    if (!remoteRes.ok) {
      return jsonError(
        remoteRes.error || 'Failed to publish distilled standard to remote PHP host.',
        remoteRes.httpStatus || 502
      );
    }
    recordActivity({
      actor: access.actor,
      hostId: effectiveHostId,
      action: 'hub.autofeed.publish',
      status: 'ok',
      detail: `Auto-fed standard "${candidate.standard.slug}" (${candidate.mode}) to host ${effectiveHostId}`,
    });
    return NextResponse.json(
      {
        ok: true,
        dry_run: false,
        published: true,
        target: 'php_host',
        host_id: effectiveHostId,
        candidate,
        result: remoteRes.data,
      },
      { status: 201 }
    );
  }

  try {
    const memberId =
      access.scope.kind === 'member'
        ? access.scope.memberId
        : `autofeed:${candidate.standard.author_project.toLowerCase().replace(/[^a-z0-9_-]+/g, '-')}`;
    const result = publishHubStandard(publishPayload, {
      tier: 'member',
      memberId,
      actor: `${access.actor} (auto-feed)`,
    });
    recordActivity({
      actor: access.actor,
      action: 'hub.autofeed.publish',
      status: 'ok',
      detail: `Auto-fed standard "${candidate.standard.slug}" (${candidate.mode}) as community draft`,
    });
    return NextResponse.json(
      {
        ok: true,
        dry_run: false,
        published: true,
        target: 'control_plane',
        host_id: null,
        candidate,
        result,
      },
      { status: 201 }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to publish distilled standard.';
    const status = msg.toLowerCase().includes('version conflict') ? 409 : 400;
    return jsonError(msg, status);
  }
}
