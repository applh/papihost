import { NextRequest, NextResponse } from 'next/server';
import {
  ContactSubmissionSchema,
  PUBLISHED_DOMAIN,
  buildContactEnvelope,
  checkContactRateLimit,
  resolveContactConfig,
} from '@/lib/server/contactConfig';

export const runtime = 'nodejs';

function getClientIp(req: NextRequest): string {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.headers.get('x-real-ip')?.trim() || 'local-client';
}

export async function GET() {
  const config = resolveContactConfig();
  return NextResponse.json(
    {
      ok: true,
      domain: PUBLISHED_DOMAIN,
      to: config.to,
      from: config.from,
      routingSource: {
        from: config.fromSource,
        to: config.toSource,
      },
    },
    {
      headers: {
        'Cache-Control': 'no-store',
      },
    }
  );
}

export async function POST(req: NextRequest) {
  const clientIp = getClientIp(req);
  const rate = checkContactRateLimit(clientIp);
  if (!rate.allowed) {
    return NextResponse.json(
      {
        ok: false,
        error: 'Too many contact requests. Please wait a few minutes and try again.',
      },
      {
        status: 429,
        headers: {
          'Retry-After': String(rate.retryAfterSec),
          'Cache-Control': 'no-store',
        },
      }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Request payload must be valid JSON.' },
      { status: 400 }
    );
  }

  const parsed = ContactSubmissionSchema.safeParse(body);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] || 'form');
      if (!fieldErrors[key]) {
        fieldErrors[key] = issue.message;
      }
    }
    return NextResponse.json(
      {
        ok: false,
        error: parsed.error.issues[0]?.message || 'Please check the highlighted form fields.',
        fieldErrors,
      },
      { status: 400 }
    );
  }

  // Silently accept honeypot bot submissions without processing
  if (parsed.data.website.trim() !== '') {
    return NextResponse.json({
      ok: true,
      referenceId: 'APPLH-RECEIVED',
      to: resolveContactConfig().to,
      message: 'Your inquiry has been received.',
    });
  }

  const routing = resolveContactConfig();
  const envelope = buildContactEnvelope(parsed.data, routing);

  return NextResponse.json(
    {
      ok: true,
      referenceId: envelope.referenceId,
      receivedAt: envelope.receivedAt,
      to: envelope.to,
      from: envelope.from,
      topicLabel: envelope.topicLabel,
      message: `Thank you, ${envelope.senderName}. Your message has been queued for ${envelope.to}.`,
    },
    {
      status: 200,
      headers: {
        'Cache-Control': 'no-store',
      },
    }
  );
}
