import assert from 'node:assert/strict';
import crypto from 'crypto';
import test from 'node:test';
import { ALLOWED_PHP_ACTIONS } from './phpClient';
import { readPhpSrcFile } from './phpSrc';
import {
  ACTION_TO_PHP_MCP_TOOL,
  dispatchPhpHostRequest,
  getPhpMcpToolName,
} from './phpTransport';

const noopValidate = async () => {};

const EXPECTED_DOMAIN_AND_FORM_MAPPINGS: Readonly<Record<string, string>> = Object.freeze({
  'domains.list': 'papihost_domains_list',
  'domains.get': 'papihost_domains_get',
  'domains.upsert': 'papihost_domains_upsert',
  'domains.delete': 'papihost_domains_delete',
  'domains.html.get': 'papihost_domains_get_html',
  'domains.html.set': 'papihost_domains_set_html',
  'domains.cache.purge': 'papihost_domains_purge_cache',
  'domains.test_proxy': 'papihost_domains_test_proxy',
  'domains.zip.stage': 'papihost_domains_zip_stage',
  'domains.zip.fetch_url': 'papihost_domains_zip_fetch_url',
  'domains.zip.inspect': 'papihost_domains_zip_inspect',
  'domains.zip.publish': 'papihost_domains_zip_publish',
  'domains.zip.docroot': 'papihost_domains_zip_set_docroot',
  'domains.plugin_site.deploy': 'papihost_domains_plugin_site_deploy',
  'domains.plugin_site.bind': 'papihost_domains_plugin_site_bind',
  'domains.plugin_site.rollback': 'papihost_domains_plugin_site_rollback',
  'domains.forms.schema': 'papihost_forms_schema',
  'domains.forms.capabilities': 'papihost_forms_capabilities',
  'domains.forms.validate': 'papihost_forms_validate',
  'domains.forms.list': 'papihost_forms_list',
  'domains.forms.get': 'papihost_forms_get',
  'domains.forms.upsert': 'papihost_forms_upsert',
  'domains.forms.delete': 'papihost_forms_delete',
  'domains.forms.sync': 'papihost_forms_sync',
  'domains.forms.submissions': 'papihost_forms_submissions',
});

const SIGNED_API_ONLY_ACTIONS = new Set([
  'agent.upgrade',
  'agent.rollback',
  'plugins.mcp.tools',
  'plugins.mcp.call',
]);

test('ACTION_TO_PHP_MCP_TOOL maps all 169 regular actions (including 25 domains/forms, 19 plugins, 14 MariaDB, 40 Agent Hub, 22 v1.4 actions, heartbeat.stats, notfound.stats/compact, workspace.vfs.write_batch, workspace.vfs.presign_upload, and workspace.schedule.replay) and excludes signed-API-only actions', () => {
  assert.equal(Object.keys(ACTION_TO_PHP_MCP_TOOL).length, 169);
  assert.equal(getPhpMcpToolName('health'), 'papihost_host_health');
  assert.equal(getPhpMcpToolName('files.list'), 'papihost_list_files');
  assert.equal(getPhpMcpToolName('workspace.vfs.write_batch'), 'papihost_workspace_vfs_write_batch');
  assert.equal(getPhpMcpToolName('workspace.vfs.presign_upload'), 'papihost_workspace_vfs_presign_upload');
  assert.equal(getPhpMcpToolName('workspace.vfs.import'), 'papihost_workspace_vfs_import');
  assert.equal(getPhpMcpToolName('workspace.kv.incr'), 'papihost_workspace_kv_incr');
  assert.equal(getPhpMcpToolName('workspace.schedule.run_now'), 'papihost_workspace_schedule_run_now');
  assert.equal(getPhpMcpToolName('workspace.schedule.replay'), 'papihost_workspace_schedule_replay');
  assert.equal(getPhpMcpToolName('workspace.mariadb.batch'), 'papihost_workspace_mariadb_batch');
  assert.equal(getPhpMcpToolName('email.status'), 'papihost_email_status');
  assert.equal(getPhpMcpToolName('schedules.tick'), 'papihost_schedules_tick');
  assert.equal(getPhpMcpToolName('heartbeat.stats'), 'papihost_heartbeat_stats');
  assert.equal(getPhpMcpToolName('notfound.stats'), 'papihost_notfound_stats');
  assert.equal(getPhpMcpToolName('notfound.compact'), 'papihost_notfound_compact');
  assert.equal(getPhpMcpToolName('hub.storage.status'), 'papihost_hub_storage_status');
  assert.equal(getPhpMcpToolName('hub.kb.search'), 'papihost_kb_search');
  assert.equal(getPhpMcpToolName('hub.kb.review_batch'), 'papihost_kb_review_batch');
  assert.equal(getPhpMcpToolName('hub.features.triage'), 'papihost_features_triage');
  assert.equal(getPhpMcpToolName('hub.schema.changelog'), 'papihost_schema_changelog');
  assert.equal(getPhpMcpToolName('hub.projects.register'), 'papihost_project_register');
  assert.equal(getPhpMcpToolName('hub.handoffs.create'), 'papihost_handoff_create');
  assert.equal(getPhpMcpToolName('hub.handoffs.update_status'), 'papihost_handoff_update_status');
  assert.equal(getPhpMcpToolName('hub.inbox.list'), 'papihost_agent_inbox_list');
  assert.equal(getPhpMcpToolName('hub.inbox.ack'), 'papihost_agent_inbox_ack');
  assert.equal(getPhpMcpToolName('hub.github.manifest'), 'papihost_github_manifest');
  assert.equal(getPhpMcpToolName('hub.github.tree'), 'papihost_github_repo_tree');
  assert.equal(getPhpMcpToolName('hub.github.read_file'), 'papihost_github_read_file');
  assert.equal(getPhpMcpToolName('hub.github.readme'), 'papihost_github_readme');
  assert.equal(getPhpMcpToolName('hub.project_docs.publish'), 'papihost_project_doc_publish');
  assert.equal(getPhpMcpToolName('hub.project_docs.list'), 'papihost_project_doc_list');
  assert.equal(getPhpMcpToolName('hub.project_docs.get'), 'papihost_project_doc_get');
  assert.equal(getPhpMcpToolName('hub.ci.list'), 'papihost_ci_status_list');
  assert.equal(getPhpMcpToolName('hub.ci.get'), 'papihost_ci_status_get');
  assert.equal(getPhpMcpToolName('agent.upgrade'), null);
  assert.equal(getPhpMcpToolName('agent.rollback'), null);
  assert.equal(getPhpMcpToolName('toString'), null);

  for (const [action, expectedTool] of Object.entries(EXPECTED_DOMAIN_AND_FORM_MAPPINGS)) {
    assert.equal(
      getPhpMcpToolName(action),
      expectedTool,
      `Expected action "${action}" to map to "${expectedTool}"`
    );
  }

  // Exact parity with ALLOWED_PHP_ACTIONS (minus signed-API-only actions)
  const expectedRegularActions = Array.from(ALLOWED_PHP_ACTIONS)
    .filter((a) => !SIGNED_API_ONLY_ACTIONS.has(a))
    .sort();
  const mappedActions = Object.keys(ACTION_TO_PHP_MCP_TOOL).sort();
  assert.deepEqual(mappedActions, expectedRegularActions);

  // Exact parity with native PHP McpServer.php + modular Actions/*ActionGroup.php tool definitions
  const phpMcp = readPhpSrcFile('src/McpServer.php');
  assert.ok(phpMcp);
  const phpToolSet = new Set<string>(
    Array.from(phpMcp.content.matchAll(/\$this->toolDef\(\s*'([^']+)'/g), (m) => m[1])
  );
  for (const groupRel of [
    'src/Actions/DomainsActionGroup.php',
    'src/Actions/PluginsActionGroup.php',
    'src/Actions/HubActionGroup.php',
    'src/Actions/MariaDbActionGroup.php',
    'src/Actions/WorkspaceActionGroup.php',
  ]) {
    const groupFile = readPhpSrcFile(groupRel);
    assert.ok(groupFile, `Missing ${groupRel}`);
    for (const m of groupFile.content.matchAll(/ToolSpec::def\(\s*'([^']+)'/g)) {
      phpToolSet.add(m[1]);
    }
  }
  for (const [action, toolName] of Object.entries(ACTION_TO_PHP_MCP_TOOL)) {
    assert.ok(
      phpToolSet.has(toolName),
      `Mapped tool "${toolName}" for action "${action}" does not exist in php-src/src/McpServer.php or src/Actions/*ActionGroup.php`
    );
  }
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

test('all 25 domains.* and domains.forms.* actions route natively over PHP /mcp when MCP token is configured', async () => {
  const token = 'ph_mcp_domains_forms_token_1234';

  for (const [action, expectedTool] of Object.entries(EXPECTED_DOMAIN_AND_FORM_MAPPINGS)) {
    const calls: Array<{ url: string; body: unknown }> = [];
    const payload = { host: 'launch.example.com', sample_action: action };

    const res = await dispatchPhpHostRequest({
      endpointUrl: 'https://applh.com',
      action,
      payload,
      apiKey: 'pk_test',
      hmacSecret: 'secret_0123456789abcdef',
      mcpToken: token,
      timeoutMs: 5000,
      validateUrl: noopValidate,
      fetchImpl: async (input, init) => {
        calls.push({
          url: String(input),
          body: JSON.parse(String(init?.body || '{}')),
        });
        return Response.json({
          jsonrpc: '2.0',
          id: 1,
          result: {
            content: [{ type: 'text', text: JSON.stringify({ ok: true, tool: expectedTool }) }],
            isError: false,
          },
        });
      },
    });

    assert.equal(res.ok, true, `Expected ok response for ${action}`);
    assert.equal(res.transport, 'mcp', `Expected MCP transport (not /api fallback) for ${action}`);
    assert.equal(res.action, action);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://applh.com/mcp');
    assert.deepEqual((calls[0].body as { params?: unknown }).params, {
      name: expectedTool,
      arguments: payload,
    });
  }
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

test('extracts structuredContent typed error codes cleanly from PHP /mcp v1.4 responses', async () => {
  const res = await dispatchPhpHostRequest({
    endpointUrl: 'https://applh.com',
    action: 'workspace.vfs.write',
    payload: { member_id: 'alice', path: 'doc.txt', content: 'hi', if_match: 'wrong' },
    apiKey: 'pk_test',
    hmacSecret: 'abcdef0123456789abcdef0123456789',
    mcpToken: 'ph_mcp_v14_token',
    timeoutMs: 5000,
    validateUrl: noopValidate,
    fetchImpl: async () =>
      Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: {
          isError: true,
          structuredContent: {
            ok: false,
            code: 'CONFLICT',
            message: 'ETag mismatch on doc.txt',
          },
          content: [
            {
              type: 'text',
              text: JSON.stringify({ ok: false, code: 'CONFLICT', message: 'ETag mismatch on doc.txt' }),
            },
          ],
        },
      }),
  });

  assert.equal(res.ok, false);
  assert.equal(res.transport, 'mcp');
  assert.equal(res.error, '[CONFLICT] ETag mismatch on doc.txt');
});
