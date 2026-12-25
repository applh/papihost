import { NextRequest, NextResponse } from 'next/server';
import type { ZodType } from 'zod';
import { requireAdminSession } from './security';

export const HOST_ID_REGEX = /^[a-zA-Z0-9_-]{3,64}$/;

export interface RouteContext<P extends Record<string, string> = Record<string, string>> {
  params: Promise<P>;
}

export function jsonError(
  message: string,
  status = 400,
  headers?: HeadersInit
): NextResponse {
  return NextResponse.json({ ok: false, error: message }, { status, headers });
}

export function isValidHostId(id: string): boolean {
  return HOST_ID_REGEX.test(id);
}

/**
 * Wraps a Next.js App Router handler with consistent server-side admin session
 * enforcement and safe error boundary handling.
 */
export function withAdminRoute(
  handler: (req: NextRequest) => Promise<NextResponse> | NextResponse,
  options?: { unauthorizedMessage?: string }
): (req: NextRequest) => Promise<NextResponse>;
export function withAdminRoute<C extends { params: Promise<object> }>(
  handler: (req: NextRequest, context: C) => Promise<NextResponse> | NextResponse,
  options?: { unauthorizedMessage?: string }
): (req: NextRequest, context: C) => Promise<NextResponse>;
export function withAdminRoute<C = { params: Promise<Record<string, never>> }>(
  handler: (req: NextRequest, context: C) => Promise<NextResponse> | NextResponse,
  options?: { unauthorizedMessage?: string }
): (req: NextRequest, context: C) => Promise<NextResponse> {
  const unauthorizedMessage = options?.unauthorizedMessage ?? 'Authentication required.';

  return async (req: NextRequest, context: C): Promise<NextResponse> => {
    if (!requireAdminSession(req)) {
      return jsonError(unauthorizedMessage, 401);
    }
    return handler(req, context);
  };
}

/**
 * Parses and validates a JSON request body against a Zod schema, returning either
 * the typed value or a ready-to-return 400 NextResponse.
 */
export async function parseValidatedJson<T>(
  req: NextRequest,
  schema: ZodType<T>,
  options?: {
    allowEmpty?: boolean;
    invalidJsonMessage?: string;
    fallbackValidationMessage?: string;
  }
): Promise<{ ok: true; data: T } | { ok: false; response: NextResponse }> {
  let rawBody: unknown;
  try {
    if (options?.allowEmpty) {
      const text = await req.text();
      rawBody = text.trim() === '' ? undefined : JSON.parse(text);
    } else {
      rawBody = await req.json();
    }
  } catch {
    return {
      ok: false,
      response: jsonError(options?.invalidJsonMessage ?? 'Invalid JSON request body.', 400),
    };
  }

  const parsed = schema.safeParse(rawBody);
  if (!parsed.success) {
    const firstMessage = parsed.error.issues[0]?.message;
    return {
      ok: false,
      response: jsonError(
        options?.fallbackValidationMessage && !firstMessage
          ? options.fallbackValidationMessage
          : firstMessage || options?.fallbackValidationMessage || 'Invalid request payload.',
        400
      ),
    };
  }

  return { ok: true, data: parsed.data };
}
