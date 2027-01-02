import test from 'node:test';
import assert from 'node:assert/strict';
import { listActivity } from './hosts';
import {
  MCP_PROMPTS,
  MCP_TOOLS,
  getPermittedToolsForScope,
  handleMcpJsonRpc,
} from './mcpServer';
import { readPhpSrcFile } from './phpSrc';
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

const MULTI_DOMAIN_TOOLS = [
  'papihost_domains_list',
  'papihost_domains_get',
  'papihost_domains_upsert',
  'papihost_domains_delete',
  'papihost_domains_get_html',
  'papihost_domains_set_html',
  'papihost_domains_purge_cache',
  'papihost_domains_test_proxy',
  'papihost_domains_zip_stage',
  'papihost_domains_zip_fetch_url',
  'papihost_domains_zip_inspect',
  'papihost_domains_zip_publish',
  'papihost_domains_zip_set_docroot',
  'papihost_domains_plugin_site_deploy',
  'papihost_domains_plugin_site_bind',
  'papihost_domains_plugin_site_rollback',
] as const;

const DOMAIN_FORMS_TOOLS = [
  'papihost_forms_schema',
  'papihost_forms_capabilities',
  'papihost_forms_validate',
  'papihost_forms_list',
  'papihost_forms_get',
  'papihost_forms_upsert',
  'papihost_forms_delete',
  'papihost_forms_sync',
  'papihost_forms_submissions',
] as const;

const ALL_25_DOMAIN_AND_FORM_TOOLS = [...MULTI_DOMAIN_TOOLS, ...DOMAIN_FORMS_TOOLS] as const;

const PLUGIN_TOOLS = [
  'papihost_plugins_schema',
  'papihost_plugins_capabilities',
  'papihost_plugins_validate',
  'papihost_plugins_list',
  'papihost_plugins_get',
  'papihost_plugins_zip_stage',
  'papihost_plugins_zip_fetch_url',
  'papihost_plugins_zip_inspect',
  'papihost_plugins_install',
  'papihost_plugins_enable',
  'papihost_plugins_disable',
  'papihost_plugins_set_settings',
  'papihost_plugins_rollback',
  'papihost_plugins_uninstall',
  'papihost_plugins_events',
  'papihost_plugins_test',
  'papihost_plugins_mcp_tools',
  'papihost_plugins_mcp_call',
  'papihost_plugins_set_domain_scope',
  'papihost_plugins_registry_list',
  'papihost_plugins_check_updates',
] as const;

const MARIADB_ADMIN_TOOLS = [
  'papihost_mariadb_capabilities',
  'papihost_mariadb_list',
  'papihost_mariadb_upsert',
  'papihost_mariadb_delete',
  'papihost_mariadb_test',
  'papihost_mariadb_grants_list',
  'papihost_mariadb_grants_set',
  'papihost_mariadb_grants_revoke',
  'papihost_mariadb_tables',
  'papihost_mariadb_describe',
  'papihost_mariadb_query',
] as const;

const MARIADB_WORKSPACE_TOOLS = [
  'papihost_workspace_mariadb_list',
  'papihost_workspace_mariadb_query',
  'papihost_workspace_mariadb_batch',
] as const;

test('admin scope lists all 173 MCP tools (including 25 domain/form, 21 plugin, 14 MariaDB, 24 v1.4, 29 Agent Hub, 8 v1.7 VFS sync/batch/copy/share, 11 v1.8 collab/changelog, 9 v1.8.1 tools), 10 prompts, and plugin/host/hub/mcp resources', async () => {
  assert.equal(MCP_TOOLS.length, 173);
  assert.equal(MCP_PROMPTS.length, 10);

  const toolsRes = await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    'test-admin',
    ADMIN_SCOPE
  );
  assert.ok(toolsRes && !toolsRes.error);
  const tools = (toolsRes.result as {
    tools: Array<{
      name: string;
      annotations?: { readOnlyHint: boolean; destructiveHint: boolean };
      outputSchema?: { type: string };
    }>;
  }).tools;
  assert.equal(tools.length, 173);
  assert.ok(tools.every((t) => Boolean(t.annotations) && t.outputSchema?.type === 'object'));

  const toolNames = new Set(tools.map((t) => t.name));
  for (const required of [
    'papihost_whoami',
    'papihost_server_status',
    'papihost_email_status',
    'papihost_schedules_tick',
    'papihost_heartbeat_stats',
    'papihost_notfound_stats',
    'papihost_notfound_compact',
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
    'papihost_workspace_db_query_readonly',
    'papihost_workspace_db_batch',
    'papihost_workspace_db_info',
    'papihost_workspace_db_backup_to_vfs',
    'papihost_workspace_vfs_list',
    'papihost_workspace_vfs_read',
    'papihost_workspace_vfs_write',
    'papihost_workspace_vfs_write_batch',
    'papihost_workspace_vfs_delete',
    'papihost_workspace_vfs_export',
    'papihost_workspace_vfs_import',
    'papihost_workspace_vfs_stat',
    'papihost_workspace_vfs_move',
    'papihost_workspace_vfs_search',
    'papihost_workspace_vfs_presign_download',
    'papihost_workspace_vfs_presign_upload',
    'papihost_workspace_vfs_changes',
    'papihost_workspace_vfs_stat_batch',
    'papihost_workspace_vfs_presign_download_batch',
    'papihost_workspace_vfs_presign_upload_batch',
    'papihost_workspace_vfs_copy',
    'papihost_workspace_share_create',
    'papihost_workspace_share_list',
    'papihost_workspace_share_revoke',
    'papihost_workspace_kv_get',
    'papihost_workspace_kv_set',
    'papihost_workspace_kv_incr',
    'papihost_workspace_kv_delete',
    'papihost_workspace_kv_list',
    'papihost_workspace_schedule_create',
    'papihost_workspace_schedule_list',
    'papihost_workspace_schedule_delete',
    'papihost_workspace_schedule_runs',
    'papihost_workspace_schedule_run_now',
    'papihost_workspace_schedule_replay',
    'papihost_workspace_webhook_send',
    ...ALL_25_DOMAIN_AND_FORM_TOOLS,
    ...PLUGIN_TOOLS,
    ...MARIADB_ADMIN_TOOLS,
    ...MARIADB_WORKSPACE_TOOLS,
  ]) {
    assert.ok(toolNames.has(required), `Missing expected MCP tool: ${required}`);
  }

  // Verify exact parity with PHP McpServer.php + Actions/*ActionGroup.php modules
  const phpMcp = readPhpSrcFile('src/McpServer.php');
  assert.ok(phpMcp);
  const allPhpToolDefs: string[] = [
    ...Array.from(phpMcp.content.matchAll(/\$this->toolDef\(\s*'([^']+)'/g), (m) => m[1]),
  ];
  for (const groupRel of [
    'src/Actions/DomainsActionGroup.php',
    'src/Actions/PluginsActionGroup.php',
    'src/Actions/HubActionGroup.php',
    'src/Actions/MariaDbActionGroup.php',
    'src/Actions/WorkspaceActionGroup.php',
  ]) {
    const groupFile = readPhpSrcFile(groupRel);
    assert.ok(groupFile, `Missing ${groupRel}`);
    allPhpToolDefs.push(
      ...Array.from(groupFile.content.matchAll(/ToolSpec::def\(\s*'([^']+)'/g), (m) => m[1])
    );
  }

  // Verify exact parity for all papihost_domains_* and papihost_forms_* tools
  const phpDomainAndFormTools = allPhpToolDefs
    .filter((name) => name.startsWith('papihost_domains_') || name.startsWith('papihost_forms_'))
    .sort();
  const nextDomainAndFormTools = MCP_TOOLS.map((t) => t.name)
    .filter((name) => name.startsWith('papihost_domains_') || name.startsWith('papihost_forms_'))
    .sort();
  assert.equal(phpDomainAndFormTools.length, 25);
  assert.deepEqual(nextDomainAndFormTools, phpDomainAndFormTools);

  // Verify exact parity for all 14 MariaDB tools (11 admin + 3 workspace)
  const phpMariaDbTools = allPhpToolDefs
    .filter((name) => name.startsWith('papihost_mariadb_') || name.startsWith('papihost_workspace_mariadb_'))
    .sort();
  const nextMariaDbTools = MCP_TOOLS.map((t) => t.name)
    .filter((name) => name.includes('mariadb_'))
    .sort();
  assert.equal(phpMariaDbTools.length, 14);
  assert.deepEqual(nextMariaDbTools, phpMariaDbTools);

  // Verify all 19 native PHP papihost_plugins_* tools exist in Control Plane MCP_TOOLS
  const phpPluginTools = allPhpToolDefs
    .filter((name) => name.startsWith('papihost_plugins_'))
    .sort();
  assert.equal(phpPluginTools.length, 19);
  for (const name of phpPluginTools) {
    assert.ok(toolNames.has(name), `Control plane MCP missing native PHP plugin tool: ${name}`);
  }

  const promptsRes = await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 2, method: 'prompts/list' },
    'test-admin',
    ADMIN_SCOPE
  );
  assert.ok(promptsRes && !promptsRes.error);
  const prompts = (promptsRes.result as { prompts: Array<{ name: string }> }).prompts;
  assert.equal(prompts.length, 10);
  assert.ok(prompts.some((p) => p.name === 'upgrade-project-from-zip'));
  assert.ok(prompts.some((p) => p.name === 'manage-plugin-lifecycle'));
  assert.ok(prompts.some((p) => p.name === 'onboard-project-agent'));

  const resourcesRes = await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 3, method: 'resources/list' },
    'test-admin',
    ADMIN_SCOPE
  );
  assert.ok(resourcesRes && !resourcesRes.error);
  const resources = (resourcesRes.result as { resources: Array<{ uri: string }> }).resources;
  assert.ok(resources.some((r) => r.uri === 'papihost://hosts'));
  assert.ok(resources.some((r) => r.uri === 'papihost://plugins/examples'));
  assert.ok(resources.some((r) => r.uri === 'papihost://php-src/src/WorkspaceManager.php'));

  const examplesResource = await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri: 'papihost://plugins/examples' } },
    'test-admin',
    ADMIN_SCOPE
  );
  assert.ok(examplesResource && !examplesResource.error);
  const exContents = (examplesResource.result as { contents: Array<{ text: string }> }).contents;
  const exParsed = JSON.parse(exContents[0].text) as { examples: Array<{ slug: string }> };
  assert.equal(exParsed.examples.length, 19);
  assert.ok(exParsed.examples.some((e) => e.slug === 'site-app-starter'));
  assert.ok(exParsed.examples.some((e) => e.slug === 'status-portal-site'));
  assert.ok(exParsed.examples.some((e) => e.slug === 'docs-kb-site'));
  assert.ok(exParsed.examples.some((e) => e.slug === 'client-portal-site'));
});

test('member scope restricts tools, resources, and prompts strictly to member workspace & shared Agent Hub (blocks admin domain/form/plugin/MariaDB/hub-admin tools)', async () => {
  const noEmailTools = getPermittedToolsForScope(MEMBER_SCOPE_NO_EMAIL).map((t) => t.name);
  assert.equal(noEmailTools.length, 82);
  assert.ok(
    noEmailTools.every(
      (name) =>
        name === 'papihost_get_member' ||
        name === 'papihost_whoami' ||
        name === 'papihost_server_status' ||
        name === 'papihost_hub_digest' ||
        name === 'papihost_hub_activity' ||
        name === 'papihost_schema_changelog' ||
        name.startsWith('papihost_workspace_') ||
        name.startsWith('papihost_kb_') ||
        name.startsWith('papihost_features_') ||
        name.startsWith('papihost_project_') ||
        name.startsWith('papihost_handoff_') ||
        name.startsWith('papihost_agent_inbox_') ||
        name.startsWith('papihost_github_') ||
        name.startsWith('papihost_ci_')
    )
  );
  assert.ok(noEmailTools.includes('papihost_workspace_vfs_write_batch'));
  assert.ok(noEmailTools.includes('papihost_workspace_vfs_presign_upload'));
  assert.ok(noEmailTools.includes('papihost_workspace_vfs_changes'));
  assert.ok(noEmailTools.includes('papihost_workspace_vfs_stat_batch'));
  assert.ok(noEmailTools.includes('papihost_workspace_vfs_presign_download_batch'));
  assert.ok(noEmailTools.includes('papihost_workspace_vfs_presign_upload_batch'));
  assert.ok(noEmailTools.includes('papihost_workspace_vfs_copy'));
  assert.ok(noEmailTools.includes('papihost_workspace_share_create'));
  assert.ok(noEmailTools.includes('papihost_workspace_share_list'));
  assert.ok(noEmailTools.includes('papihost_workspace_share_revoke'));
  assert.ok(noEmailTools.includes('papihost_workspace_mariadb_list'));
  assert.ok(noEmailTools.includes('papihost_workspace_mariadb_query'));
  assert.ok(noEmailTools.includes('papihost_workspace_mariadb_batch'));
  assert.ok(noEmailTools.includes('papihost_workspace_kv_incr'));
  assert.ok(noEmailTools.includes('papihost_workspace_schedule_create'));
  assert.ok(noEmailTools.includes('papihost_workspace_schedule_replay'));
  assert.ok(noEmailTools.includes('papihost_kb_search'));
  assert.ok(noEmailTools.includes('papihost_features_request'));
  assert.ok(noEmailTools.includes('papihost_schema_changelog'));
  assert.ok(noEmailTools.includes('papihost_project_register'));
  assert.ok(noEmailTools.includes('papihost_handoff_create'));
  assert.ok(noEmailTools.includes('papihost_agent_inbox_list'));
  assert.ok(noEmailTools.includes('papihost_github_manifest'));
  assert.ok(noEmailTools.includes('papihost_github_repo_tree'));
  assert.ok(noEmailTools.includes('papihost_github_read_file'));
  assert.ok(noEmailTools.includes('papihost_github_readme'));
  assert.ok(noEmailTools.includes('papihost_project_doc_publish'));
  assert.ok(noEmailTools.includes('papihost_project_doc_list'));
  assert.ok(noEmailTools.includes('papihost_project_doc_get'));
  assert.ok(noEmailTools.includes('papihost_ci_status_list'));
  assert.ok(noEmailTools.includes('papihost_ci_status_get'));
  assert.equal(noEmailTools.includes('papihost_kb_review'), false);
  assert.equal(noEmailTools.includes('papihost_kb_review_batch'), false);
  assert.equal(noEmailTools.includes('papihost_features_triage'), false);
  assert.equal(noEmailTools.includes('papihost_hub_storage_status'), false);
  assert.equal(noEmailTools.includes('papihost_hub_storage_configure'), false);
  assert.equal(noEmailTools.includes('papihost_send_email'), false);
  assert.equal(noEmailTools.includes('papihost_email_status'), false);
  assert.equal(noEmailTools.includes('papihost_list_hosts'), false);
  assert.equal(noEmailTools.includes('papihost_create_member'), false);

  const withEmailTools = getPermittedToolsForScope(MEMBER_SCOPE_WITH_EMAIL).map((t) => t.name);
  assert.equal(withEmailTools.length, 84);
  assert.ok(withEmailTools.includes('papihost_send_email'));
  assert.ok(withEmailTools.includes('papihost_email_status'));

  for (const adminOnlyTool of [
    ...ALL_25_DOMAIN_AND_FORM_TOOLS,
    ...PLUGIN_TOOLS,
    ...MARIADB_ADMIN_TOOLS,
  ]) {
    assert.equal(
      noEmailTools.includes(adminOnlyTool),
      false,
      `${adminOnlyTool} must not be exposed to member scope (no email)`
    );
    assert.equal(
      withEmailTools.includes(adminOnlyTool),
      false,
      `${adminOnlyTool} must not be exposed to member scope (with email)`
    );
  }

  const resourcesList = await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 10, method: 'resources/list' },
    'test-member',
    MEMBER_SCOPE_NO_EMAIL
  );
  assert.ok(resourcesList && !resourcesList.error);
  const memberResourceUris = (
    resourcesList.result as { resources: Array<{ uri: string }> }
  ).resources.map((r) => r.uri);
  assert.deepEqual(memberResourceUris, [
    'mcp://health',
    'papihost://standards/onboarding',
    'papihost://standards',
    'papihost://feature-requests',
    'mcp://quotas',
    'mcp://sqlite/databases',
  ]);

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
    [
      'inspect-member-workspace',
      'onboard-project-agent',
      'publish-best-practice',
      'propose-platform-feature',
    ]
  );

  const deniedPrompt = await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 13, method: 'prompts/get', params: { name: 'deploy-php-site' } },
    'test-member',
    MEMBER_SCOPE_NO_EMAIL
  );
  assert.ok(deniedPrompt && deniedPrompt.error);
});

test('member scope blocks forbidden tools (including all 25 domain/form tools), cross-host access, and cross-member access', async () => {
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

  // Every single one of the 25 multi-domain & domain-forms tools must be denied for member scope
  let invokedBackend = false;
  for (const toolName of ALL_25_DOMAIN_AND_FORM_TOOLS) {
    const denied = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: `deny-${toolName}`,
        method: 'tools/call',
        params: { name: toolName, arguments: { host: 'launch.example.com' } },
      },
      'test-member-rbac',
      MEMBER_SCOPE_WITH_EMAIL,
      {
        invokeAgent: async () => {
          invokedBackend = true;
          throw new Error('Must never invoke PHP backend for denied member tool');
        },
      }
    );
    const result = denied?.result as { isError?: boolean; content: Array<{ text: string }> };
    assert.equal(result.isError, true, `Expected ${toolName} to be denied for member scope`);
    assert.match(result.content[0].text, /Access denied/i);
  }
  assert.equal(invokedBackend, false);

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

test('admin scope routes all 25 domain and form tools to their exact PHP actions and payloads without leaking host_id', async () => {
  const cases: Array<{
    tool: string;
    args: Record<string, unknown>;
    expectedAction: string;
    expectedPayload: Record<string, unknown>;
  }> = [
    {
      tool: 'papihost_domains_list',
      args: { host_id: 'host-1', search: 'launch', mode: 'zip_site' },
      expectedAction: 'domains.list',
      expectedPayload: { search: 'launch', mode: 'zip_site' },
    },
    {
      tool: 'papihost_domains_get',
      args: { host_id: 'host-1', host: 'launch.example.com', include_html: true },
      expectedAction: 'domains.get',
      expectedPayload: { host: 'launch.example.com', include_html: true },
    },
    {
      tool: 'papihost_domains_upsert',
      args: {
        host_id: 'host-1',
        host: 'launch.example.com',
        mode: 'proxy',
        enabled: true,
        aliases: ['www.launch.example.com'],
        canonical_redirect: true,
        proxy_target_url: 'https://origin.example.com',
        proxy_path_mode: 'passthrough',
      },
      expectedAction: 'domains.upsert',
      expectedPayload: {
        host: 'launch.example.com',
        mode: 'proxy',
        enabled: true,
        aliases: ['www.launch.example.com'],
        canonical_redirect: true,
        proxy_target_url: 'https://origin.example.com',
        proxy_path_mode: 'passthrough',
      },
    },
    {
      tool: 'papihost_domains_delete',
      args: { host_id: 'host-1', host: 'launch.example.com' },
      expectedAction: 'domains.delete',
      expectedPayload: { host: 'launch.example.com' },
    },
    {
      tool: 'papihost_domains_get_html',
      args: { host_id: 'host-1', host: 'launch.example.com' },
      expectedAction: 'domains.html.get',
      expectedPayload: { host: 'launch.example.com' },
    },
    {
      tool: 'papihost_domains_set_html',
      args: { host_id: 'host-1', host: 'launch.example.com', html: '<h1>Hello</h1>' },
      expectedAction: 'domains.html.set',
      expectedPayload: { host: 'launch.example.com', html: '<h1>Hello</h1>' },
    },
    {
      tool: 'papihost_domains_purge_cache',
      args: { host_id: 'host-1', host: 'launch.example.com' },
      expectedAction: 'domains.cache.purge',
      expectedPayload: { host: 'launch.example.com' },
    },
    {
      tool: 'papihost_domains_test_proxy',
      args: { host_id: 'host-1', proxy_target_url: 'https://origin.example.com', timeout_sec: 5 },
      expectedAction: 'domains.test_proxy',
      expectedPayload: { proxy_target_url: 'https://origin.example.com', timeout_sec: 5 },
    },
    {
      tool: 'papihost_domains_zip_stage',
      args: {
        host_id: 'host-1',
        chunk_index: 0,
        total_chunks: 1,
        chunk_base64: 'UEsFBg==',
        sha256: 'abc123',
      },
      expectedAction: 'domains.zip.stage',
      expectedPayload: {
        upload_id: '',
        chunk_index: 0,
        total_chunks: 1,
        chunk_base64: 'UEsFBg==',
        sha256: 'abc123',
      },
    },
    {
      tool: 'papihost_domains_zip_fetch_url',
      args: { host_id: 'host-1', url: 'https://github.com/org/site', branch: 'main' },
      expectedAction: 'domains.zip.fetch_url',
      expectedPayload: { url: 'https://github.com/org/site', branch: 'main' },
    },
    {
      tool: 'papihost_domains_zip_inspect',
      args: { host_id: 'host-1', upload_id: 'dzip_001', zip_docroot: 'dist' },
      expectedAction: 'domains.zip.inspect',
      expectedPayload: { upload_id: 'dzip_001', zip_docroot: 'dist' },
    },
    {
      tool: 'papihost_domains_zip_publish',
      args: {
        host_id: 'host-1',
        host: 'site.example.com',
        upload_id: 'dzip_001',
        zip_docroot: 'dist',
        zip_spa_fallback: true,
      },
      expectedAction: 'domains.zip.publish',
      expectedPayload: {
        host: 'site.example.com',
        upload_id: 'dzip_001',
        zip_docroot: 'dist',
        zip_spa_fallback: true,
      },
    },
    {
      tool: 'papihost_domains_zip_set_docroot',
      args: { host_id: 'host-1', host: 'site.example.com', zip_docroot: 'public', zip_spa_fallback: false },
      expectedAction: 'domains.zip.docroot',
      expectedPayload: { host: 'site.example.com', zip_docroot: 'public', zip_spa_fallback: false },
    },
    {
      tool: 'papihost_domains_plugin_site_deploy',
      args: {
        host_id: 'host-1',
        host: 'notes.example.com',
        upload_id: 'pzip_001',
        mount_prefix: '/api',
        isolated_storage: 'per_domain',
        dynamic_fallback: true,
      },
      expectedAction: 'domains.plugin_site.deploy',
      expectedPayload: {
        host: 'notes.example.com',
        actor: 'mcp:admin-test',
        upload_id: 'pzip_001',
        mount_prefix: '/api',
        isolated_storage: 'per_domain',
        dynamic_fallback: true,
      },
    },
    {
      tool: 'papihost_domains_plugin_site_bind',
      args: {
        host_id: 'host-1',
        host: 'notes.example.com',
        plugin_slug: 'site-app-starter',
        plugin_version: '1.0.0',
        mount_prefix: '/api',
        isolated_storage: 'per_domain',
      },
      expectedAction: 'domains.plugin_site.bind',
      expectedPayload: {
        host: 'notes.example.com',
        plugin_slug: 'site-app-starter',
        actor: 'mcp:admin-test',
        plugin_version: '1.0.0',
        mount_prefix: '/api',
        isolated_storage: 'per_domain',
      },
    },
    {
      tool: 'papihost_domains_plugin_site_rollback',
      args: { host_id: 'host-1', host: 'notes.example.com' },
      expectedAction: 'domains.plugin_site.rollback',
      expectedPayload: { host: 'notes.example.com', actor: 'mcp:admin-test' },
    },
    {
      tool: 'papihost_forms_schema',
      args: { host_id: 'host-1' },
      expectedAction: 'domains.forms.schema',
      expectedPayload: {},
    },
    {
      tool: 'papihost_forms_capabilities',
      args: { host_id: 'host-1' },
      expectedAction: 'domains.forms.capabilities',
      expectedPayload: {},
    },
    {
      tool: 'papihost_forms_validate',
      args: { host_id: 'host-1', spec: { schema_version: '1.0', id: 'contact' } },
      expectedAction: 'domains.forms.validate',
      expectedPayload: { spec: { schema_version: '1.0', id: 'contact' } },
    },
    {
      tool: 'papihost_forms_list',
      args: { host_id: 'host-1', host: 'site.example.com' },
      expectedAction: 'domains.forms.list',
      expectedPayload: { host: 'site.example.com' },
    },
    {
      tool: 'papihost_forms_get',
      args: { host_id: 'host-1', host: 'site.example.com', form_id: 'contact' },
      expectedAction: 'domains.forms.get',
      expectedPayload: { host: 'site.example.com', form_id: 'contact' },
    },
    {
      tool: 'papihost_forms_upsert',
      args: {
        host_id: 'host-1',
        host: 'site.example.com',
        spec: { schema_version: '1.0', id: 'contact' },
      },
      expectedAction: 'domains.forms.upsert',
      expectedPayload: {
        host: 'site.example.com',
        spec: { schema_version: '1.0', id: 'contact' },
      },
    },
    {
      tool: 'papihost_forms_delete',
      args: { host_id: 'host-1', host: 'site.example.com', form_id: 'contact', include_synced: true },
      expectedAction: 'domains.forms.delete',
      expectedPayload: { host: 'site.example.com', form_id: 'contact', include_synced: true },
    },
    {
      tool: 'papihost_forms_sync',
      args: { host_id: 'host-1', host: 'site.example.com', form_ids: ['contact', 'waitlist'] },
      expectedAction: 'domains.forms.sync',
      expectedPayload: { host: 'site.example.com', form_ids: ['contact', 'waitlist'] },
    },
    {
      tool: 'papihost_forms_submissions',
      args: { host_id: 'host-1', host: 'site.example.com', form_id: 'contact', limit: 25, offset: 5 },
      expectedAction: 'domains.forms.submissions',
      expectedPayload: { host: 'site.example.com', form_id: 'contact', limit: 25, offset: 5 },
    },
  ];

  assert.equal(cases.length, 25);

  for (const tc of cases) {
    const calls: Array<{
      hostId: string;
      action: string;
      payload: Record<string, unknown>;
      actor: string;
    }> = [];

    const res = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: tc.tool,
        method: 'tools/call',
        params: { name: tc.tool, arguments: tc.args },
      },
      'mcp:admin-test',
      ADMIN_SCOPE,
      {
        invokeAgent: async (hostId, action, payload = {}, actor = 'console-admin') => {
          calls.push({ hostId, action, payload, actor });
          return {
            ok: true,
            action,
            data: { echoedAction: action },
            httpStatus: 200,
            latencyMs: 5,
            transport: 'mcp',
          };
        },
      }
    );

    assert.ok(res && !res.error, `Unexpected RPC error for ${tc.tool}`);
    const result = res.result as { isError?: boolean; content: Array<{ text: string }> };
    assert.equal(result.isError, false, `Expected success result for ${tc.tool}`);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].hostId, 'host-1');
    assert.equal(calls[0].action, tc.expectedAction);
    assert.equal(calls[0].actor, 'mcp:admin-test');
    assert.deepEqual(calls[0].payload, tc.expectedPayload);
    assert.equal('host_id' in calls[0].payload, false, `host_id must not leak into PHP payload for ${tc.tool}`);
  }
});

test('read-only host guard blocks all 14 mutating domain/form tools cleanly and records activity', async () => {
  const prevConfig = process.env.PAPIHOST_CONFIG;
  const hostId = 'env-ro-guard-host';
  const actor = `mcp:ro-guard-${Date.now()}`;

  process.env.PAPIHOST_CONFIG = JSON.stringify({
    host: {
      id: hostId,
      name: 'RO Production Host',
      url: 'https://ro.example.com',
      key: 'pk_ro_test_1234',
      secret: 'secret_0123456789abcdef',
      ro: true,
    },
  });

  const mutatingDomainAndFormTools: Array<{
    tool: string;
    action: string;
    args: Record<string, unknown>;
  }> = [
    {
      tool: 'papihost_domains_upsert',
      action: 'domains.upsert',
      args: { host_id: hostId, host: 'launch.example.com', mode: 'single_html' },
    },
    {
      tool: 'papihost_domains_delete',
      action: 'domains.delete',
      args: { host_id: hostId, host: 'launch.example.com' },
    },
    {
      tool: 'papihost_domains_set_html',
      action: 'domains.html.set',
      args: { host_id: hostId, host: 'launch.example.com', html: '<h1>Hi</h1>' },
    },
    {
      tool: 'papihost_domains_purge_cache',
      action: 'domains.cache.purge',
      args: { host_id: hostId, host: 'launch.example.com' },
    },
    {
      tool: 'papihost_domains_zip_stage',
      action: 'domains.zip.stage',
      args: { host_id: hostId, chunk_index: 0, total_chunks: 1, chunk_base64: 'UEsFBg==' },
    },
    {
      tool: 'papihost_domains_zip_fetch_url',
      action: 'domains.zip.fetch_url',
      args: { host_id: hostId, url: 'https://github.com/org/repo' },
    },
    {
      tool: 'papihost_domains_zip_publish',
      action: 'domains.zip.publish',
      args: { host_id: hostId, host: 'site.example.com', upload_id: 'dzip_1' },
    },
    {
      tool: 'papihost_domains_zip_set_docroot',
      action: 'domains.zip.docroot',
      args: { host_id: hostId, host: 'site.example.com', zip_docroot: 'dist' },
    },
    {
      tool: 'papihost_domains_plugin_site_deploy',
      action: 'domains.plugin_site.deploy',
      args: { host_id: hostId, host: 'notes.example.com', upload_id: 'pzip_1' },
    },
    {
      tool: 'papihost_domains_plugin_site_bind',
      action: 'domains.plugin_site.bind',
      args: { host_id: hostId, host: 'notes.example.com', plugin_slug: 'site-app-starter' },
    },
    {
      tool: 'papihost_domains_plugin_site_rollback',
      action: 'domains.plugin_site.rollback',
      args: { host_id: hostId, host: 'notes.example.com' },
    },
    {
      tool: 'papihost_forms_upsert',
      action: 'domains.forms.upsert',
      args: { host_id: hostId, host: 'site.example.com', spec: { schema_version: '1.0', id: 'contact' } },
    },
    {
      tool: 'papihost_forms_delete',
      action: 'domains.forms.delete',
      args: { host_id: hostId, host: 'site.example.com', form_id: 'contact' },
    },
    {
      tool: 'papihost_forms_sync',
      action: 'domains.forms.sync',
      args: { host_id: hostId, host: 'site.example.com' },
    },
  ];

  try {
    for (const tc of mutatingDomainAndFormTools) {
      // Invoke WITHOUT overriding invokeAgent so the real callPhpAgent read-only guard executes
      const res = await handleMcpJsonRpc(
        {
          jsonrpc: '2.0',
          id: `ro-${tc.tool}`,
          method: 'tools/call',
          params: { name: tc.tool, arguments: tc.args },
        },
        actor,
        ADMIN_SCOPE
      );

      assert.ok(res && !res.error, `Read-only rejection for ${tc.tool} must return MCP tool error, not JSON-RPC exception`);
      const result = res.result as { isError?: boolean; content: Array<{ text: string }> };
      assert.equal(result.isError, true, `Expected ${tc.tool} to fail on read-only host`);
      assert.match(result.content[0].text, /marked read-only/i);
    }

    // Confirm all 11 blocked write attempts were logged in activity history
    const activity = listActivity().filter((entry) => entry.actor === actor && entry.hostId === hostId);
    const loggedActions = new Set(activity.map((entry) => entry.action));
    for (const tc of mutatingDomainAndFormTools) {
      assert.ok(
        loggedActions.has(tc.action),
        `Expected activity log entry for read-only blocked action "${tc.action}"`
      );
      const match = activity.find((entry) => entry.action === tc.action);
      assert.equal(match?.status, 'error');
      assert.match(match?.detail || '', /read-only/i);
    }
  } finally {
    if (prevConfig === undefined) {
      delete process.env.PAPIHOST_CONFIG;
    } else {
      process.env.PAPIHOST_CONFIG = prevConfig;
    }
  }
});

test('admin scope routes plugin tools to exact PHP plugins.* actions and manage-plugin-lifecycle prompt renders safely', async () => {
  const pluginCases: Array<{
    tool: string;
    args: Record<string, unknown>;
    expectedAction: string;
  }> = [
    { tool: 'papihost_plugins_list', args: { host_id: 'host-1' }, expectedAction: 'plugins.list' },
    {
      tool: 'papihost_plugins_zip_fetch_url',
      args: {
        host_id: 'host-1',
        url: 'https://github.com/org/repo',
        ref: 'v1.0.0',
        credential_id: 'github-private',
      },
      expectedAction: 'plugins.zip.fetch_url',
    },
    {
      tool: 'papihost_plugins_install',
      args: {
        host_id: 'host-1',
        upload_id: 'pzip_1',
        activate: false,
        signature: 'a'.repeat(128),
        signature_key_id: 'org-release-2026',
      },
      expectedAction: 'plugins.install',
    },
    {
      tool: 'papihost_plugins_test',
      args: { host_id: 'host-1', slug: 'security-headers' },
      expectedAction: 'plugins.test',
    },
    {
      tool: 'papihost_plugins_mcp_call',
      args: { host_id: 'host-1', tool_name: 'plugin_seo_redirects_list', arguments: {} },
      expectedAction: 'plugins.mcp.call',
    },
    {
      tool: 'papihost_plugins_set_domain_scope',
      args: {
        host_id: 'host-1',
        slug: 'maintenance-banner',
        domain_scope_mode: 'allowlist',
        scoped_domains: ['launch.example.com'],
      },
      expectedAction: 'plugins.scope.set',
    },
    {
      tool: 'papihost_plugins_registry_list',
      args: { host_id: 'host-1', refresh: true, search: 'security' },
      expectedAction: 'plugins.registry.list',
    },
    {
      tool: 'papihost_plugins_check_updates',
      args: { host_id: 'host-1', refresh: true },
      expectedAction: 'plugins.updates.check',
    },
  ];

  for (const tc of pluginCases) {
    const calls: Array<{ hostId: string; action: string; payload: Record<string, unknown> }> = [];
    const res = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: tc.tool,
        method: 'tools/call',
        params: { name: tc.tool, arguments: tc.args },
      },
      'mcp:plugin-test',
      ADMIN_SCOPE,
      {
        invokeAgent: async (hostId, action, payload = {}) => {
          calls.push({ hostId, action, payload });
          return {
            ok: true,
            action,
            data: { ok: true },
            httpStatus: 200,
            latencyMs: 3,
            transport: 'mcp',
          };
        },
      }
    );
    assert.ok(res && !res.error, `Unexpected RPC error for ${tc.tool}`);
    const result = res.result as { isError?: boolean };
    assert.equal(result.isError, false);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].action, tc.expectedAction);
    assert.equal('host_id' in calls[0].payload, false);
  }

  const promptRes = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'prompt-plugin',
      method: 'prompts/get',
      params: {
        name: 'manage-plugin-lifecycle',
        arguments: { source: 'https://github.com/acme/seo-redirects-plugin' },
      },
    },
    'mcp:plugin-test',
    ADMIN_SCOPE
  );
  assert.ok(promptRes && !promptRes.error);
  const messages = (promptRes.result as { messages: Array<{ content: { text: string } }> }).messages;
  assert.ok(messages.length >= 1);
  assert.match(messages[0].content.text, /seo-redirects-plugin/);

  // Verify papihost://plugins/registry MCP resource returns valid papihost.plugin_registry/v1 JSON
  const regRes = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'res-registry',
      method: 'resources/read',
      params: { uri: 'papihost://plugins/registry' },
    },
    'mcp:plugin-test',
    ADMIN_SCOPE
  );
  assert.ok(regRes && !regRes.error);
  const regContents = (regRes.result as { contents: Array<{ text: string }> }).contents;
  assert.equal(regContents.length, 1);
  const regJson = JSON.parse(regContents[0].text) as { schema: string; plugins: unknown[] };
  assert.equal(regJson.schema, 'papihost.plugin_registry/v1');
  assert.equal(regJson.plugins.length, 19);
});

test('MariaDB MCP tools route admin and workspace actions accurately and enforce member isolation', async () => {
  const adminCases: Array<{
    tool: string;
    args: Record<string, unknown>;
    expectedAction: string;
    expectedPayload: Record<string, unknown>;
  }> = [
    {
      tool: 'papihost_mariadb_capabilities',
      args: { host_id: 'host-1' },
      expectedAction: 'db.mariadb.capabilities',
      expectedPayload: {},
    },
    {
      tool: 'papihost_mariadb_list',
      args: { host_id: 'host-1' },
      expectedAction: 'db.mariadb.list',
      expectedPayload: {},
    },
    {
      tool: 'papihost_mariadb_grants_set',
      args: {
        host_id: 'host-1',
        database_alias: 'shop_prod',
        target_type: 'site',
        target_id: 'shop.applh.com',
        permission: 'read_write',
        table_prefix: 'shop_',
        max_rows: 5000,
      },
      expectedAction: 'db.mariadb.grants.set',
      expectedPayload: {
        database_alias: 'shop_prod',
        target_type: 'site',
        target_id: 'shop.applh.com',
        permission: 'read_write',
        table_prefix: 'shop_',
        max_rows: 5000,
      },
    },
    {
      tool: 'papihost_mariadb_grants_list',
      args: { host_id: 'host-1', target_type: 'workspace', target_id: 'mem_alice' },
      expectedAction: 'db.mariadb.grants.list',
      expectedPayload: { target_type: 'workspace', target_id: 'mem_alice' },
    },
    {
      tool: 'papihost_mariadb_grants_revoke',
      args: {
        host_id: 'host-1',
        database_alias: 'shop_prod',
        target_type: 'workspace',
        target_id: 'mem_alice',
      },
      expectedAction: 'db.mariadb.grants.revoke',
      expectedPayload: {
        database_alias: 'shop_prod',
        target_type: 'workspace',
        target_id: 'mem_alice',
      },
    },
    {
      tool: 'papihost_mariadb_query',
      args: {
        host_id: 'host-1',
        alias: 'shop_prod',
        sql: 'SELECT * FROM orders LIMIT 5',
        params: [],
        max_rows: 50,
      },
      expectedAction: 'db.mariadb.query',
      expectedPayload: {
        alias: 'shop_prod',
        sql: 'SELECT * FROM orders LIMIT 5',
        params: [],
        max_rows: 50,
      },
    },
  ];

  for (const tc of adminCases) {
    const calls: Array<{ hostId: string; action: string; payload: Record<string, unknown> }> = [];
    const res = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: tc.tool,
        method: 'tools/call',
        params: { name: tc.tool, arguments: tc.args },
      },
      'mcp:mariadb-admin',
      ADMIN_SCOPE,
      {
        invokeAgent: async (hostId, action, payload = {}) => {
          calls.push({ hostId, action, payload });
          return { ok: true, action, data: { ok: true }, httpStatus: 200, latencyMs: 4 };
        },
      }
    );
    assert.ok(res && !res.error);
    assert.equal((res.result as { isError?: boolean }).isError, false);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].action, tc.expectedAction);
    assert.deepEqual(calls[0].payload, tc.expectedPayload);
    assert.equal('host_id' in calls[0].payload, false);
  }

  // Member token can list & query their own granted MariaDB aliases (member_id automatically pinned)
  const memberCalls: Array<{ hostId: string; action: string; payload: Record<string, unknown> }> = [];
  const memberListRes = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'ws-mdb-list',
      method: 'tools/call',
      params: { name: 'papihost_workspace_mariadb_list', arguments: {} },
    },
    'mcp:member-alice',
    MEMBER_SCOPE_NO_EMAIL,
    {
      invokeAgent: async (hostId, action, payload = {}) => {
        memberCalls.push({ hostId, action, payload });
        return { ok: true, action, data: { count: 1, databases: [] }, httpStatus: 200, latencyMs: 3 };
      },
    }
  );
  assert.ok(memberListRes && !memberListRes.error);
  assert.equal((memberListRes.result as { isError?: boolean }).isError, false);
  assert.equal(memberCalls[0].hostId, 'host-alpha');
  assert.equal(memberCalls[0].action, 'workspace.mariadb.list');
  assert.deepEqual(memberCalls[0].payload, { member_id: 'mem_alice' });

  const memberQueryRes = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'ws-mdb-query',
      method: 'tools/call',
      params: {
        name: 'papihost_workspace_mariadb_query',
        arguments: { alias: 'analytics_ro', mode: 'tables' },
      },
    },
    'mcp:member-alice',
    MEMBER_SCOPE_NO_EMAIL,
    {
      invokeAgent: async (hostId, action, payload = {}) => {
        memberCalls.push({ hostId, action, payload });
        return { ok: true, action, data: { tables: [] }, httpStatus: 200, latencyMs: 3 };
      },
    }
  );
  assert.ok(memberQueryRes && !memberQueryRes.error);
  assert.equal((memberQueryRes.result as { isError?: boolean }).isError, false);
  assert.equal(memberCalls[1].action, 'workspace.mariadb.query');
  assert.equal(memberCalls[1].payload.member_id, 'mem_alice');
  assert.equal(memberCalls[1].payload.alias, 'analytics_ro');

  // Member token cannot query another member's MariaDB grants or invoke admin MariaDB tools
  const crossMemberMdb = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'ws-mdb-cross',
      method: 'tools/call',
      params: {
        name: 'papihost_workspace_mariadb_list',
        arguments: { member_id: 'mem_bob' },
      },
    },
    'mcp:member-alice',
    MEMBER_SCOPE_NO_EMAIL
  );
  const crossResult = crossMemberMdb?.result as { isError?: boolean; content: Array<{ text: string }> };
  assert.equal(crossResult.isError, true);
  assert.match(crossResult.content[0].text, /scoped exclusively to member/i);

  const adminMdbDenied = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'admin-mdb-denied',
      method: 'tools/call',
      params: { name: 'papihost_mariadb_grants_set', arguments: {} },
    },
    'mcp:member-alice',
    MEMBER_SCOPE_NO_EMAIL
  );
  const deniedRes = adminMdbDenied?.result as { isError?: boolean; content: Array<{ text: string }> };
  assert.equal(deniedRes.isError, true);
  assert.match(deniedRes.content[0].text, /Access denied/i);
});

test('MCP v1.8.1 supports whoami, server_status, camelCase aliases, scoped policies, resource templates, and mcp://health', async () => {
  const initRes = await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 'v15-init', method: 'initialize', params: {} },
    'test-admin',
    ADMIN_SCOPE
  );
  assert.ok(initRes && !initRes.error);
  assert.equal(
    (initRes.result as { serverInfo: { version: string } }).serverInfo.version,
    '1.8.1'
  );

  const whoamiRes = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'v15-whoami',
      method: 'tools/call',
      params: { name: 'papihost_whoami', arguments: {} },
    },
    'mcp-member:mem_alice',
    MEMBER_SCOPE_NO_EMAIL,
    { policy: { read_only: true, allowed_dbs: ['main'] } }
  );
  assert.ok(whoamiRes && !whoamiRes.error);
  const whoamiResult = whoamiRes.result as {
    isError: boolean;
    structuredContent: { serverVersion: string; tier: string; policy: { read_only?: boolean } };
  };
  assert.equal(whoamiResult.isError, false);
  assert.equal(whoamiResult.structuredContent.serverVersion, '1.8.1');
  assert.equal(whoamiResult.structuredContent.tier, 'member');
  assert.equal(whoamiResult.structuredContent.policy.read_only, true);

  const statusRes = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'v15-status',
      method: 'tools/call',
      params: { name: 'papihost_server_status', arguments: {} },
    },
    'test-admin',
    ADMIN_SCOPE
  );
  assert.ok(statusRes && !statusRes.error);
  const statusResult = statusRes.result as {
    isError: boolean;
    structuredContent: {
      ok: boolean;
      version: string;
      latest_breaking_change_version: string;
      capabilities: {
        kvStore: boolean;
        vfsIncrementalSync: boolean;
        vfsBatchOps: boolean;
        vfsRevocableShares: boolean;
        vfsSafeInlinePreview: boolean;
        hubProjectProfiles: boolean;
        hubHandoffs: boolean;
        hubProjectInbox: boolean;
        toolSchemaChangelog: boolean;
        githubPublicReader: boolean;
        projectDocIndex: boolean;
        ciStatusIngest: boolean;
        perProjectAttribution: boolean;
        syncCapabilitiesQuotas: boolean;
      };
    };
  };
  assert.equal(statusResult.structuredContent.ok, true);
  assert.equal(statusResult.structuredContent.version, '1.8.1');
  assert.equal(statusResult.structuredContent.latest_breaking_change_version, '1.6.1');
  assert.equal(statusResult.structuredContent.capabilities.kvStore, true);
  assert.equal(statusResult.structuredContent.capabilities.vfsIncrementalSync, true);
  assert.equal(statusResult.structuredContent.capabilities.vfsBatchOps, true);
  assert.equal(statusResult.structuredContent.capabilities.vfsRevocableShares, true);
  assert.equal(statusResult.structuredContent.capabilities.vfsSafeInlinePreview, true);
  assert.equal(statusResult.structuredContent.capabilities.hubProjectProfiles, true);
  assert.equal(statusResult.structuredContent.capabilities.hubHandoffs, true);
  assert.equal(statusResult.structuredContent.capabilities.hubProjectInbox, true);
  assert.equal(statusResult.structuredContent.capabilities.toolSchemaChangelog, true);
  assert.equal(statusResult.structuredContent.capabilities.githubPublicReader, true);
  assert.equal(statusResult.structuredContent.capabilities.projectDocIndex, true);
  assert.equal(statusResult.structuredContent.capabilities.ciStatusIngest, true);
  assert.equal(statusResult.structuredContent.capabilities.perProjectAttribution, true);
  assert.equal(statusResult.structuredContent.capabilities.syncCapabilitiesQuotas, true);

  // camelCase + shorthand alias normalization forwarded to PHP action
  const forwarded: Array<{ action: string; payload: Record<string, unknown> }> = [];
  const aliasRes = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'v14-alias',
      method: 'tools/call',
      params: {
        name: 'papihost_workspace_db_batch',
        arguments: {
          db: 'analytics',
          dryRun: true,
          autoCreate: true,
          statements: [{ sql: 'SELECT 1' }],
        },
      },
    },
    'mcp-member:mem_alice',
    MEMBER_SCOPE_NO_EMAIL,
    {
      invokeAgent: async (_hostId, action, payload = {}) => {
        forwarded.push({ action, payload });
        return { ok: true, action, data: { rolled_back: true }, httpStatus: 200, latencyMs: 2 };
      },
    }
  );
  assert.ok(aliasRes && !aliasRes.error);
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0].action, 'workspace.db.batch');
  assert.equal(forwarded[0].payload.db_name, 'analytics');
  assert.equal(forwarded[0].payload.dry_run, true);
  assert.equal(forwarded[0].payload.auto_create, true);

  // Scoped policy enforcement blocks disallowed write
  const policyBlocked = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'v14-policy',
      method: 'tools/call',
      params: {
        name: 'papihost_workspace_kv_set',
        arguments: { key: 'a', value: 'b' },
      },
    },
    'mcp-member:mem_alice',
    MEMBER_SCOPE_NO_EMAIL,
    { policy: { read_only: true } }
  );
  const policyResult = policyBlocked?.result as {
    isError: boolean;
    structuredContent: { code: string };
  };
  assert.equal(policyResult.isError, true);
  assert.equal(policyResult.structuredContent.code, 'FORBIDDEN');

  // Resource templates + mcp://health
  const templatesRes = await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 'v14-tpl', method: 'resources/templates/list' },
    'mcp-member:mem_alice',
    MEMBER_SCOPE_NO_EMAIL
  );
  const templates = (
    templatesRes?.result as { resourceTemplates: Array<{ uriTemplate: string }> }
  ).resourceTemplates;
  assert.deepEqual(
    templates.map((t) => t.uriTemplate),
    ['mcp://sqlite/{db}/schema', 'mcp://vfs/{path}', 'papihost://standards/{slug}']
  );

  const healthResource = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'v14-health',
      method: 'resources/read',
      params: { uri: 'mcp://health' },
    },
    'mcp-member:mem_alice',
    MEMBER_SCOPE_NO_EMAIL
  );
  assert.ok(healthResource && !healthResource.error);
  const healthText = (
    healthResource.result as { contents: Array<{ text: string }> }
  ).contents[0].text;
  const parsedHealth = JSON.parse(healthText) as {
    version: string;
    latest_breaking_change_version: string;
  };
  assert.equal(parsedHealth.version, '1.8.1');
  assert.equal(parsedHealth.latest_breaking_change_version, '1.6.1');
});

test('Agent Hub MCP tools, onboarding resource, and prompts enforce member/admin boundaries', async () => {
  const onboardingRes = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'hub-onboard',
      method: 'resources/read',
      params: { uri: 'papihost://standards/onboarding' },
    },
    'mcp-member:mem_alice',
    MEMBER_SCOPE_NO_EMAIL
  );
  assert.ok(onboardingRes && !onboardingRes.error);
  const bundle = JSON.parse(
    (onboardingRes.result as { contents: Array<{ text: string }> }).contents[0].text
  ) as { count: number; standards: Array<{ trust_level: string }> };
  assert.ok(bundle.count >= 1);
  assert.ok(bundle.standards.every((s) => s.trust_level === 'verified'));

  const blockedAdminHub = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'hub-deny-storage',
      method: 'tools/call',
      params: { name: 'papihost_hub_storage_configure', arguments: { driver: 'sqlite' } },
    },
    'mcp-member:mem_alice',
    MEMBER_SCOPE_NO_EMAIL
  );
  const blockedResult = blockedAdminHub?.result as { isError: boolean };
  assert.equal(blockedResult.isError, true);

  const blockedBatchReview = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'hub-deny-review-batch',
      method: 'tools/call',
      params: {
        name: 'papihost_kb_review_batch',
        arguments: {
          dry_run: true,
          items: [{ slug: 'ionos-nfs-safe-sqlite-delete-mode', trust_level: 'verified' }],
        },
      },
    },
    'mcp-member:mem_alice',
    MEMBER_SCOPE_NO_EMAIL
  );
  assert.equal((blockedBatchReview?.result as { isError: boolean }).isError, true);

  const adminBatchReviewDryRun = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'hub-admin-review-batch',
      method: 'tools/call',
      params: {
        name: 'papihost_kb_review_batch',
        arguments: {
          dryRun: true,
          items: [{ slug: 'non-existent-std', trustLevel: 'verified' }],
        },
      },
    },
    'test-admin',
    ADMIN_SCOPE
  );
  assert.ok(adminBatchReviewDryRun && !adminBatchReviewDryRun.error);
  const batchDryPayload = (
    adminBatchReviewDryRun.result as { isError: boolean; structuredContent: { dry_run: boolean; error_count: number } }
  );
  assert.equal(batchDryPayload.isError, false);
  assert.equal(batchDryPayload.structuredContent.dry_run, true);
  assert.equal(batchDryPayload.structuredContent.error_count, 1);

  const promptRes = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'hub-prompt',
      method: 'prompts/get',
      params: {
        name: 'onboard-project-agent',
        arguments: { project_name: 'billing-portal', stack: 'php8' },
      },
    },
    'mcp-member:mem_alice',
    MEMBER_SCOPE_NO_EMAIL
  );
  assert.ok(promptRes && !promptRes.error);
  const msg = (
    promptRes.result as { messages: Array<{ content: { text: string } }> }
  ).messages[0].content.text;
  assert.ok(msg.includes('papihost_hub_digest'));
});

test('papihost_workspace_vfs_write_batch is exposed to member tokens and enforces allowed_vfs_prefixes and read_only policies', async () => {
  const memberToolsRes = await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 'batch-list', method: 'tools/list' },
    'mcp-member:mem_alice',
    MEMBER_SCOPE_NO_EMAIL
  );
  assert.ok(memberToolsRes && !memberToolsRes.error);
  const memberToolNames = new Set(
    (memberToolsRes.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name)
  );
  assert.ok(
    memberToolNames.has('papihost_workspace_vfs_write_batch'),
    'Member scope should include papihost_workspace_vfs_write_batch'
  );

  // Prefix-restricted token must reject batch if ANY file falls outside allowed_vfs_prefixes
  const deniedPrefixRes = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'batch-prefix-deny',
      method: 'tools/call',
      params: {
        name: 'papihost_workspace_vfs_write_batch',
        arguments: {
          files: [
            { path: 'templates/a.html', content: '<h1>A</h1>' },
            { path: 'private/secret.txt', content: 'denied' },
          ],
        },
      },
    },
    'mcp-member:mem_alice',
    MEMBER_SCOPE_NO_EMAIL,
    { policy: { capabilities: ['vfs'], allowed_vfs_prefixes: ['templates/'] } }
  );
  const deniedPrefixResult = deniedPrefixRes?.result as {
    isError: boolean;
    structuredContent?: { code?: string };
  };
  assert.equal(deniedPrefixResult.isError, true);
  assert.equal(deniedPrefixResult.structuredContent?.code, 'FORBIDDEN');

  // Read-only token blocks non-dry-run batch writes
  const deniedRoRes = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'batch-ro-deny',
      method: 'tools/call',
      params: {
        name: 'papihost_workspace_vfs_write_batch',
        arguments: {
          files: [{ path: 'templates/a.html', content: '<h1>A</h1>' }],
        },
      },
    },
    'mcp-member:mem_alice',
    MEMBER_SCOPE_NO_EMAIL,
    { policy: { read_only: true } }
  );
  const deniedRoResult = deniedRoRes?.result as {
    isError: boolean;
    structuredContent?: { code?: string };
  };
  assert.equal(deniedRoResult.isError, true);
  assert.equal(deniedRoResult.structuredContent?.code, 'FORBIDDEN');
});

test('workspace schedule tools forward idempotency_key, status filter, reset_dead_letter, and replay parameters cleanly', async () => {
  const calls: Array<{ hostId: string; action: string; payload: Record<string, unknown> }> = [];
  const invokeAgent = async (hostId: string, action: string, payload: Record<string, unknown> = {}) => {
    calls.push({ hostId, action, payload });
    return { ok: true, action, data: { ok: true }, httpStatus: 200, latencyMs: 2, transport: 'mcp' as const };
  };

  await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'sched-create',
      method: 'tools/call',
      params: {
        name: 'papihost_workspace_schedule_create',
        arguments: {
          name: 'Hourly Sync',
          url: 'https://example.com/hook',
          intervalSeconds: 120,
          idempotencyKey: 'hourly-sync-key',
          maxRetries: 2,
          dryRun: true,
        },
      },
    },
    'mcp-member:mem_alice',
    MEMBER_SCOPE_NO_EMAIL,
    { invokeAgent }
  );

  await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'sched-list',
      method: 'tools/call',
      params: {
        name: 'papihost_workspace_schedule_list',
        arguments: { status: 'dead_letter' },
      },
    },
    'mcp-member:mem_alice',
    MEMBER_SCOPE_NO_EMAIL,
    { invokeAgent }
  );

  await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'sched-run-now',
      method: 'tools/call',
      params: {
        name: 'papihost_workspace_schedule_run_now',
        arguments: { scheduleId: 'sch_abc123', resetDeadLetter: true, dryRun: true },
      },
    },
    'mcp-member:mem_alice',
    MEMBER_SCOPE_NO_EMAIL,
    { invokeAgent }
  );

  await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'sched-replay',
      method: 'tools/call',
      params: {
        name: 'papihost_workspace_schedule_replay',
        arguments: { scheduleId: 'sch_abc123', runImmediately: false, dryRun: true },
      },
    },
    'mcp-member:mem_alice',
    MEMBER_SCOPE_NO_EMAIL,
    { invokeAgent }
  );

  assert.equal(calls.length, 4);
  assert.equal(calls[0].action, 'workspace.schedule.create');
  assert.equal(calls[0].payload.member_id, 'mem_alice');
  assert.equal(calls[0].payload.idempotency_key, 'hourly-sync-key');
  assert.equal(calls[0].payload.max_retries, 2);
  assert.equal(calls[0].payload.dry_run, true);

  assert.equal(calls[1].action, 'workspace.schedule.list');
  assert.deepEqual(calls[1].payload, { member_id: 'mem_alice', status: 'dead_letter' });

  assert.equal(calls[2].action, 'workspace.schedule.run_now');
  assert.deepEqual(calls[2].payload, {
    member_id: 'mem_alice',
    schedule_id: 'sch_abc123',
    reset_dead_letter: true,
    dry_run: true,
  });

  assert.equal(calls[3].action, 'workspace.schedule.replay');
  assert.deepEqual(calls[3].payload, {
    member_id: 'mem_alice',
    schedule_id: 'sch_abc123',
    run_immediately: false,
    dry_run: true,
  });
});

test('papihost_workspace_vfs_presign_upload forwards camelCase options and enforces read_only + allowed_vfs_prefixes policies', async () => {
  const calls: Array<{ action: string; payload: Record<string, unknown> }> = [];
  const invokeAgent = async (
    _hostId: string,
    action: string,
    payload: Record<string, unknown> = {}
  ) => {
    calls.push({ action, payload });
    return {
      ok: true,
      action,
      httpStatus: 200,
      latencyMs: 2,
      transport: 'mcp' as const,
      data: {
        member_id: payload.member_id,
        path: payload.path,
        method: 'PUT',
        relative_url: '/workspace/mem_alice/upload?path=media%2Fhero.png&exp=9999999999&sig=abc',
      },
    };
  };

  const okRes = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'vfs-presign-up-ok',
      method: 'tools/call',
      params: {
        name: 'papihost_workspace_vfs_presign_upload',
        arguments: {
          path: 'media/hero.png',
          expiresInSeconds: 600,
          maxBytes: 1048576,
          expectedSha256: 'a'.repeat(64),
          overwrite: false,
        },
      },
    },
    'mcp-member:mem_alice',
    MEMBER_SCOPE_NO_EMAIL,
    { invokeAgent, policy: { allowed_vfs_prefixes: ['media/'] } }
  );

  assert.equal((okRes as { result?: { isError?: boolean } }).result?.isError, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].action, 'workspace.vfs.presign_upload');
  assert.deepEqual(calls[0].payload, {
    member_id: 'mem_alice',
    path: 'media/hero.png',
    expires_in_seconds: 600,
    max_bytes: 1048576,
    expected_sha256: 'a'.repeat(64),
    overwrite: false,
  });

  // Read-only token must be blocked from minting presigned upload URLs
  const roRes = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'vfs-presign-up-ro',
      method: 'tools/call',
      params: {
        name: 'papihost_workspace_vfs_presign_upload',
        arguments: { path: 'media/hero.png' },
      },
    },
    'mcp-member:mem_alice',
    MEMBER_SCOPE_NO_EMAIL,
    { invokeAgent, policy: { read_only: true } }
  );
  assert.equal((roRes as { result?: { isError?: boolean } }).result?.isError, true);

  // Prefix outside allowed_vfs_prefixes must be blocked
  const prefixRes = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'vfs-presign-up-prefix',
      method: 'tools/call',
      params: {
        name: 'papihost_workspace_vfs_presign_upload',
        arguments: { path: 'secrets/private.png' },
      },
    },
    'mcp-member:mem_alice',
    MEMBER_SCOPE_NO_EMAIL,
    { invokeAgent, policy: { allowed_vfs_prefixes: ['media/'] } }
  );
  assert.equal((prefixRes as { result?: { isError?: boolean } }).result?.isError, true);
  assert.equal(calls.length, 1);
});

test('v1.6.1 strict unknown-argument validation rejects unexpected keys with JSON-RPC -32602', async () => {
  const calls: Array<{ action: string; payload: Record<string, unknown> }> = [];
  const invokeAgent = async (_hostId: string, action: string, payload: Record<string, unknown> = {}) => {
    calls.push({ action, payload });
    return { ok: true, action, data: { valid: true }, httpStatus: 200, latencyMs: 2 };
  };

  // Passing `code` instead of `php_code` to papihost_plugins_validate must fail with -32602 before invoking agent
  const badValidate = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'v161-bad-validate',
      method: 'tools/call',
      params: {
        name: 'papihost_plugins_validate',
        arguments: { code: '<?php exec("id");' },
      },
    },
    'test-admin',
    ADMIN_SCOPE,
    { invokeAgent }
  );
  assert.ok(badValidate?.error, 'Expected JSON-RPC error for unknown `code` argument');
  assert.equal(badValidate.error.code, -32602);
  assert.match(badValidate.error.message, /php_code/);
  const errData = badValidate.error.data as {
    code: string;
    tool: string;
    unexpected_keys: string[];
    allowed_keys: string[];
  };
  assert.equal(errData.code, 'VALIDATION_ERROR');
  assert.equal(errData.tool, 'papihost_plugins_validate');
  assert.deepEqual(errData.unexpected_keys, ['code']);
  assert.ok(errData.allowed_keys.includes('php_code'));
  assert.equal(calls.length, 0);

  // Valid `php_code` succeeds and forwards cleanly
  const okValidate = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'v161-ok-validate',
      method: 'tools/call',
      params: {
        name: 'papihost_plugins_validate',
        arguments: { host_id: 'host-alpha', php_code: '<?php echo "ok";' },
      },
    },
    'test-admin',
    ADMIN_SCOPE,
    { invokeAgent }
  );
  assert.ok(okValidate && !okValidate.error);
  assert.equal((okValidate.result as { isError: boolean }).isError, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].action, 'plugins.validate');

  // Mutating tool rejects unexpected argument with -32602
  const badMutate = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'v161-bad-mutate',
      method: 'tools/call',
      params: {
        name: 'papihost_workspace_vfs_write',
        arguments: {
          path: 'notes/a.txt',
          content: 'hello',
          unexpected_flag: true,
        },
      },
    },
    'mcp-member:mem_alice',
    MEMBER_SCOPE_NO_EMAIL,
    { invokeAgent }
  );
  assert.ok(badMutate?.error);
  assert.equal(badMutate.error.code, -32602);
  const mutErrData = badMutate.error.data as { unexpected_keys: string[] };
  assert.deepEqual(mutErrData.unexpected_keys, ['unexpected_flag']);
  assert.equal(calls.length, 1);
});

test('v1.6.1 exposes consistent tools_count and SHA-256 tools_schema_hash across server_status, health resources, and hub_digest', async () => {
  const adminToolsRes = await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 'v161-list-admin', method: 'tools/list' },
    'test-admin',
    ADMIN_SCOPE
  );
  const adminToolsCount = (adminToolsRes?.result as { tools: unknown[] }).tools.length;

  const statusRes = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'v161-status',
      method: 'tools/call',
      params: { name: 'papihost_server_status', arguments: {} },
    },
    'test-admin',
    ADMIN_SCOPE
  );
  const statusData = (
    statusRes?.result as {
      structuredContent: {
        tools_count: number;
        tools_schema_hash: string;
        capabilities: { strictArgValidation: boolean };
      };
    }
  ).structuredContent;
  assert.equal(statusData.tools_count, adminToolsCount);
  assert.match(statusData.tools_schema_hash, /^[a-f0-9]{64}$/);
  assert.equal(statusData.capabilities.strictArgValidation, true);

  const mcpHealthRes = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'v161-mcp-health',
      method: 'resources/read',
      params: { uri: 'mcp://health' },
    },
    'test-admin',
    ADMIN_SCOPE
  );
  const mcpHealth = JSON.parse(
    (mcpHealthRes?.result as { contents: Array<{ text: string }> }).contents[0].text
  ) as { tools_count: number; tools_schema_hash: string };
  assert.equal(mcpHealth.tools_count, adminToolsCount);
  assert.equal(mcpHealth.tools_schema_hash, statusData.tools_schema_hash);

  const papihostHealthRes = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'v161-ph-health',
      method: 'resources/read',
      params: { uri: 'papihost://health' },
    },
    'test-admin',
    ADMIN_SCOPE
  );
  assert.ok(papihostHealthRes && !papihostHealthRes.error);
  const papihostHealth = JSON.parse(
    (papihostHealthRes.result as { contents: Array<{ text: string }> }).contents[0].text
  ) as { tools_count: number; tools_schema_hash: string };
  assert.equal(papihostHealth.tools_count, adminToolsCount);
  assert.equal(papihostHealth.tools_schema_hash, statusData.tools_schema_hash);

  const digestRes = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'v161-digest',
      method: 'tools/call',
      params: { name: 'papihost_hub_digest', arguments: {} },
    },
    'test-admin',
    ADMIN_SCOPE
  );
  const digestData = (
    digestRes?.result as {
      structuredContent: { tools_count: number; tools_schema_hash: string };
    }
  ).structuredContent;
  assert.equal(digestData.tools_count, adminToolsCount);
  assert.equal(digestData.tools_schema_hash, statusData.tools_schema_hash);

  // Member callers get member-scoped tools_count / tools_schema_hash on mcp://health
  // and remain blocked (-32001) on admin-only papihost://health
  const memberToolsRes = await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 'v161-list-member', method: 'tools/list' },
    'mcp-member:mem_alice',
    MEMBER_SCOPE_NO_EMAIL
  );
  const memberToolsCount = (memberToolsRes?.result as { tools: unknown[] }).tools.length;
  const memberHealth = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'v161-member-health',
      method: 'resources/read',
      params: { uri: 'mcp://health' },
    },
    'mcp-member:mem_alice',
    MEMBER_SCOPE_NO_EMAIL
  );
  const memberHealthJson = JSON.parse(
    (memberHealth?.result as { contents: Array<{ text: string }> }).contents[0].text
  ) as { tools_count: number; tools_schema_hash: string };
  assert.equal(memberHealthJson.tools_count, memberToolsCount);
  assert.match(memberHealthJson.tools_schema_hash, /^[a-f0-9]{64}$/);
  assert.notEqual(memberHealthJson.tools_schema_hash, statusData.tools_schema_hash);

  const memberBlockedPhHealth = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'v161-member-ph-health-denied',
      method: 'resources/read',
      params: { uri: 'papihost://health' },
    },
    'mcp-member:mem_alice',
    MEMBER_SCOPE_NO_EMAIL
  );
  assert.equal(memberBlockedPhHealth?.error?.code, -32001);
});

test('v1.6.1 populates workspace upload limits in mcp://quotas, papihost://quotas, and papihost_workspace_status', async () => {
  const invokeAgent = async (_hostId: string, action: string) => {
    if (action === 'workspace.status') {
      return {
        ok: true,
        action,
        httpStatus: 200,
        latencyMs: 3,
        data: {
          member_id: 'mem_alice',
          quota: {
            limit_bytes: 52428800,
            total_bytes: 1048576,
            remaining_bytes: 51380224,
            vfs_entry_count: 7,
          },
        },
      };
    }
    return { ok: true, action, httpStatus: 200, latencyMs: 1, data: {} };
  };

  for (const uri of ['mcp://quotas', 'papihost://quotas']) {
    const memberQuotaRes = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: `v161-quota-${uri}`,
        method: 'resources/read',
        params: { uri },
      },
      'mcp-member:mem_alice',
      MEMBER_SCOPE_NO_EMAIL,
      { invokeAgent }
    );
    assert.ok(memberQuotaRes && !memberQuotaRes.error, `${uri} should succeed for member`);
    const parsed = JSON.parse(
      (memberQuotaRes.result as { contents: Array<{ text: string }> }).contents[0].text
    ) as {
      max_single_file_bytes: number;
      workspace_quota_bytes: number;
      used_bytes: number;
      free_bytes: number;
      active_file_count: number;
      disallowed_extensions: string[];
      upload_limits: { max_single_file_bytes: number; disallowed_extensions: string[] };
    };
    assert.equal(parsed.max_single_file_bytes, 25 * 1024 * 1024);
    assert.equal(parsed.workspace_quota_bytes, 52428800);
    assert.equal(parsed.used_bytes, 1048576);
    assert.equal(parsed.free_bytes, 51380224);
    assert.equal(parsed.active_file_count, 7);
    assert.equal(parsed.disallowed_extensions.length, 46);
    assert.ok(parsed.disallowed_extensions.includes('php'));
    assert.equal(parsed.upload_limits.max_single_file_bytes, 25 * 1024 * 1024);
  }

  // Admin reading papihost://quotas receives host-level upload limit defaults
  const adminQuotaRes = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'v161-admin-quotas',
      method: 'resources/read',
      params: { uri: 'papihost://quotas' },
    },
    'test-admin',
    ADMIN_SCOPE
  );
  assert.ok(adminQuotaRes && !adminQuotaRes.error);
  const adminQuota = JSON.parse(
    (adminQuotaRes.result as { contents: Array<{ text: string }> }).contents[0].text
  ) as {
    max_single_file_bytes: number;
    workspace_quota_bytes: number;
    disallowed_extensions: string[];
  };
  assert.equal(adminQuota.max_single_file_bytes, 25 * 1024 * 1024);
  assert.equal(adminQuota.workspace_quota_bytes, 25 * 1024 * 1024);
  assert.equal(adminQuota.disallowed_extensions.length, 46);

  // papihost_workspace_status enriches quota + upload_limits consistently
  const wsStatusRes = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'v161-ws-status',
      method: 'tools/call',
      params: { name: 'papihost_workspace_status', arguments: {} },
    },
    'mcp-member:mem_alice',
    MEMBER_SCOPE_NO_EMAIL,
    { invokeAgent }
  );
  const wsData = (
    wsStatusRes?.result as {
      isError: boolean;
      structuredContent: {
        quota: {
          max_single_file_bytes: number;
          workspace_quota_bytes: number;
          used_bytes: number;
          free_bytes: number;
          active_file_count: number;
          disallowed_extensions: string[];
        };
        upload_limits: { max_single_file_bytes: number };
      };
    }
  ).structuredContent;
  assert.equal(wsData.quota.max_single_file_bytes, 25 * 1024 * 1024);
  assert.equal(wsData.quota.workspace_quota_bytes, 52428800);
  assert.equal(wsData.quota.used_bytes, 1048576);
  assert.equal(wsData.quota.free_bytes, 51380224);
  assert.equal(wsData.quota.active_file_count, 7);
  assert.equal(wsData.quota.disallowed_extensions.length, 46);
  assert.equal(wsData.upload_limits.max_single_file_bytes, 25 * 1024 * 1024);
});

test('v1.6.1 keeps member_id optional for member tokens and required/validated for admin tokens across all workspace tools', async () => {
  const memberTools = getPermittedToolsForScope(MEMBER_SCOPE_NO_EMAIL).filter((t) =>
    t.name.startsWith('papihost_workspace_')
  );
  const adminTools = getPermittedToolsForScope(ADMIN_SCOPE).filter((t) =>
    t.name.startsWith('papihost_workspace_')
  );
  assert.ok(memberTools.length >= 30);
  assert.equal(memberTools.length, adminTools.length);

  for (const tool of memberTools) {
    const req = Array.isArray(tool.inputSchema.required) ? tool.inputSchema.required : [];
    assert.equal(
      req.includes('member_id'),
      false,
      `Member schema for ${tool.name} must NOT require member_id`
    );
    assert.equal(
      tool.inputSchema.additionalProperties,
      false,
      `${tool.name} should declare additionalProperties: false`
    );
  }

  for (const tool of adminTools) {
    const req = Array.isArray(tool.inputSchema.required) ? tool.inputSchema.required : [];
    assert.equal(
      req.includes('member_id'),
      true,
      `Admin schema for ${tool.name} MUST require member_id`
    );
  }

  // Runtime: member token omitting member_id auto-pins to mem_alice
  const forwarded: Array<{ action: string; payload: Record<string, unknown> }> = [];
  const invokeAgent = async (_hostId: string, action: string, payload: Record<string, unknown> = {}) => {
    forwarded.push({ action, payload });
    return { ok: true, action, httpStatus: 200, latencyMs: 1, data: { ok: true } };
  };

  const memberCall = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'v161-member-omit',
      method: 'tools/call',
      params: { name: 'papihost_workspace_vfs_list', arguments: {} },
    },
    'mcp-member:mem_alice',
    MEMBER_SCOPE_NO_EMAIL,
    { invokeAgent }
  );
  assert.equal((memberCall?.result as { isError: boolean }).isError, false);
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0].payload.member_id, 'mem_alice');

  // Runtime: admin token omitting member_id is rejected with VALIDATION_ERROR
  const adminOmit = await handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 'v161-admin-omit',
      method: 'tools/call',
      params: { name: 'papihost_workspace_vfs_list', arguments: { host_id: 'host-alpha' } },
    },
    'test-admin',
    ADMIN_SCOPE,
    { invokeAgent }
  );
  const adminOmitRes = adminOmit?.result as {
    isError: boolean;
    structuredContent: { code: string; error: string };
  };
  assert.equal(adminOmitRes.isError, true);
  assert.equal(adminOmitRes.structuredContent.code, 'VALIDATION_ERROR');
  assert.match(adminOmitRes.structuredContent.error, /member_id/i);
  assert.equal(forwarded.length, 1);
});

test('v1.7.0 routes all 8 new VFS sync/batch/copy/share tools and forwards disposition + owner_member_id safely', async () => {
  const calls: Array<{ action: string; payload: Record<string, unknown> }> = [];
  const invokeAgent = async (_hostId: string, action: string, payload: Record<string, unknown> = {}) => {
    calls.push({ action, payload });
    return { ok: true, action, httpStatus: 200, latencyMs: 2, data: { ok: true } };
  };

  const cases: Array<{
    tool: string;
    args: Record<string, unknown>;
    expectedAction: string;
    expectedSubset: Record<string, unknown>;
  }> = [
    {
      tool: 'papihost_workspace_vfs_changes',
      args: { sinceCursor: '10', prefix: 'media/', limit: 50, ownerMemberId: 'mem_bob' },
      expectedAction: 'workspace.vfs.changes',
      expectedSubset: { member_id: 'mem_alice', since_cursor: '10', prefix: 'media/', limit: 50, owner_member_id: 'mem_bob' },
    },
    {
      tool: 'papihost_workspace_vfs_stat_batch',
      args: { paths: ['media/a.png', 'media/b.webp'], ownerMemberId: 'mem_bob' },
      expectedAction: 'workspace.vfs.stat_batch',
      expectedSubset: { member_id: 'mem_alice', paths: ['media/a.png', 'media/b.webp'], owner_member_id: 'mem_bob' },
    },
    {
      tool: 'papihost_workspace_vfs_presign_download_batch',
      args: { entries: [{ path: 'media/a.png', disposition: 'inline' }], ownerMemberId: 'mem_bob' },
      expectedAction: 'workspace.vfs.presign_download_batch',
      expectedSubset: { member_id: 'mem_alice', owner_member_id: 'mem_bob' },
    },
    {
      tool: 'papihost_workspace_vfs_presign_upload_batch',
      args: { entries: [{ path: 'media/new.png', maxBytes: 102400 }] },
      expectedAction: 'workspace.vfs.presign_upload_batch',
      expectedSubset: { member_id: 'mem_alice' },
    },
    {
      tool: 'papihost_workspace_vfs_copy',
      args: { sourcePath: 'media/a.png', destPath: 'archive/a.png', ttlSeconds: 3600, dryRun: true },
      expectedAction: 'workspace.vfs.copy',
      expectedSubset: {
        member_id: 'mem_alice',
        source_path: 'media/a.png',
        dest_path: 'archive/a.png',
        ttl_seconds: 3600,
        dry_run: true,
      },
    },
    {
      tool: 'papihost_workspace_share_create',
      args: { pathOrPrefix: 'media/a.png', disposition: 'inline', maxDownloads: 3, label: 'Preview', dryRun: true },
      expectedAction: 'workspace.share.create',
      expectedSubset: {
        member_id: 'mem_alice',
        path_or_prefix: 'media/a.png',
        disposition: 'inline',
        max_downloads: 3,
        label: 'Preview',
        dry_run: true,
      },
    },
    {
      tool: 'papihost_workspace_share_list',
      args: { scope: 'owned', status: 'all', limit: 25 },
      expectedAction: 'workspace.share.list',
      expectedSubset: { member_id: 'mem_alice', scope: 'owned', status: 'all', limit: 25 },
    },
    {
      tool: 'papihost_workspace_share_revoke',
      args: { id: 'shr_001', dryRun: true },
      expectedAction: 'workspace.share.revoke',
      expectedSubset: { member_id: 'mem_alice', share_id: 'shr_001', dry_run: true },
    },
    {
      tool: 'papihost_workspace_vfs_presign_download',
      args: { path: 'media/a.png', disposition: 'inline', ownerMemberId: 'mem_bob' },
      expectedAction: 'workspace.vfs.presign_download',
      expectedSubset: {
        member_id: 'mem_alice',
        path: 'media/a.png',
        disposition: 'inline',
        owner_member_id: 'mem_bob',
      },
    },
  ];

  for (const tc of cases) {
    calls.length = 0;
    const res = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: `v170-${tc.tool}`,
        method: 'tools/call',
        params: { name: tc.tool, arguments: tc.args },
      },
      'mcp-member:mem_alice',
      MEMBER_SCOPE_NO_EMAIL,
      { invokeAgent }
    );
    assert.ok(res && !res.error, `Unexpected RPC error for ${tc.tool}: ${JSON.stringify(res?.error)}`);
    assert.equal((res.result as { isError: boolean }).isError, false, `Expected success for ${tc.tool}`);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].action, tc.expectedAction);
    for (const [k, v] of Object.entries(tc.expectedSubset)) {
      assert.deepEqual(calls[0].payload[k], v, `${tc.tool} payload.${k} mismatch`);
    }
  }

  // Read-only policy blocks mutating v1.7.0 tools (non-dry-run) while permitting read-only ones
  for (const blocked of [
    { name: 'papihost_workspace_vfs_copy', arguments: { source_path: 'a.png', dest_path: 'b.png' } },
    { name: 'papihost_workspace_share_create', arguments: { path_or_prefix: 'a.png' } },
    { name: 'papihost_workspace_share_revoke', arguments: { share_id: 'shr_1' } },
  ]) {
    const roRes = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: `ro-${blocked.name}`, method: 'tools/call', params: blocked },
      'mcp-member:mem_alice',
      MEMBER_SCOPE_NO_EMAIL,
      { invokeAgent, policy: { read_only: true } }
    );
    assert.equal((roRes?.result as { isError?: boolean }).isError, true, `${blocked.name} must be blocked under read_only`);
  }
});

test('v1.8.0 end-to-end cross-project profiles, handoff threads, @mentions, project-scoped inbox, enriched digest, and schema changelog', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'papihost-v180-mcp-'));
  const prevDir = process.env.PAPIHOST_DATA_DIR;
  process.env.PAPIHOST_DATA_DIR = tmpDir;

  try {
    // 1. Register 3 project profiles
    const regCore = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 'v180-reg-core',
        method: 'tools/call',
        params: {
          name: 'papihost_project_register',
          arguments: {
            project_name: 'papihost-core',
            summary: 'Central multi-agent hosting platform and PHP MCP server.',
            stack: ['Next.js 16', 'PHP 8.1', 'SQLite'],
            tags: ['mcp', 'php8'],
            repo_url: 'https://github.com/applh/papihost',
            runtime_versions: { mcp: '1.8.0', php: '8.1' },
            exposed_contracts: ['MCP /mcp', 'Agent Hub v1.8.0'],
            current_phase: 'v1.8.0',
          },
        },
      },
      'root_admin',
      ADMIN_SCOPE
    );
    const regCoreSc = (regCore?.result as { isError: boolean; structuredContent: { saved: boolean; project: { version: number } } });
    assert.equal(regCoreSc.isError, false);
    assert.equal(regCoreSc.structuredContent.saved, true);
    assert.equal(regCoreSc.structuredContent.project.version, 1);

    await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 'v180-reg-mobant',
        method: 'tools/call',
        params: {
          name: 'papihost_project_register',
          arguments: {
            project_name: 'MOBANT',
            summary: 'Mobile client syncing VFS changes against PapiHost.',
            stack: ['React Native', 'TypeScript'],
            tags: ['mobile', 'vfs'],
          },
        },
      },
      'mcp-member:mem_alice',
      MEMBER_SCOPE_NO_EMAIL
    );

    await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 'v180-reg-servant',
        method: 'tools/call',
        params: {
          name: 'papihost_project_register',
          arguments: {
            project_name: 'SERVANT',
            summary: 'Background worker orchestrating shared projects.',
            stack: ['Node.js', 'TypeScript'],
            tags: ['worker'],
          },
        },
      },
      'mcp-member:mem_bob',
      MEMBER_SCOPE_NO_EMAIL
    );

    // Peer reading papihost-core gets untrusted_notice
    const peerGet = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 'v180-get-core',
        method: 'tools/call',
        params: { name: 'papihost_project_get', arguments: { project_name: 'PAPIHOST-CORE' } },
      },
      'mcp-member:mem_alice',
      MEMBER_SCOPE_NO_EMAIL
    );
    const peerGetSc = (peerGet?.result as {
      isError: boolean;
      structuredContent: { project: { project_name: string; untrusted_notice?: string } };
    });
    assert.equal(peerGetSc.isError, false);
    assert.equal(peerGetSc.structuredContent.project.project_name, 'papihost-core');
    assert.ok(peerGetSc.structuredContent.project.untrusted_notice);

    // Optimistic locking conflict returns CONFLICT
    const staleReg = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 'v180-reg-conflict',
        method: 'tools/call',
        params: {
          name: 'papihost_project_register',
          arguments: {
            project_name: 'papihost-core',
            summary: 'Stale concurrent update attempt.',
            expected_version: 99,
          },
        },
      },
      'root_admin',
      ADMIN_SCOPE
    );
    assert.equal((staleReg?.result as { isError: boolean }).isError, true);
    assert.equal((staleReg?.result as { structuredContent: { code: string } }).structuredContent.code, 'CONFLICT');

    // 2. Create handoff mentioning @SERVANT
    const createHnd = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 'v180-hnd-create',
        method: 'tools/call',
        params: {
          name: 'papihost_handoff_create',
          arguments: {
            from_project: 'papihost-core',
            to_projects: ['MOBANT'],
            title: 'Adopt v1.8.0 handoff & inbox contract',
            summary_markdown: 'Switch check-ins to papihost_hub_digest with for_project. FYI @SERVANT.',
            contract_json: { digest_param: 'for_project', min_version: '1.8.0' },
            acceptance_criteria: ['Uses for_project', 'Acks inbox watermark'],
          },
        },
      },
      'root_admin',
      ADMIN_SCOPE
    );
    const hndSc = (createHnd?.result as {
      isError: boolean;
      structuredContent: { created: boolean; handoff: { id: string } };
    });
    assert.equal(hndSc.isError, false);
    const handoffId = hndSc.structuredContent.handoff.id;
    assert.ok(handoffId.startsWith('hnd_'));

    // Reply with contract_patch_json shallow merge
    const replyHnd = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 'v180-hnd-reply',
        method: 'tools/call',
        params: {
          name: 'papihost_handoff_reply',
          arguments: {
            handoff_id: handoffId,
            from_project: 'MOBANT',
            message_markdown: 'Scheduled for sprint 12.',
            contract_patch_json: { mobant_eta: 'sprint-12' },
          },
        },
      },
      'mcp-member:mem_alice',
      MEMBER_SCOPE_NO_EMAIL
    );
    assert.equal((replyHnd?.result as { isError: boolean }).isError, false);
    assert.equal((replyHnd?.result as { structuredContent: { version: number } }).structuredContent.version, 2);

    const getHnd = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 'v180-hnd-get',
        method: 'tools/call',
        params: { name: 'papihost_handoff_get', arguments: { handoff_id: handoffId } },
      },
      'root_admin',
      ADMIN_SCOPE
    );
    const fullHnd = (getHnd?.result as {
      structuredContent: { handoff: { contract_json: Record<string, string>; replies: unknown[] } };
    }).structuredContent.handoff;
    assert.equal(fullHnd.contract_json.digest_param, 'for_project');
    assert.equal(fullHnd.contract_json.mobant_eta, 'sprint-12');
    assert.equal(fullHnd.replies.length, 1);

    // Status update with stale expected_version fails, valid succeeds
    const badStatus = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 'v180-hnd-bad-status',
        method: 'tools/call',
        params: {
          name: 'papihost_handoff_update_status',
          arguments: { handoff_id: handoffId, status: 'accepted', expected_version: 1 },
        },
      },
      'mcp-member:mem_alice',
      MEMBER_SCOPE_NO_EMAIL
    );
    assert.equal((badStatus?.result as { structuredContent: { code: string } }).structuredContent.code, 'CONFLICT');

    const okStatus = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 'v180-hnd-ok-status',
        method: 'tools/call',
        params: {
          name: 'papihost_handoff_update_status',
          arguments: { handoff_id: handoffId, status: 'accepted', expected_version: 2, note: 'Accepted by MOBANT' },
        },
      },
      'mcp-member:mem_alice',
      MEMBER_SCOPE_NO_EMAIL
    );
    assert.equal((okStatus?.result as { isError: boolean }).isError, false);
    assert.equal((okStatus?.result as { structuredContent: { status: string; version: number } }).structuredContent.status, 'accepted');
    assert.equal((okStatus?.result as { structuredContent: { status: string; version: number } }).structuredContent.version, 3);

    // 3. SERVANT inbox received @SERVANT mention & ack clears unread
    const servantInbox = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 'v180-inbox-servant',
        method: 'tools/call',
        params: { name: 'papihost_agent_inbox_list', arguments: { project_name: 'SERVANT', unread_only: true } },
      },
      'mcp-member:mem_bob',
      MEMBER_SCOPE_NO_EMAIL
    );
    const servantSc = (servantInbox?.result as {
      structuredContent: { unread_count: number; alerts: Array<{ alert_type: string }> };
    }).structuredContent;
    assert.ok(servantSc.unread_count >= 1);
    assert.equal(servantSc.alerts[0].alert_type, 'mention');

    await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 'v180-inbox-ack',
        method: 'tools/call',
        params: {
          name: 'papihost_agent_inbox_ack',
          arguments: { project_name: 'SERVANT', up_to_cursor: '2099-01-01T00:00:00Z' },
        },
      },
      'mcp-member:mem_bob',
      MEMBER_SCOPE_NO_EMAIL
    );

    const servantAfterAck = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 'v180-inbox-servant-after',
        method: 'tools/call',
        params: { name: 'papihost_agent_inbox_list', arguments: { project_name: 'SERVANT', unread_only: true } },
      },
      'mcp-member:mem_bob',
      MEMBER_SCOPE_NO_EMAIL
    );
    assert.equal(
      (servantAfterAck?.result as { structuredContent: { unread_count: number } }).structuredContent.unread_count,
      0
    );

    // 4. Enriched papihost_hub_digest with for_project + schema changelog parity
    const digestRes = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 'v180-digest-mobant',
        method: 'tools/call',
        params: { name: 'papihost_hub_digest', arguments: { for_project: 'MOBANT', limit: 10 } },
      },
      'mcp-member:mem_alice',
      MEMBER_SCOPE_NO_EMAIL
    );
    const digestSc = (digestRes?.result as {
      isError: boolean;
      structuredContent: {
        counts: { projects_total: number; handoffs_open: number };
        for_project: string;
        project_inbox: { unread_count: number };
        tools_schema_hash: string;
        latest_breaking_change_version: string;
      };
    });
    assert.equal(digestSc.isError, false);
    assert.equal(digestSc.structuredContent.counts.projects_total, 3);
    assert.equal(digestSc.structuredContent.counts.handoffs_open, 1);
    assert.equal(digestSc.structuredContent.for_project, 'MOBANT');
    assert.ok(digestSc.structuredContent.project_inbox.unread_count >= 1);
    assert.equal(digestSc.structuredContent.latest_breaking_change_version, '1.6.1');

    const changelogRes = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 'v180-changelog',
        method: 'tools/call',
        params: {
          name: 'papihost_schema_changelog',
          arguments: { since_hash: digestSc.structuredContent.tools_schema_hash },
        },
      },
      'mcp-member:mem_alice',
      MEMBER_SCOPE_NO_EMAIL
    );
    const changelogSc = (changelogRes?.result as {
      isError: boolean;
      structuredContent: { up_to_date: boolean; count: number; latest_breaking_change_version: string };
    });
    assert.equal(changelogSc.isError, false);
    assert.equal(changelogSc.structuredContent.up_to_date, true);
    assert.equal(changelogSc.structuredContent.count, 0);
    assert.equal(changelogSc.structuredContent.latest_breaking_change_version, '1.6.1');
  } finally {
    if (prevDir === undefined) {
      delete process.env.PAPIHOST_DATA_DIR;
    } else {
      process.env.PAPIHOST_DATA_DIR = prevDir;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v1.8.1 end-to-end quotas sync_capabilities, allowlisted GitHubRepoReader, POST /api/hub/ci-ingest fail-closed/401/413/201, and MCP tools', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const crypto = await import('node:crypto');
  const { NextRequest } = await import('next/server');
  const { POST: ciIngestPost } = await import('../../app/api/hub/ci-ingest/route');
  const {
    clearGitHubReaderCache,
    getGitHubManifest,
    listGitHubTree,
    readGitHubFile,
    getGitHubReadme,
  } = await import('./githubRepoReader');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'papihost-v181-mcp-'));
  const prevDir = process.env.PAPIHOST_DATA_DIR;
  const prevCiToken = process.env.PAPIHOST_CI_INGEST_TOKEN;
  process.env.PAPIHOST_DATA_DIR = tmpDir;
  clearGitHubReaderCache();

  try {
    // 1. mcp://quotas & papihost://quotas include sync_capabilities
    for (const uri of ['mcp://quotas', 'papihost://quotas']) {
      const res = await handleMcpJsonRpc(
        { jsonrpc: '2.0', id: `v181-q-${uri}`, method: 'resources/read', params: { uri } },
        'test-admin',
        ADMIN_SCOPE
      );
      assert.ok(res && !res.error);
      const parsed = JSON.parse(
        (res.result as { contents: Array<{ text: string }> }).contents[0].text
      ) as { sync_capabilities?: Record<string, unknown> };
      assert.ok(parsed.sync_capabilities, `${uri} must expose sync_capabilities`);
      assert.equal(parsed.sync_capabilities.storage_engine, 'zip_vfs');
      assert.equal(parsed.sync_capabilities.delta_changes, true);
      assert.equal(parsed.sync_capabilities.batch_stat, true);
      assert.equal(parsed.sync_capabilities.batch_presign_upload, true);
      assert.equal(parsed.sync_capabilities.batch_presign_download, true);
      assert.equal(parsed.sync_capabilities.revocable_shares, true);
      assert.equal(parsed.sync_capabilities.range_206, true);
      assert.equal(parsed.sync_capabilities.expected_sha256_upload, true);
      assert.equal(parsed.sync_capabilities.content_addressed_dedup, false);
    }

    // 2. Allowlisted GitHubRepoReader: ETag caching, 304 revalidation, verify_manifest_sha256, secret redaction, non-GitHub redirect rejection
    const docContent = 'Line 1\nLine 2 secret=ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890\nLine 3\n';
    const docSha = crypto.createHash('sha256').update(docContent, 'utf8').digest('hex');
    const manifestJson = JSON.stringify({
      project_name: 'demo',
      docs_index: [{ path: 'docs/guide.md', sha256: docSha }],
    });
    let fetchCount = 0;
    const mockFetch = async (url: string, init?: { headers?: Record<string, string> }) => {
      fetchCount += 1;
      if (url.endsWith('/project-manifest.json')) {
        if (init?.headers?.['If-None-Match'] === '"etag-m1"') {
          return {
            status: 304,
            headers: { get: () => '"etag-m1"' },
            arrayBuffer: async () => new ArrayBuffer(0),
          };
        }
        const b = Buffer.from(manifestJson, 'utf8');
        return {
          status: 200,
          headers: { get: (k: string) => (k.toLowerCase() === 'etag' ? '"etag-m1"' : null) },
          arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength),
        };
      }
      if (url.endsWith('/docs/guide.md')) {
        const b = Buffer.from(docContent, 'utf8');
        return {
          status: 200,
          headers: { get: (k: string) => (k.toLowerCase() === 'etag' ? '"etag-f1"' : null) },
          arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength),
        };
      }
      if (url.includes('/git/trees/')) {
        const treeBody = JSON.stringify({
          sha: 'tree123',
          tree: [
            { path: 'docs/guide.md', type: 'blob', size: 64, sha: 'a1' },
            { path: 'src/index.ts', type: 'blob', size: 120, sha: 'b2' },
          ],
        });
        const b = Buffer.from(treeBody, 'utf8');
        return {
          status: 200,
          headers: { get: () => '"etag-t1"' },
          arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength),
        };
      }
      if (url.includes('/readme')) {
        const readmeBody = JSON.stringify({
          name: 'README.md',
          encoding: 'base64',
          content: Buffer.from('# Demo Repo\nSafe readme', 'utf8').toString('base64'),
        });
        const b = Buffer.from(readmeBody, 'utf8');
        return {
          status: 200,
          headers: { get: () => '"etag-r1"' },
          arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength),
        };
      }
      return { status: 404, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) };
    };

    const m1 = await getGitHubManifest({ owner: 'applh', repo: 'papihost', ref: 'main' }, { fetchImpl: mockFetch, ttlSec: 60 });
    assert.equal(m1.cache_status, 'miss');
    assert.ok(m1.untrusted_notice);
    const m2 = await getGitHubManifest({ owner: 'applh', repo: 'papihost', ref: 'main' }, { fetchImpl: mockFetch, ttlSec: 60 });
    assert.equal(m2.cache_status, 'hit');
    assert.equal(fetchCount, 1);

    const tree = await listGitHubTree(
      { owner: 'applh', repo: 'papihost', ref: 'main', path_prefix: 'docs/' },
      { fetchImpl: mockFetch }
    );
    assert.equal(tree.count, 1);

    const fileRes = await readGitHubFile(
      { owner: 'applh', repo: 'papihost', ref: 'main', path: 'docs/guide.md', start_line: 2, max_lines: 2, verify_manifest_sha256: true },
      { fetchImpl: mockFetch }
    );
    assert.equal(fileRes.manifest_sha256_verified, true);
    assert.equal(fileRes.returned_lines, 2);
    assert.equal(String(fileRes.content).includes('ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890'), false);
    assert.ok(String(fileRes.content).includes('[REDACTED'));

    const readmeRes = await getGitHubReadme({ owner: 'applh', repo: 'papihost', ref: 'main' }, { fetchImpl: mockFetch });
    assert.ok(String(readmeRes.content).includes('# Demo Repo'));

    // Reject redirect to non-allowlisted host
    clearGitHubReaderCache();
    await assert.rejects(
      () =>
        getGitHubManifest(
          { owner: 'applh', repo: 'papihost', ref: 'main' },
          {
            fetchImpl: async () => ({
              status: 302,
              headers: { get: (k) => (k.toLowerCase() === 'location' ? 'https://evil.example/steal' : null) },
              arrayBuffer: async () => new ArrayBuffer(0),
            }),
          }
        ),
      /Forbidden outbound host/i
    );

    // 3. POST /api/hub/ci-ingest: fail-closed 503 -> 401 -> 413 -> 201 -> MCP query
    delete process.env.PAPIHOST_CI_INGEST_TOKEN;
    const res503 = await ciIngestPost(
      new NextRequest('http://localhost:3000/api/hub/ci-ingest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: 'MOBANT', status: 'passed' }),
      })
    );
    assert.equal(res503.status, 503);

    process.env.PAPIHOST_CI_INGEST_TOKEN = 'ph_ci_test_ingest_secret_value_0123456789';
    const res401 = await ciIngestPost(
      new NextRequest('http://localhost:3000/api/hub/ci-ingest', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer wrong_token_value',
        },
        body: JSON.stringify({ project: 'MOBANT', status: 'passed' }),
      })
    );
    assert.equal(res401.status, 401);

    const hugeBody = JSON.stringify({ project: 'MOBANT', status: 'failed', short_redacted_error_tail: 'x'.repeat(20_000) });
    const res413 = await ciIngestPost(
      new NextRequest('http://localhost:3000/api/hub/ci-ingest', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ph_ci_test_ingest_secret_value_0123456789',
        },
        body: hugeBody,
      })
    );
    assert.equal(res413.status, 413);

    const res201 = await ciIngestPost(
      new NextRequest('http://localhost:3000/api/hub/ci-ingest', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ph_ci_test_ingest_secret_value_0123456789',
        },
        body: JSON.stringify({
          project: 'MOBANT',
          branch: 'main',
          commit_sha: '123456abcdef',
          workflow: 'ci',
          status: 'passed',
          tests_total: 42,
          tests_passed: 42,
          tests_failed: 0,
        }),
      })
    );
    assert.equal(res201.status, 201);
    const createdCi = (await res201.json()) as { ok: boolean; run: { id: string } };
    assert.equal(createdCi.ok, true);

    // Query ingested CI run via MCP tools
    const ciListRes = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 'v181-ci-list',
        method: 'tools/call',
        params: { name: 'papihost_ci_status_list', arguments: { project: 'MOBANT' } },
      },
      'mcp-member:mem_alice',
      MEMBER_SCOPE_NO_EMAIL
    );
    const ciListSc = (ciListRes?.result as { isError: boolean; structuredContent: { count: number } });
    assert.equal(ciListSc.isError, false);
    assert.equal(ciListSc.structuredContent.count, 1);

    const ciGetRes = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 'v181-ci-get',
        method: 'tools/call',
        params: { name: 'papihost_ci_status_get', arguments: { run_id: createdCi.run.id } },
      },
      'mcp-member:mem_alice',
      MEMBER_SCOPE_NO_EMAIL
    );
    const ciGetSc = (ciGetRes?.result as { isError: boolean; structuredContent: { run: { id: string; tests_passed: number } } });
    assert.equal(ciGetSc.isError, false);
    assert.equal(ciGetSc.structuredContent.run.id, createdCi.run.id);
    assert.equal(ciGetSc.structuredContent.run.tests_passed, 42);

    // 4. MCP Project Doc publish/list/get roundtrip
    const expectedDocSha = crypto.createHash('sha256').update('# Contract v1.8.1\nReady.\n', 'utf8').digest('hex');
    const pubDocRes = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 'v181-doc-pub',
        method: 'tools/call',
        params: {
          name: 'papihost_project_doc_publish',
          arguments: {
            project_name: 'papihost-core',
            doc_type: 'contract',
            logical_path: 'contracts/v181.md',
            vfs_path: 'docs/v181.md',
            title: 'PapiHost v1.8.1 Contract',
            visibility: 'hub_members',
            expected_sha256: expectedDocSha,
          },
        },
      },
      'mcp-member:mem_alice',
      MEMBER_SCOPE_NO_EMAIL
    );
    const pubDocSc = (pubDocRes?.result as { isError: boolean; structuredContent: { published: boolean; doc: { id: string; sha256: string } } });
    assert.equal(pubDocSc.isError, false);
    assert.equal(pubDocSc.structuredContent.published, true);
    assert.equal(pubDocSc.structuredContent.doc.sha256, expectedDocSha);

    const listDocRes = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 'v181-doc-list',
        method: 'tools/call',
        params: { name: 'papihost_project_doc_list', arguments: { project_name: 'papihost-core' } },
      },
      'mcp-member:mem_alice',
      MEMBER_SCOPE_NO_EMAIL
    );
    assert.equal((listDocRes?.result as { isError: boolean; structuredContent: { count: number } }).structuredContent.count, 1);

    const getDocRes = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 'v181-doc-get',
        method: 'tools/call',
        params: { name: 'papihost_project_doc_get', arguments: { doc_id: pubDocSc.structuredContent.doc.id, include_content: false } },
      },
      'mcp-member:mem_alice',
      MEMBER_SCOPE_NO_EMAIL
    );
    assert.equal((getDocRes?.result as { isError: boolean }).isError, false);
  } finally {
    clearGitHubReaderCache();
    if (prevDir === undefined) delete process.env.PAPIHOST_DATA_DIR;
    else process.env.PAPIHOST_DATA_DIR = prevDir;
    if (prevCiToken === undefined) delete process.env.PAPIHOST_CI_INGEST_TOKEN;
    else process.env.PAPIHOST_CI_INGEST_TOKEN = prevCiToken;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});






