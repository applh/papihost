import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { ingestHubCiStatus } from '@/lib/server/agentHubCollabStore';

const MAX_CI_INGEST_BYTES = 16_384; // 16 KB hard cap

function sha256Digest(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

export async function POST(req: NextRequest) {
  const expectedToken = (process.env.PAPIHOST_CI_INGEST_TOKEN ?? '').trim();
  if (!expectedToken) {
    return NextResponse.json(
      { ok: false, error: 'CI status ingest is not configured on this server (PAPIHOST_CI_INGEST_TOKEN unset).' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const authHeader = (req.headers.get('authorization') ?? '').trim();
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  const providedToken = match ? match[1].trim() : '';

  if (!providedToken) {
    return NextResponse.json(
      { ok: false, error: 'Missing Bearer token.' },
      { status: 401, headers: { 'WWW-Authenticate': 'Bearer realm="papihost-ci-ingest"', 'Cache-Control': 'no-store' } }
    );
  }

  const expectedHash = sha256Digest(expectedToken);
  const providedHash = sha256Digest(providedToken);
  if (!crypto.timingSafeEqual(expectedHash, providedHash)) {
    return NextResponse.json(
      { ok: false, error: 'Invalid CI ingest bearer token.' },
      { status: 401, headers: { 'WWW-Authenticate': 'Bearer realm="papihost-ci-ingest"', 'Cache-Control': 'no-store' } }
    );
  }

  // Dual payload size guard: pre-check Content-Length + post-read UTF-8 byte cap
  const contentLengthRaw = req.headers.get('content-length');
  if (contentLengthRaw !== null) {
    const declaredBytes = Number.parseInt(contentLengthRaw, 10);
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_CI_INGEST_BYTES) {
      return NextResponse.json(
        { ok: false, error: `CI ingest payload exceeds maximum size (${MAX_CI_INGEST_BYTES} bytes).` },
        { status: 413, headers: { 'Cache-Control': 'no-store' } }
      );
    }
  }

  let rawBytes: ArrayBuffer;
  try {
    rawBytes = await req.arrayBuffer();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Failed to read request body.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (rawBytes.byteLength > MAX_CI_INGEST_BYTES) {
    return NextResponse.json(
      { ok: false, error: `CI ingest payload exceeds maximum size (${MAX_CI_INGEST_BYTES} bytes).` },
      { status: 413, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(rawBytes).toString('utf8'));
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Invalid JSON payload.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
    return NextResponse.json(
      { ok: false, error: 'CI ingest payload must be a JSON object.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  try {
    const result = ingestHubCiStatus(decoded as Record<string, unknown>, 'ci_ingest:env');
    return NextResponse.json(
      { ok: true, ...result },
      { status: 201, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid CI status payload.';
    return NextResponse.json(
      { ok: false, error: message },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
