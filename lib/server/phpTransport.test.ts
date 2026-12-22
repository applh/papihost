import assert from 'node:assert/strict';
import crypto from 'crypto';
import test from 'node:test';
import {
  ACTION_TO_PHP_MCP_TOOL,
  dispatchPhpHostRequest,
  getPhpMcpToolName,
} from './phpTransport';

const noopValidate = async () => {};

test('ACTION_TO_PHP_MCP_TOOL maps all 44 regular actions and excludes agent.upgrade', () => {
  assert.equal(Object.keys(ACTION_TO_PHP_MCP_TOOL).length, 44);
  assert.equal(getPhpMcpToolName('health'), 'papihost_host_health');
  assert.equal(getPhpMcpToolName('files.list'), 'papihost_list_files');
  assert.equal(getPhpMcpToolName('workspace.vfs.import'), 'papihost_workspace_vfs_import');
  assert.equal(getPhpMcpToolName('agent.upgrade'), null);
  assert.equal(getPhpMcpToolName('toString'), null);
});

test('regular host actions route over PHP /mcp when MCP token is configured', async () => {
  const calls: Array<{ url: string; method: string; auth: string | null; body: unknown }> = [];
  const token = 'ph_mcp_live_test_token_123456';

  const res = await dispatchPhpHostRequest({
    endpointUrl: 'https://applh.com',
    action: 'files.list',
    payload: { path: 'site', recursive: false },
    apiKey: 'pk_test',
    hmacSecret: 'secret_0123456789abcdef',
    mcpToken: token,
    timeoutMs: 5000,
    validateUrl: noopValidate,
    fetchImpl: async (input, init) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: String(input),
        method: init?.method || 'GET',
        auth: headers.get('authorization'),
        body: JSON.parse(String(init?.body || '{}')),
      });
      return Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ path: 'site', entries: [{ name: 'index.html' }] }),
            },
          ],
          isError: false,
        },
      });
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.transport, 'mcp');
  assert.equal(res.action, 'files.list');
  assert.deepEqual(res.data, { path: 'site', entries: [{ name: 'index.html' }] });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://applh.com/mcp');
  assert.equal(calls[0].auth, `Bearer ${token}`);
  assert.deepEqual((calls[0].body as { params?: unknown }).params, {
    name: 'papihost_list_files',
    arguments: { path: 'site', recursive: false },
  });
});

test('agent.upgrade ALWAYS uses signed clean /api/agent.upgrade even when MCP token is set', async () => {
  const calls: Array<{ url: string; headers: Headers; rawBody: string }> = [];
  const hmacSecret = '0123456789abcdef0123456789abcdef';

  const res = await dispatchPhpHostRequest({
    endpointUrl: 'https://applh.com/api.php',
    action: 'agent.upgrade',
    payload: { dry_run: true, files: [] },
    apiKey: 'pk_live_1234',
    hmacSecret,
    mcpToken: 'ph_mcp_should_not_be_used_for_upgrade',
    timeoutMs: 5000,
    validateUrl: noopValidate,
    fetchImpl: async (input, init) => {
      const headers = new Headers(init?.headers);
      const rawBody = String(init?.body || '');
      calls.push({ url: String(input), headers, rawBody });

      // Verify HMAC signature over METHOD\nagent.upgrade\ntimestamp\nnonce\nsha256(body)
      const ts = headers.get('x-papihost-timestamp') || '';
      const nonce = headers.get('x-papihost-nonce') || '';
      const sig = headers.get('x-papihost-signature') || '';
      const bodyHash = crypto.createHash('sha256').update(rawBody, 'utf8').digest('hex');
      const expectedSig = crypto
        .createHmac('sha256', hmacSecret)
        .update(['POST', 'agent.upgrade', ts, nonce, bodyHash].join('\n'), 'utf8')
        .digest('hex');
      assert.equal(sig, expectedSig);
      assert.equal(headers.get('authorization'), null);

      return Response.json({
        ok: true,
        action: 'agent.upgrade',
        data: { up_to_date: true, unchanged_count: 20 },
      });
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.transport, 'api');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://applh.com/api/agent.upgrade');
  assert.deepEqual(res.data, { up_to_date: true, unchanged_count: 20 });
});

test('falls back to signed /api/<action> when secondary host returns 401 on /mcp', async () => {
  const visitedUrls: string[] = [];

  const res = await dispatchPhpHostRequest({
    endpointUrl: 'https://secondary.example.org',
    action: 'health',
    payload: {},
    apiKey: 'pk_secondary',
    hmacSecret: 'abcdef0123456789abcdef0123456789',
    mcpToken: 'ph_mcp_primary_only_token',
    timeoutMs: 5000,
    validateUrl: noopValidate,
    fetchImpl: async (input) => {
      const url = String(input);
      visitedUrls.push(url);
      if (url.endsWith('/mcp')) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
      }
      return Response.json({
        ok: true,
        action: 'health',
        data: { php_version: '8.3.14' },
      });
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.transport, 'api');
  assert.deepEqual(visitedUrls, [
    'https://secondary.example.org/mcp',
    'https://secondary.example.org/api/health',
  ]);
});

test('does NOT silently bypass RBAC by falling back when /mcp returns tool isError', async () => {
  const visitedUrls: string[] = [];
  const token = 'ph_mcp_member_scoped_secret_999';

  const res = await dispatchPhpHostRequest({
    endpointUrl: 'https://applh.com',
    action: 'members.grant_admin',
    payload: { member_id: 'ada' },
    apiKey: 'pk_root',
    hmacSecret: 'abcdef0123456789abcdef0123456789',
    mcpToken: token,
    timeoutMs: 5000,
    validateUrl: noopValidate,
    fetchImpl: async (input) => {
      visitedUrls.push(String(input));
      return Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: {
          isError: true,
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                error: `Access denied for token ${token}: requires root_admin`,
              }),
            },
          ],
        },
      });
    },
  });

  assert.equal(res.ok, false);
  assert.equal(res.transport, 'mcp');
  assert.deepEqual(visitedUrls, ['https://applh.com/mcp']);
  assert.equal((res.error || '').includes(token), false, 'token must be redacted from error');
  assert.match(res.error || '', /\[REDACTED\]/);
});

test('uses signed /api/<action> directly when no MCP token is configured and enforces validateUrl', async () => {
  const validatedUrls: string[] = [];

  const res = await dispatchPhpHostRequest({
    endpointUrl: 'https://applh.com',
    action: 'db.tables',
    payload: {},
    apiKey: 'pk_test',
    hmacSecret: 'abcdef0123456789abcdef0123456789',
    mcpToken: '',
    timeoutMs: 5000,
    validateUrl: async (url) => {
      validatedUrls.push(url);
    },
    fetchImpl: async () => Response.json({ ok: true, action: 'db.tables', data: { tables: [] } }),
  });

  assert.equal(res.ok, true);
  assert.equal(res.transport, 'api');
  assert.deepEqual(validatedUrls, ['https://applh.com/api/db.tables']);
});
