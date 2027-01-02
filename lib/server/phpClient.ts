import {
  getHostCredentials,
  recordActivity,
  updateHostStatus,
  type DecryptedHostCredentials,
} from './hosts';
import {
  buildSignedHeaders,
  dispatchPhpHostRequest,
  type PhpTransportKind,
} from './phpTransport';
import { validateOutboundTargetUrl } from './security';

export { buildSignedHeaders };

export const ALLOWED_PHP_ACTIONS = new Set([
  'health',
  'files.list',
  'files.read',
  'files.write',
  'files.delete',
  'files.mkdir',
  'files.search',
  'deploy.bundle',
  'deploy.zip.stage',
  'deploy.zip',
  'deploy.zip.url',
  'deploy.releases',
  'agent.upgrade',
  'agent.rollback',
  'backups.list',
  'backups.rollback',
  'db.tables',
  'db.describe',
  'db.query',
  'db.mariadb.capabilities',
  'db.mariadb.list',
  'db.mariadb.upsert',
  'db.mariadb.delete',
  'db.mariadb.test',
  'db.mariadb.grants.list',
  'db.mariadb.grants.set',
  'db.mariadb.grants.revoke',
  'db.mariadb.tables',
  'db.mariadb.describe',
  'db.mariadb.query',
  'logs.tail',
  'cron.list',
  'cron.run',
  'heartbeat.stats',
  'notfound.stats',
  'notfound.compact',
  'email.policy',
  'email.logs',
  'email.send',
  'email.status',
  'schedules.tick',
  'members.list',
  'members.get',
  'members.create',
  'members.update',
  'members.delete',
  'members.grant_admin',
  'members.revoke_admin',
  'tokens.list',
  'tokens.create',
  'tokens.revoke',
  'workspace.status',
  'workspace.db.list',
  'workspace.db.create',
  'workspace.db.drop',
  'workspace.db.query',
  'workspace.db.query_readonly',
  'workspace.db.batch',
  'workspace.db.info',
  'workspace.db.backup_to_vfs',
  'workspace.mariadb.list',
  'workspace.mariadb.query',
  'workspace.mariadb.batch',
  'workspace.vfs.list',
  'workspace.vfs.read',
  'workspace.vfs.write',
  'workspace.vfs.write_batch',
  'workspace.vfs.delete',
  'workspace.vfs.export',
  'workspace.vfs.import',
  'workspace.vfs.stat',
  'workspace.vfs.move',
  'workspace.vfs.search',
  'workspace.vfs.presign_download',
  'workspace.vfs.presign_upload',
  'workspace.kv.get',
  'workspace.kv.set',
  'workspace.kv.incr',
  'workspace.kv.delete',
  'workspace.kv.list',
  'workspace.schedule.create',
  'workspace.schedule.list',
  'workspace.schedule.delete',
  'workspace.schedule.runs',
  'workspace.schedule.run_now',
  'workspace.schedule.replay',
  'workspace.webhook.send',
  'domains.list',
  'domains.get',
  'domains.upsert',
  'domains.delete',
  'domains.html.get',
  'domains.html.set',
  'domains.cache.purge',
  'domains.test_proxy',
  'domains.zip.stage',
  'domains.zip.fetch_url',
  'domains.zip.inspect',
  'domains.zip.publish',
  'domains.zip.docroot',
  'domains.plugin_site.deploy',
  'domains.plugin_site.bind',
  'domains.plugin_site.rollback',
  'domains.forms.schema',
  'domains.forms.capabilities',
  'domains.forms.validate',
  'domains.forms.list',
  'domains.forms.get',
  'domains.forms.upsert',
  'domains.forms.delete',
  'domains.forms.sync',
  'domains.forms.submissions',
  'plugins.schema',
  'plugins.capabilities',
  'plugins.validate',
  'plugins.list',
  'plugins.get',
  'plugins.zip.stage',
  'plugins.zip.fetch_url',
  'plugins.zip.inspect',
  'plugins.install',
  'plugins.enable',
  'plugins.disable',
  'plugins.settings.set',
  'plugins.rollback',
  'plugins.uninstall',
  'plugins.events',
  'plugins.test',
  'plugins.mcp.tools',
  'plugins.mcp.call',
  'plugins.scope.set',
  'plugins.registry.list',
  'plugins.updates.check',
  'hub.storage.status',
  'hub.storage.configure',
  'hub.digest',
  'hub.activity',
  'hub.kb.search',
  'hub.kb.get',
  'hub.kb.batch_get',
  'hub.kb.export_bundle',
  'hub.kb.adoption_status',
  'hub.kb.publish',
  'hub.kb.endorse',
  'hub.kb.tags',
  'hub.kb.review',
  'hub.kb.review_batch',
  'hub.features.search',
  'hub.features.get',
  'hub.features.request',
  'hub.features.vote',
  'hub.features.comment',
  'hub.features.triage',
  'hub.schema.changelog',
  'hub.projects.register',
  'hub.projects.get',
  'hub.projects.list',
  'hub.handoffs.create',
  'hub.handoffs.list',
  'hub.handoffs.get',
  'hub.handoffs.reply',
  'hub.handoffs.update_status',
  'hub.inbox.list',
  'hub.inbox.ack',
  'hub.github.manifest',
  'hub.github.tree',
  'hub.github.read_file',
  'hub.github.readme',
  'hub.project_docs.publish',
  'hub.project_docs.list',
  'hub.project_docs.get',
  'hub.ci.list',
  'hub.ci.get',
]);

const WRITE_ACTIONS = new Set([
  'files.write',
  'files.delete',
  'files.mkdir',
  'deploy.bundle',
  'deploy.zip.stage',
  'deploy.zip',
  'deploy.zip.url',
  'agent.upgrade',
  'agent.rollback',
  'backups.rollback',
  'cron.run',
  'schedules.tick',
  'notfound.compact',
  'members.create',
  'members.update',
  'members.delete',
  'members.grant_admin',
  'members.revoke_admin',
  'tokens.create',
  'tokens.revoke',
  'workspace.db.create',
  'workspace.db.drop',
  'workspace.db.batch',
  'workspace.db.backup_to_vfs',
  'db.mariadb.upsert',
  'db.mariadb.delete',
  'db.mariadb.grants.set',
  'db.mariadb.grants.revoke',
  'workspace.mariadb.batch',
  'workspace.vfs.write',
  'workspace.vfs.write_batch',
  'workspace.vfs.delete',
  'workspace.vfs.import',
  'workspace.vfs.move',
  'workspace.kv.set',
  'workspace.kv.incr',
  'workspace.kv.delete',
  'workspace.schedule.create',
  'workspace.schedule.delete',
  'workspace.schedule.run_now',
  'workspace.schedule.replay',
  'workspace.webhook.send',
  'domains.upsert',
  'domains.delete',
  'domains.html.set',
  'domains.cache.purge',
  'domains.zip.stage',
  'domains.zip.fetch_url',
  'domains.zip.publish',
  'domains.zip.docroot',
  'domains.plugin_site.deploy',
  'domains.plugin_site.bind',
  'domains.plugin_site.rollback',
  'domains.forms.upsert',
  'domains.forms.delete',
  'domains.forms.sync',
  'plugins.zip.stage',
  'plugins.zip.fetch_url',
  'plugins.install',
  'plugins.enable',
  'plugins.disable',
  'plugins.settings.set',
  'plugins.rollback',
  'plugins.uninstall',
  'plugins.scope.set',
  'hub.storage.configure',
  'hub.kb.publish',
  'hub.kb.endorse',
  'hub.kb.review',
  'hub.kb.review_batch',
  'hub.features.request',
  'hub.features.vote',
  'hub.features.comment',
  'hub.features.triage',
  'hub.projects.register',
  'hub.handoffs.create',
  'hub.handoffs.reply',
  'hub.handoffs.update_status',
  'hub.inbox.ack',
  'hub.project_docs.publish',
]);

export interface PhpAgentResponse {
  ok: boolean;
  action?: string;
  data?: unknown;
  error?: string;
  httpStatus: number;
  latencyMs: number;
  transport?: PhpTransportKind;
}

function getDirectPhpMcpToken(): string {
  return (process.env.PAPIHOST_MCP_TOKEN || '').trim();
}

export async function callPhpAgentByCredentials(
  creds: DecryptedHostCredentials,
  action: string,
  payload: Record<string, unknown> = {},
  actor = 'console-admin'
): Promise<PhpAgentResponse> {
  if (!ALLOWED_PHP_ACTIONS.has(action)) {
    throw new Error(`Unsupported PHP agent action: ${action}`);
  }

  if (creds.readOnly && WRITE_ACTIONS.has(action)) {
    const message = `Host "${creds.name}" is marked read-only in PapiHost.`;
    recordActivity({
      actor,
      hostId: creds.id,
      hostName: creds.name,
      action,
      status: 'error',
      detail: `Blocked by read-only host guard (${message})`,
    });
    throw new Error(message);
  }

  const isLongRunning =
    action === 'deploy.zip' ||
    action === 'deploy.zip.stage' ||
    action === 'deploy.zip.url' ||
    action === 'agent.upgrade' ||
    action === 'backups.rollback' ||
    action === 'workspace.vfs.write' ||
    action === 'workspace.vfs.write_batch' ||
    action === 'workspace.vfs.read' ||
    action === 'workspace.vfs.import' ||
    action === 'workspace.vfs.export' ||
    action === 'workspace.db.backup_to_vfs' ||
    action === 'workspace.schedule.run_now' ||
    action === 'workspace.schedule.replay' ||
    action === 'workspace.webhook.send' ||
    action === 'schedules.tick' ||
    action.startsWith('domains.zip.') ||
    action.startsWith('domains.plugin_site.') ||
    action.startsWith('plugins.');
  const timeoutMs = isLongRunning ? 60000 : 15000;

  const result = await dispatchPhpHostRequest({
    endpointUrl: creds.endpointUrl,
    action,
    payload,
    apiKey: creds.apiKey,
    hmacSecret: creds.hmacSecret,
    mcpToken: getDirectPhpMcpToken(),
    timeoutMs,
    validateUrl: async (url) => {
      await validateOutboundTargetUrl(url);
    },
  });

  if (action === 'health') {
    const healthData = result.data as { php_version?: string } | undefined;
    updateHostStatus(creds.id, {
      lastStatus: result.ok ? 'online' : 'error',
      lastPhpVersion: result.ok ? healthData?.php_version : undefined,
      lastError: result.ok ? undefined : result.error || `HTTP ${result.httpStatus}`,
    });
  }

  const transportLabel = result.transport === 'mcp' ? '/mcp' : `/api/${action}`;
  recordActivity({
    actor,
    hostId: creds.id,
    hostName: creds.name,
    action,
    status: result.ok ? 'ok' : 'error',
    detail: result.ok
      ? `Completed in ${result.latencyMs} ms via ${transportLabel}`
      : `${result.error || `HTTP ${result.httpStatus}`} (${transportLabel})`,
  });

  return result;
}

export async function callPhpAgent(
  hostId: string,
  action: string,
  payload: Record<string, unknown> = {},
  actor = 'console-admin'
): Promise<PhpAgentResponse> {
  const creds = getHostCredentials(hostId);
  if (!creds) {
    return {
      ok: false,
      action,
      error: `Host "${hostId}" not found.`,
      httpStatus: 404,
      latencyMs: 0,
    };
  }
  return callPhpAgentByCredentials(creds, action, payload, actor);
}
