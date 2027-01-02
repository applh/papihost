import crypto from 'crypto';
import { buildPhpApiActionUrl, deriveDirectMcpUrl } from '../papihostUrls';

export const PHP_MCP_PROTOCOL_VERSION = '2025-03-26';

/**
 * 1-to-1 mapping from the 124 regular PapiHost actions to native PHP `/mcp` tools.
 * Note: `agent.upgrade` is intentionally excluded — self-upgrading runtime PHP
 * files always executes strictly over the HMAC-SHA256 `/api/agent.upgrade` route.
 */
export const ACTION_TO_PHP_MCP_TOOL: Readonly<Record<string, string>> = Object.freeze({
  health: 'papihost_host_health',
  'files.list': 'papihost_list_files',
  'files.read': 'papihost_read_file',
  'files.write': 'papihost_write_file',
  'files.delete': 'papihost_delete_file',
  'files.mkdir': 'papihost_mkdir',
  'files.search': 'papihost_search_files',
  'deploy.bundle': 'papihost_deploy_bundle',
  'deploy.zip.stage': 'papihost_stage_zip_chunk',
  'deploy.zip': 'papihost_upgrade_project_zip',
  'deploy.zip.url': 'papihost_upgrade_project_from_url',
  'deploy.releases': 'papihost_list_releases',
  'backups.list': 'papihost_list_backups',
  'backups.rollback': 'papihost_rollback',
  'db.tables': 'papihost_db_tables',
  'db.describe': 'papihost_db_describe',
  'db.query': 'papihost_db_query',
  'db.mariadb.capabilities': 'papihost_mariadb_capabilities',
  'db.mariadb.list': 'papihost_mariadb_list',
  'db.mariadb.upsert': 'papihost_mariadb_upsert',
  'db.mariadb.delete': 'papihost_mariadb_delete',
  'db.mariadb.test': 'papihost_mariadb_test',
  'db.mariadb.grants.list': 'papihost_mariadb_grants_list',
  'db.mariadb.grants.set': 'papihost_mariadb_grants_set',
  'db.mariadb.grants.revoke': 'papihost_mariadb_grants_revoke',
  'db.mariadb.tables': 'papihost_mariadb_tables',
  'db.mariadb.describe': 'papihost_mariadb_describe',
  'db.mariadb.query': 'papihost_mariadb_query',
  'logs.tail': 'papihost_tail_logs',
  'cron.list': 'papihost_list_cron',
  'cron.run': 'papihost_run_cron',
  'heartbeat.stats': 'papihost_heartbeat_stats',
  'notfound.stats': 'papihost_notfound_stats',
  'notfound.compact': 'papihost_notfound_compact',
  'email.policy': 'papihost_email_policy',
  'email.logs': 'papihost_list_email_logs',
  'email.send': 'papihost_send_email',
  'email.status': 'papihost_email_status',
  'schedules.tick': 'papihost_schedules_tick',
  'members.list': 'papihost_list_members',
  'members.get': 'papihost_get_member',
  'members.create': 'papihost_create_member',
  'members.update': 'papihost_update_member',
  'members.delete': 'papihost_delete_member',
  'members.grant_admin': 'papihost_grant_member_admin',
  'members.revoke_admin': 'papihost_revoke_member_admin',
  'tokens.list': 'papihost_list_php_tokens',
  'tokens.create': 'papihost_create_php_token',
  'tokens.revoke': 'papihost_revoke_php_token',
  'workspace.status': 'papihost_workspace_status',
  'workspace.db.list': 'papihost_workspace_db_list',
  'workspace.db.create': 'papihost_workspace_db_create',
  'workspace.db.drop': 'papihost_workspace_db_drop',
  'workspace.db.query': 'papihost_workspace_db_query',
  'workspace.db.query_readonly': 'papihost_workspace_db_query_readonly',
  'workspace.db.batch': 'papihost_workspace_db_batch',
  'workspace.db.info': 'papihost_workspace_db_info',
  'workspace.db.backup_to_vfs': 'papihost_workspace_db_backup_to_vfs',
  'workspace.mariadb.list': 'papihost_workspace_mariadb_list',
  'workspace.mariadb.query': 'papihost_workspace_mariadb_query',
  'workspace.mariadb.batch': 'papihost_workspace_mariadb_batch',
  'workspace.vfs.list': 'papihost_workspace_vfs_list',
  'workspace.vfs.read': 'papihost_workspace_vfs_read',
  'workspace.vfs.write': 'papihost_workspace_vfs_write',
  'workspace.vfs.write_batch': 'papihost_workspace_vfs_write_batch',
  'workspace.vfs.delete': 'papihost_workspace_vfs_delete',
  'workspace.vfs.export': 'papihost_workspace_vfs_export',
  'workspace.vfs.import': 'papihost_workspace_vfs_import',
  'workspace.vfs.stat': 'papihost_workspace_vfs_stat',
  'workspace.vfs.move': 'papihost_workspace_vfs_move',
  'workspace.vfs.search': 'papihost_workspace_vfs_search',
  'workspace.vfs.presign_download': 'papihost_workspace_vfs_presign_download',
  'workspace.vfs.presign_upload': 'papihost_workspace_vfs_presign_upload',
  'workspace.kv.get': 'papihost_workspace_kv_get',
  'workspace.kv.set': 'papihost_workspace_kv_set',
  'workspace.kv.incr': 'papihost_workspace_kv_incr',
  'workspace.kv.delete': 'papihost_workspace_kv_delete',
  'workspace.kv.list': 'papihost_workspace_kv_list',
  'workspace.schedule.create': 'papihost_workspace_schedule_create',
  'workspace.schedule.list': 'papihost_workspace_schedule_list',
  'workspace.schedule.delete': 'papihost_workspace_schedule_delete',
  'workspace.schedule.runs': 'papihost_workspace_schedule_runs',
  'workspace.schedule.run_now': 'papihost_workspace_schedule_run_now',
  'workspace.schedule.replay': 'papihost_workspace_schedule_replay',
  'workspace.webhook.send': 'papihost_workspace_webhook_send',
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
  'plugins.schema': 'papihost_plugins_schema',
  'plugins.capabilities': 'papihost_plugins_capabilities',
  'plugins.validate': 'papihost_plugins_validate',
  'plugins.list': 'papihost_plugins_list',
  'plugins.get': 'papihost_plugins_get',
  'plugins.zip.stage': 'papihost_plugins_zip_stage',
  'plugins.zip.fetch_url': 'papihost_plugins_zip_fetch_url',
  'plugins.zip.inspect': 'papihost_plugins_zip_inspect',
  'plugins.install': 'papihost_plugins_install',
  'plugins.enable': 'papihost_plugins_enable',
  'plugins.disable': 'papihost_plugins_disable',
  'plugins.settings.set': 'papihost_plugins_set_settings',
  'plugins.rollback': 'papihost_plugins_rollback',
  'plugins.uninstall': 'papihost_plugins_uninstall',
  'plugins.events': 'papihost_plugins_events',
  'plugins.test': 'papihost_plugins_test',
  'plugins.scope.set': 'papihost_plugins_set_domain_scope',
  'plugins.registry.list': 'papihost_plugins_registry_list',
  'plugins.updates.check': 'papihost_plugins_check_updates',
  'hub.storage.status': 'papihost_hub_storage_status',
  'hub.storage.configure': 'papihost_hub_storage_configure',
  'hub.digest': 'papihost_hub_digest',
  'hub.activity': 'papihost_hub_activity',
  'hub.kb.search': 'papihost_kb_search',
  'hub.kb.get': 'papihost_kb_get',
  'hub.kb.batch_get': 'papihost_kb_batch_get',
  'hub.kb.export_bundle': 'papihost_kb_export_bundle',
  'hub.kb.adoption_status': 'papihost_kb_adoption_status',
  'hub.kb.publish': 'papihost_kb_publish',
  'hub.kb.endorse': 'papihost_kb_endorse',
  'hub.kb.tags': 'papihost_kb_tags',
  'hub.kb.review': 'papihost_kb_review',
  'hub.kb.review_batch': 'papihost_kb_review_batch',
  'hub.features.search': 'papihost_features_search',
  'hub.features.get': 'papihost_features_get',
  'hub.features.request': 'papihost_features_request',
  'hub.features.vote': 'papihost_features_vote',
  'hub.features.comment': 'papihost_features_comment',
  'hub.features.triage': 'papihost_features_triage',
  'hub.schema.changelog': 'papihost_schema_changelog',
  'hub.projects.register': 'papihost_project_register',
  'hub.projects.get': 'papihost_project_get',
  'hub.projects.list': 'papihost_project_list',
  'hub.handoffs.create': 'papihost_handoff_create',
  'hub.handoffs.list': 'papihost_handoff_list',
  'hub.handoffs.get': 'papihost_handoff_get',
  'hub.handoffs.reply': 'papihost_handoff_reply',
  'hub.handoffs.update_status': 'papihost_handoff_update_status',
  'hub.inbox.list': 'papihost_agent_inbox_list',
  'hub.inbox.ack': 'papihost_agent_inbox_ack',
  'hub.github.manifest': 'papihost_github_manifest',
  'hub.github.tree': 'papihost_github_repo_tree',
  'hub.github.read_file': 'papihost_github_read_file',
  'hub.github.readme': 'papihost_github_readme',
  'hub.project_docs.publish': 'papihost_project_doc_publish',
  'hub.project_docs.list': 'papihost_project_doc_list',
  'hub.project_docs.get': 'papihost_project_doc_get',
  'hub.ci.list': 'papihost_ci_status_list',
  'hub.ci.get': 'papihost_ci_status_get',
});

export type PhpTransportKind = 'mcp' | 'api';

export interface PhpTransportResponse {
  ok: boolean;
  action: string;
  data?: unknown;
  error?: string;
  httpStatus: number;
  latencyMs: number;
  transport: PhpTransportKind;
}

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export function getPhpMcpToolName(action: string): string | null {
  return Object.prototype.hasOwnProperty.call(ACTION_TO_PHP_MCP_TOOL, action)
    ? ACTION_TO_PHP_MCP_TOOL[action]
    : null;
}

export function buildSignedHeaders(
  method: string,
  action: string,
  rawBody: string,
  apiKey: string,
  hmacSecret: string
): Record<string, string> {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = crypto.randomBytes(16).toString('hex');
  const bodyHash = crypto.createHash('sha256').update(rawBody, 'utf8').digest('hex');
  const canonical = [method.toUpperCase(), action, timestamp, nonce, bodyHash].join('\n');
  const signature = crypto
    .createHmac('sha256', hmacSecret)
    .update(canonical, 'utf8')
    .digest('hex');

  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': 'PapiHost-ControlPlane/1.0',
    'X-PapiHost-Key': apiKey,
    'X-PapiHost-Timestamp': timestamp,
    'X-PapiHost-Nonce': nonce,
    'X-PapiHost-Signature': signature,
  };
}

function redactSecret(text: string, secret: string): string {
  const clean = secret.trim();
  if (!text || clean.length < 4) return text;
  return text.split(clean).join('[REDACTED]');
}

interface McpAttemptResult {
  response: PhpTransportResponse;
  shouldFallbackToSignedApi: boolean;
}

export async function executePhpMcpAction(options: {
  mcpUrl: string;
  bearerToken: string;
  action: string;
  toolName: string;
  payload: Record<string, unknown>;
  timeoutMs: number;
  fetchImpl?: FetchLike;
}): Promise<McpAttemptResult> {
  const {
    mcpUrl,
    bearerToken,
    action,
    toolName,
    payload,
    timeoutMs,
    fetchImpl = fetch,
  } = options;

  const cleanToken = bearerToken.trim();
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const rpcBody = JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now(),
      method: 'tools/call',
      params: {
        name: toolName,
        arguments: payload,
      },
    });

    const res = await fetchImpl(mcpUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cleanToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': PHP_MCP_PROTOCOL_VERSION,
        'User-Agent': 'PapiHost-ControlPlane/1.0',
      },
      body: rpcBody,
      redirect: 'manual',
      signal: controller.signal,
    });

    const latencyMs = Date.now() - startedAt;

    if (res.status >= 300 && res.status < 400) {
      return {
        shouldFallbackToSignedApi: false,
        response: {
          ok: false,
          action,
          error: `Target PHP /mcp endpoint returned redirect (${res.status}). Configure the final canonical URL directly.`,
          httpStatus: res.status,
          latencyMs,
          transport: 'mcp',
        },
      };
    }

    // If a secondary host uses a different PHP MCP token or does not expose /mcp,
    // allow the caller to fall back cleanly to HMAC-signed /api/<action>.
    if (res.status === 401 || res.status === 404 || res.status === 405) {
      return {
        shouldFallbackToSignedApi: true,
        response: {
          ok: false,
          action,
          error: `PHP /mcp returned HTTP ${res.status}.`,
          httpStatus: res.status,
          latencyMs,
          transport: 'mcp',
        },
      };
    }

    const rawText = redactSecret(await res.text(), cleanToken);
    let rpc: {
      result?: {
        content?: Array<{ type?: string; text?: string }>;
        structuredContent?: Record<string, unknown>;
        isError?: boolean;
      };
      error?: { code?: number; message?: string };
    };

    try {
      rpc = JSON.parse(rawText);
    } catch {
      return {
        shouldFallbackToSignedApi: false,
        response: {
          ok: false,
          action,
          error: `PHP /mcp endpoint returned non-JSON response (HTTP ${res.status}). Verify public/index.php and .htaccess are uploaded and PHP 8.1+ is active.`,
          httpStatus: res.status,
          latencyMs,
          transport: 'mcp',
        },
      };
    }

    if (rpc.error) {
      return {
        shouldFallbackToSignedApi: false,
        response: {
          ok: false,
          action,
          error: redactSecret(rpc.error.message || `MCP error (HTTP ${res.status})`, cleanToken),
          httpStatus: res.ok ? 422 : res.status,
          latencyMs,
          transport: 'mcp',
        },
      };
    }

    const structured =
      rpc.result?.structuredContent &&
      typeof rpc.result.structuredContent === 'object' &&
      !Array.isArray(rpc.result.structuredContent)
        ? rpc.result.structuredContent
        : null;

    const firstText = rpc.result?.content?.find((c) => typeof c.text === 'string')?.text ?? '';
    let unwrapped: unknown = structured ?? firstText;
    if (!structured) {
      if (firstText.trim().length > 0) {
        try {
          unwrapped = JSON.parse(firstText);
        } catch {
          unwrapped = firstText;
        }
      } else {
        unwrapped = {};
      }
    }

    if (rpc.result?.isError) {
      const errObj =
        structured ??
        (unwrapped && typeof unwrapped === 'object' && !Array.isArray(unwrapped)
          ? (unwrapped as Record<string, unknown>)
          : null);
      const rawCode = typeof errObj?.code === 'string' && errObj.code.trim() ? errObj.code.trim() : '';
      const rawMsg =
        typeof errObj?.message === 'string' && errObj.message.trim().length > 0
          ? errObj.message.trim()
          : typeof errObj?.error === 'string' && errObj.error.trim().length > 0
            ? errObj.error.trim()
            : typeof unwrapped === 'string' && unwrapped.trim().length > 0
              ? unwrapped.trim()
              : `MCP tool ${toolName} returned an error.`;
      const errMsg = rawCode && !rawMsg.startsWith(`[${rawCode}]`) ? `[${rawCode}] ${rawMsg}` : rawMsg;
      return {
        shouldFallbackToSignedApi: false,
        response: {
          ok: false,
          action,
          error: redactSecret(errMsg, cleanToken),
          httpStatus: 422,
          latencyMs,
          transport: 'mcp',
        },
      };
    }

    if (!res.ok) {
      return {
        shouldFallbackToSignedApi: false,
        response: {
          ok: false,
          action,
          error: `PHP /mcp returned HTTP ${res.status}.`,
          httpStatus: res.status,
          latencyMs,
          transport: 'mcp',
        },
      };
    }

    return {
      shouldFallbackToSignedApi: false,
      response: {
        ok: true,
        action,
        data: unwrapped,
        httpStatus: res.status,
        latencyMs,
        transport: 'mcp',
      },
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const message =
      err instanceof Error && err.name === 'AbortError'
        ? `Request timed out after ${Math.round(timeoutMs / 1000)} seconds.`
        : err instanceof Error
          ? redactSecret(err.message, cleanToken)
          : 'Unknown connection error.';

    return {
      shouldFallbackToSignedApi: false,
      response: {
        ok: false,
        action,
        error: message,
        httpStatus: 502,
        latencyMs,
        transport: 'mcp',
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function executePhpSignedApiAction(options: {
  targetUrl: string;
  action: string;
  payload: Record<string, unknown>;
  apiKey: string;
  hmacSecret: string;
  timeoutMs: number;
  fetchImpl?: FetchLike;
}): Promise<PhpTransportResponse> {
  const {
    targetUrl,
    action,
    payload,
    apiKey,
    hmacSecret,
    timeoutMs,
    fetchImpl = fetch,
  } = options;

  const method = 'POST';
  const rawBody = JSON.stringify(payload);
  const headers = buildSignedHeaders(method, action, rawBody, apiKey, hmacSecret);

  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchImpl(targetUrl, {
      method,
      headers,
      body: rawBody,
      redirect: 'manual',
      signal: controller.signal,
    });

    const latencyMs = Date.now() - startedAt;

    if (res.status >= 300 && res.status < 400) {
      return {
        ok: false,
        action,
        error: `Target PHP endpoint returned redirect (${res.status}). Configure the final canonical URL directly.`,
        httpStatus: res.status,
        latencyMs,
        transport: 'api',
      };
    }

    const text = await res.text();
    let parsed: { ok?: boolean; data?: unknown; error?: string; action?: string };
    try {
      parsed = JSON.parse(text);
    } catch {
      return {
        ok: false,
        action,
        error: `PHP endpoint returned non-JSON response (HTTP ${res.status}). Verify public/index.php and .htaccess are uploaded and PHP 8.1+ is active.`,
        httpStatus: res.status,
        latencyMs,
        transport: 'api',
      };
    }

    const ok = res.ok && parsed.ok === true;
    return {
      ok,
      action: parsed.action || action,
      data: parsed.data,
      error: ok ? undefined : parsed.error || `HTTP ${res.status}`,
      httpStatus: res.status,
      latencyMs,
      transport: 'api',
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const message =
      err instanceof Error && err.name === 'AbortError'
        ? `Request timed out after ${Math.round(timeoutMs / 1000)} seconds.`
        : err instanceof Error
          ? err.message
          : 'Unknown connection error.';

    return {
      ok: false,
      action,
      error: message,
      httpStatus: 502,
      latencyMs,
      transport: 'api',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Dual-transport dispatcher for PHP shared hosts:
 *  - Regular host actions (66 native tools) -> `POST <base>/mcp` via MCP Streamable HTTP
 *    when a server-side MCP Bearer token is available (falling back to signed `/api/<action>`
 *    if no MCP token is configured or if a secondary host returns HTTP 401/404/405).
 *  - `agent.upgrade` -> ALWAYS `POST <base>/api/agent.upgrade` via HMAC-SHA256.
 */
export async function dispatchPhpHostRequest(options: {
  endpointUrl: string;
  action: string;
  payload: Record<string, unknown>;
  apiKey: string;
  hmacSecret: string;
  mcpToken?: string;
  timeoutMs: number;
  validateUrl: (url: string) => Promise<void>;
  fetchImpl?: FetchLike;
}): Promise<PhpTransportResponse> {
  const {
    endpointUrl,
    action,
    payload,
    apiKey,
    hmacSecret,
    mcpToken = '',
    timeoutMs,
    validateUrl,
    fetchImpl = fetch,
  } = options;

  const toolName = getPhpMcpToolName(action);
  const cleanMcpToken = mcpToken.trim();
  const hasSignedCreds = apiKey.trim().length > 0 && hmacSecret.trim().length > 0;

  if (toolName && cleanMcpToken.length > 0) {
    const mcpUrl = deriveDirectMcpUrl(endpointUrl);
    await validateUrl(mcpUrl);
    const attempt = await executePhpMcpAction({
      mcpUrl,
      bearerToken: cleanMcpToken,
      action,
      toolName,
      payload,
      timeoutMs,
      fetchImpl,
    });
    if (!attempt.shouldFallbackToSignedApi || !hasSignedCreds) {
      return attempt.response;
    }
  }

  const targetUrl = buildPhpApiActionUrl(endpointUrl, action);
  await validateUrl(targetUrl);
  return executePhpSignedApiAction({
    targetUrl,
    action,
    payload,
    apiKey,
    hmacSecret,
    timeoutMs,
    fetchImpl,
  });
}
