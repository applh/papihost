import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { callHostProxy } from './hostProxy';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('callHostProxy', () => {
  it('posts action/payload with encoded hostId, Bearer token, and returns parsed response', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(
        JSON.stringify({
          ok: true,
          latencyMs: 42,
          transport: 'mcp',
          data: { status: 'healthy' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const controller = new AbortController();
    const result = await callHostProxy<{ status: string }>({
      hostId: 'host/alpha 1',
      token: 'secret-tok',
      action: 'health',
      payload: { ping: true },
      signal: controller.signal,
    });

    assert.equal(capturedUrl, '/api/hosts/host%2Falpha%201/proxy');
    assert.equal(capturedInit?.method, 'POST');
    assert.equal(capturedInit?.signal, controller.signal);
    assert.deepEqual(capturedInit?.headers, {
      'Content-Type': 'application/json',
      Authorization: 'Bearer secret-tok',
    });
    assert.deepEqual(JSON.parse(String(capturedInit?.body)), {
      action: 'health',
      payload: { ping: true },
    });
    assert.equal(result.ok, true);
    assert.equal(result.status, 200);
    assert.equal(result.latencyMs, 42);
    assert.equal(result.transport, 'mcp');
    assert.deepEqual(result.data, { status: 'healthy' });
  });

  it('invokes onUnauthorized and returns standardized error on HTTP 401', async () => {
    let unauthorizedCalled = 0;

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const result = await callHostProxy({
      hostId: 'host-1',
      token: 'expired',
      action: 'list_domains',
      onUnauthorized: () => {
        unauthorizedCalled += 1;
      },
    });

    assert.equal(unauthorizedCalled, 1);
    assert.equal(result.ok, false);
    assert.equal(result.status, 401);
    assert.equal(result.unauthorized, true);
    assert.match(String(result.error), /Session expired/i);
  });

  it('handles non-JSON error responses gracefully without throwing', async () => {
    globalThis.fetch = (async () =>
      new Response('Bad Gateway', {
        status: 502,
        headers: { 'Content-Type': 'text/plain' },
      })) as typeof fetch;

    const result = await callHostProxy({
      hostId: 'host-1',
      token: 'tok',
      action: 'health',
    });

    assert.equal(result.ok, false);
    assert.equal(result.status, 502);
    assert.match(String(result.error), /HTTP 502/);
  });
});
