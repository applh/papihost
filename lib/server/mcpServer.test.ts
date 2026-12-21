import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MCP_PROMPTS,
  MCP_TOOLS,
  getPermittedToolsForScope,
  handleMcpJsonRpc,
} from './mcpServer';
import type { McpTokenScope } from './security';

const ADMIN_SCOPE: McpTokenScope = { kind: 'admin' };
const MEMBER_SCOPE_NO_EMAIL: McpTokenScope = {
  kind: 'member',
  hostId: 'host-alpha',
  memberId: 'mem_alice',
  allowEmail: false,
};
const MEMBER_SCOPE_WITH_EMAIL: McpTokenScope = {
  kind: 'member',
  hostId: 'host-alpha',
  memberId: 'mem_alice',
  allowEmail: true,
};

test('admin scope lists all 36 MCP tools, 6 prompts, and host/php-src resources', async () => {
  assert.equal(MCP_TOOLS.length, 36);
  assert.equal(MCP_PROMPTS.length, 6);

  const toolsRes = await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    'test-admin',
    ADMIN_SCOPE
  );
  assert.ok(toolsRes && !toolsRes.error);
  const tools = (toolsRes.result as { tools: Array<{ name: string }> }).tools;
  assert.equal(tools.length, 36);

  const toolNames = new Set(tools.map((t) => t.name));
  for (const required of [
    'papihost_stage_zip_chunk',
    'papihost_upgrade_project_zip',
    'papihost_upgrade_project_from_url',
    'papihost_list_releases',
    'papihost_upgrade_agent',
    'papihost_send_email',
    'papihost_list_email_logs',
    'papihost_list_members',
    'papihost_get_member',
    'papihost_create_member',
    'papihost_update_member',
    'papihost_delete_member',
    'papihost_workspace_status',
    'papihost_workspace_db_list',
    'papihost_workspace_db_create',
    'papihost_workspace_db_drop',
    'papihost_workspace_db_query',
    'papihost_workspace_vfs_list',
    'papihost_workspace_vfs_read',
    'papihost_workspace_vfs_write',
    'papihost_workspace_vfs_delete',
    'papihost_workspace_vfs_export',
    'papihost_workspace_vfs_import',
  ]) {
    assert.ok(toolNames.has(required), `Missing expected MCP tool: ${required}`);
  }

  const promptsRes = await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 2, method: 'prompts/list' },
    'test-admin',
    ADMIN_SCOPE
  );
  assert.ok(promptsRes && !promptsRes.error);
  const prompts = (promptsRes.result as { prompts: Array<{ name: string }> }).prompts;
  assert.equal(prompts.length, 6);
  assert.ok(prompts.some((p) => p.name === 'upgrade-project-from-zip'));

  const resourcesRes = await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 3, method: 'resources/list' },
    'test-admin',
    ADMIN_SCOPE
  );
  assert.ok(resourcesRes && !resourcesRes.error);
  const resources = (resourcesRes.result as { resources: Array<{ uri: string }> }).resources;
  assert.ok(resources.some((r) => r.uri === 'papihost://hosts'));
  assert.ok(resources.some((r) => r.uri === 'papihost://php-src/src/WorkspaceManager.php'));
});

test('member scope restricts tools, resources, and prompts strictly to member workspace', async () => {
  const noEmailTools = getPermittedToolsForScope(MEMBER_SCOPE_NO_EMAIL).map((t) => t.name);
  assert.equal(noEmailTools.length, 12);
  assert.ok(
    noEmailTools.every((name) => name === 'papihost_get_member' || name.startsWith('papihost_workspace_'))
  );
  assert.equal(noEmailTools.includes('papihost_send_email'), false);
  assert.equal(noEmailTools.includes('papihost_list_hosts'), false);
  assert.equal(noEmailTools.includes('papihost_create_member'), false);

  const withEmailTools = getPermittedToolsForScope(MEMBER_SCOPE_WITH_EMAIL).map((t) => t.name);
  assert.equal(withEmailTools.length, 13);
  assert.ok(withEmailTools.includes('papihost_send_email'));

  const resourcesList = await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 10, method: 'resources/list' },
    'test-member',
    MEMBER_SCOPE_NO_EMAIL
  );
  assert.ok(resourcesList && !resourcesList.error);
  assert.deepEqual((resourcesList.result as { resources: unknown[] }).resources, []);

  const resourceRead = await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 11, method: 'resources/read', params: { uri: 'papihost://hosts' } },
    'test-member',
    MEMBER_SCOPE_NO_EMAIL
  );
  assert.ok(resourceRead && resourceRead.error);
  assert.equal(resourceRead.error.code, -32001);

  const promptsList = await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 12, method: 'prompts/list' },
    'test-member',
    MEMBER_SCOPE_NO_EMAIL
  );
  assert.ok(promptsList && !promptsList.error);
  const prompts = (promptsList.result as { prompts: Array<{ name: string }> }).prompts;
  assert.deepEqual(
    prompts.map((p) => p.name),
    ['inspect-member-workspace']
  );

  const deniedPrompt = await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 13, method: 'prompts/get', params: { name: 'deploy-php-site' } },
    'test-member',
    MEMBER_SCOPE_NO_EMAIL
  );
  assert.ok(deniedPrompt && deniedPrompt.error);
});

test('member scope blocks forbidden tools, cross-host access, and cross-member access', async () => {
  const deniedAdminTool = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 20,
      method: 'tools/call',
      params: { name: 'papihost_list_members', arguments: {} },
    },
    'test-member',
    MEMBER_SCOPE_NO_EMAIL
  );
  const deniedAdminResult = deniedAdminTool?.result as {
    isError?: boolean;
    content: Array<{ text: string }>;
  };
  assert.equal(deniedAdminResult.isError, true);
  assert.match(deniedAdminResult.content[0].text, /Access denied/i);

  const deniedZipUpgrade = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 201,
      method: 'tools/call',
      params: {
        name: 'papihost_upgrade_project_zip',
        arguments: { zip_base64: 'UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==', dry_run: true },
      },
    },
    'test-member',
    MEMBER_SCOPE_NO_EMAIL
  );
  const deniedZipResult = deniedZipUpgrade?.result as {
    isError?: boolean;
    content: Array<{ text: string }>;
  };
  assert.equal(deniedZipResult.isError, true);
  assert.match(deniedZipResult.content[0].text, /Access denied/i);

  const deniedUrlUpgrade = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 202,
      method: 'tools/call',
      params: {
        name: 'papihost_upgrade_project_from_url',
        arguments: { url: 'https://github.com/org/repo/archive/refs/tags/v2.0.0.zip', dry_run: true },
      },
    },
    'test-member',
    MEMBER_SCOPE_NO_EMAIL
  );
  const deniedUrlResult = deniedUrlUpgrade?.result as {
    isError?: boolean;
    content: Array<{ text: string }>;
  };
  assert.equal(deniedUrlResult.isError, true);
  assert.match(deniedUrlResult.content[0].text, /Access denied/i);

  const deniedAgentUpgrade = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 203,
      method: 'tools/call',
      params: {
        name: 'papihost_upgrade_agent',
        arguments: { dry_run: true },
      },
    },
    'test-member',
    MEMBER_SCOPE_NO_EMAIL
  );
  const deniedAgentResult = deniedAgentUpgrade?.result as {
    isError?: boolean;
    content: Array<{ text: string }>;
  };
  assert.equal(deniedAgentResult.isError, true);
  assert.match(deniedAgentResult.content[0].text, /Access denied/i);

  const deniedEmailTool = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 21,
      method: 'tools/call',
      params: {
        name: 'papihost_send_email',
        arguments: { to: 'bob@example.com', subject: 'Hi', text: 'Test' },
      },
    },
    'test-member',
    MEMBER_SCOPE_NO_EMAIL
  );
  const deniedEmailResult = deniedEmailTool?.result as {
    isError?: boolean;
    content: Array<{ text: string }>;
  };
  assert.equal(deniedEmailResult.isError, true);
  assert.match(deniedEmailResult.content[0].text, /Access denied/i);

  const crossHostCall = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 22,
      method: 'tools/call',
      params: {
        name: 'papihost_workspace_status',
        arguments: { host_id: 'host-other', member_id: 'mem_alice' },
      },
    },
    'test-member',
    MEMBER_SCOPE_NO_EMAIL
  );
  const crossHostResult = crossHostCall?.result as {
    isError?: boolean;
    content: Array<{ text: string }>;
  };
  assert.equal(crossHostResult.isError, true);
  assert.match(crossHostResult.content[0].text, /scoped exclusively to host/i);

  const crossMemberCall = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 23,
      method: 'tools/call',
      params: {
        name: 'papihost_workspace_status',
        arguments: { host_id: 'host-alpha', member_id: 'mem_bob' },
      },
    },
    'test-member',
    MEMBER_SCOPE_NO_EMAIL
  );
  const crossMemberResult = crossMemberCall?.result as {
    isError?: boolean;
    content: Array<{ text: string }>;
  };
  assert.equal(crossMemberResult.isError, true);
  assert.match(crossMemberResult.content[0].text, /scoped exclusively to member/i);
});
