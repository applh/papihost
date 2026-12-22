import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPhpApiActionUrl,
  deriveBaseSiteUrl,
  deriveDirectMcpUrl,
} from '../papihostUrls';
import {
  proxyDirectMcpJsonRpc,
  runDirectMcpConformanceProbe,
} from './directMcpProbe';

test('URL normalizers handle every host endpoint URL shape cleanly', () => {
  const cases: Array<{ input: string; base: string; mcp: string; actionUrl: string }> = [
    {
      input: 'https://applh.com',
      base: 'https://applh.com',
      mcp: 'https://applh.com/mcp',
      actionUrl: 'https://applh.com/api.php?action=files.list',
    },
    {
      input: 'https://applh.com/',
      base: 'https://applh.com',
      mcp: 'https://applh.com/mcp',
      actionUrl: 'https://applh.com/api.php?action=files.list',
    },
    {
      input: 'https://applh.com/api.php',
      base: 'https://applh.com',
      mcp: 'https://applh.com/mcp',
      actionUrl: 'https://applh.com/api.php?action=files.list',
    },
    {
      input: 'https://applh.com/api',
      base: 'https://applh.com',
      mcp: 'https://applh.com/mcp',
      actionUrl: 'https://applh.com/api.php?action=files.list',
    },
    {
      input: 'https://applh.com/api/health',
      base: 'https://applh.com',
      mcp: 'https://applh.com/mcp',
      actionUrl: 'https://applh.com/api.php?action=files.list',
    },
    {
      input: 'https://applh.com/index.php?__route=api',
      base: 'https://applh.com',
      mcp: 'https://applh.com/mcp',
      actionUrl: 'https://applh.com/api.php?action=files.list',
    },
    {
      input: 'https://applh.com/mcp',
      base: 'https://applh.com',
      mcp: 'https://applh.com/mcp',
      actionUrl: 'https://applh.com/api.php?action=files.list',
    },
    {
      input: 'https://applh.com/mcp.php',
      base: 'https://applh.com',
      mcp: 'https://applh.com/mcp',
      actionUrl: 'https://applh.com/api.php?action=files.list',
    },
    {
      input: 'https://example.org/sub/api.php?action=health',
      base: 'https://example.org/sub',
      mcp: 'https://example.org/sub/mcp',
      actionUrl: 'https://example.org/sub/api.php?action=files.list',
    },
  ];

  for (const c of cases) {
    assert.equal(deriveBaseSiteUrl(c.input), c.base, `base mismatch for ${c.input}`);
    assert.equal(deriveDirectMcpUrl(c.input), c.mcp, `mcp mismatch for ${c.input}`);
    assert.equal(
      buildPhpApiActionUrl(c.input, 'files.list'),
      c.actionUrl,
      `actionUrl mismatch for ${c.input}`
    );
  }
});

test('runDirectMcpConformanceProbe passes all 10 Streamable HTTP checks against compliant mock PHP server', async () => {
  const secretToken = 'ph_mcp_super_secret_token_value_123456';

  const mockFetch = async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const method = (init?.method || 'GET').toUpperCase();
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('authorization'), `Bearer ${secretToken}`);

    if (method === 'GET') {
      const accept = headers.get('accept') || '';
      if (accept === 'text/event-stream') {
        return new Response('', {
          status: 405,
          headers: { Allow: 'GET, POST, DELETE, OPTIONS', 'MCP-Protocol-Version': '2025-03-26' },
        });
      }
      return new Response(
        JSON.stringify({
          ok: true,
          server: 'papihost-php-mcp',
          transport: 'streamable-http',
          protocolVersion: '2025-03-26',
          tier: 'root_admin',
          toolsCount: 45,
          promptsCount: 6,
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'MCP-Protocol-Version': '2025-03-26',
          },
        }
      );
    }

    if (method === 'DELETE') {
      return new Response(null, { status: 204, headers: { 'MCP-Protocol-Version': '2025-03-26' } });
    }

    const body = JSON.parse(String(init?.body || '{}')) as {
      id?: number;
      method?: string;
      params?: { name?: string };
    };

    if (body.method === 'notifications/initialized') {
      return new Response(null, { status: 202, headers: { 'MCP-Protocol-Version': '2025-03-26' } });
    }

    if (body.method === 'initialize') {
      return Response.json({
        jsonrpc: '2.0',
        id: body.id,
        result: {
          protocolVersion: '2025-03-26',
          serverInfo: { name: 'papihost-php-mcp', version: '2.4.0' },
          capabilities: { tools: {}, prompts: {} },
        },
      });
    }

    if (body.method === 'ping') {
      return Response.json({ jsonrpc: '2.0', id: body.id, result: {} });
    }

    if (body.method === 'tools/list') {
      return Response.json({
        jsonrpc: '2.0',
        id: body.id,
        result: {
          tools: Array.from({ length: 45 }, (_, i) => ({ name: `papihost_tool_${i}` })),
        },
      });
    }

    if (body.method === 'prompts/list') {
      return Response.json({
        jsonrpc: '2.0',
        id: body.id,
        result: {
          prompts: [{ name: 'deploy_site' }, { name: 'host_audit' }],
        },
      });
    }

    if (body.method === 'tools/call' && body.params?.name === 'papihost_whoami') {
      return Response.json({
        jsonrpc: '2.0',
        id: body.id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ tier: 'root_admin', actor: 'config:mcp.token' }),
            },
          ],
        },
      });
    }

    if (body.method === 'tools/call' && body.params?.name === 'papihost_host_health') {
      return Response.json({
        jsonrpc: '2.0',
        id: body.id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ php_version: '8.3.14', site_root_writable: true }),
            },
          ],
        },
      });
    }

    return Response.json({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Unknown' } });
  };

  const summary = await runDirectMcpConformanceProbe({
    mcpUrl: 'https://applh.com/mcp',
    bearerToken: secretToken,
    includeHealthCall: true,
    fetchImpl: mockFetch,
  });

  assert.equal(summary.allPassed, true);
  assert.equal(summary.passedCount, 10);
  assert.equal(summary.totalCount, 10);
  assert.equal(summary.protocolVersion, '2025-03-26');
  assert.equal(summary.tier, 'root_admin');
  assert.equal(summary.actor, 'config:mcp.token');
  assert.equal(summary.toolsCount, 45);
  assert.equal(summary.promptsCount, 2);
  assert.equal(summary.phpVersion, '8.3.14');
  assert.equal(summary.siteRootWritable, true);

  // Secret token must NEVER appear anywhere in serialized output
  assert.equal(JSON.stringify(summary).includes(secretToken), false);
});

test('runDirectMcpConformanceProbe redacts echoed tokens and reports 401/non-JSON cleanly', async () => {
  const secretToken = 'ph_mcp_leak_test_999888777';

  const failingFetch = async (): Promise<Response> => {
    return new Response(`Unauthorized echo ${secretToken}`, { status: 401 });
  };

  const summary = await runDirectMcpConformanceProbe({
    mcpUrl: 'https://applh.com/mcp',
    bearerToken: secretToken,
    includeHealthCall: false,
    fetchImpl: failingFetch,
  });

  assert.equal(summary.allPassed, false);
  assert.equal(summary.totalCount, 9);
  assert.equal(summary.passedCount, 0);
  assert.equal(JSON.stringify(summary).includes(secretToken), false);
});

test('proxyDirectMcpJsonRpc handles redirects, JSON responses, and token redaction', async () => {
  const secretToken = 'ph_mcp_rpc_secret_777';

  const redirectRes = await proxyDirectMcpJsonRpc({
    mcpUrl: 'https://applh.com/mcp',
    bearerToken: secretToken,
    rpcBody: { jsonrpc: '2.0', id: 1, method: 'ping' },
    fetchImpl: async () => new Response(null, { status: 301, headers: { Location: 'https://evil.example/' } }),
  });
  assert.equal(redirectRes.ok, false);
  assert.equal(redirectRes.httpStatus, 301);
  assert.match(redirectRes.error || '', /redirect/i);

  const nonJsonRes = await proxyDirectMcpJsonRpc({
    mcpUrl: 'https://applh.com/mcp',
    bearerToken: secretToken,
    rpcBody: { jsonrpc: '2.0', id: 1, method: 'ping' },
    fetchImpl: async () => new Response(`<html>Error ${secretToken}</html>`, { status: 500 }),
  });
  assert.equal(nonJsonRes.ok, false);
  assert.equal(nonJsonRes.httpStatus, 500);
  assert.equal(JSON.stringify(nonJsonRes).includes(secretToken), false);
  assert.match(nonJsonRes.rawPreview || '', /\[REDACTED\]/);

  const okRes = await proxyDirectMcpJsonRpc({
    mcpUrl: 'https://applh.com/mcp',
    bearerToken: secretToken,
    rpcBody: { jsonrpc: '2.0', id: 1, method: 'ping' },
    fetchImpl: async () =>
      new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'MCP-Protocol-Version': '2025-03-26' },
      }),
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.httpStatus, 200);
  assert.equal(okRes.protocolVersionHeader, '2025-03-26');
  assert.deepEqual(okRes.response, { jsonrpc: '2.0', id: 1, result: {} });
});
