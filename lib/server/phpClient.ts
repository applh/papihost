import crypto from 'crypto';
import {
  getHostCredentials,
  recordActivity,
  updateHostStatus,
  type DecryptedHostCredentials,
} from './hosts';
import { validateOutboundTargetUrl } from './security';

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
  'backups.list',
  'backups.rollback',
  'db.tables',
  'db.describe',
  'db.query',
  'logs.tail',
  'cron.list',
  'cron.run',
  'email.policy',
  'email.logs',
  'email.send',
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
  'workspace.vfs.list',
  'workspace.vfs.read',
  'workspace.vfs.write',
  'workspace.vfs.delete',
  'workspace.vfs.export',
  'workspace.vfs.import',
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
  'backups.rollback',
  'cron.run',
  'members.create',
  'members.update',
  'members.delete',
  'members.grant_admin',
  'members.revoke_admin',
  'tokens.create',
  'tokens.revoke',
  'workspace.db.create',
  'workspace.db.drop',
  'workspace.vfs.write',
  'workspace.vfs.delete',
  'workspace.vfs.import',
]);

export interface PhpAgentResponse {
  ok: boolean;
  action?: string;
  data?: unknown;
  error?: string;
  httpStatus: number;
  latencyMs: number;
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

function buildActionUrl(endpointUrl: string, action: string): string {
  const parsed = new URL(endpointUrl);
  if (!parsed.pathname.endsWith('.php') && !parsed.pathname.includes('/api/')) {
    parsed.pathname = `${parsed.pathname.replace(/\/+$/, '')}/api.php`;
  }
  parsed.searchParams.set('action', action);
  return parsed.toString();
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
    throw new Error(`Host "${creds.name}" is marked read-only in PapiHost.`);
  }

  const targetUrl = buildActionUrl(creds.endpointUrl, action);
  await validateOutboundTargetUrl(targetUrl);

  const method = 'POST';
  const rawBody = JSON.stringify(payload);
  const headers = buildSignedHeaders(method, action, rawBody, creds.apiKey, creds.hmacSecret);

  const startedAt = Date.now();
  const controller = new AbortController();
  const isLongRunning =
    action === 'deploy.zip' ||
    action === 'deploy.zip.stage' ||
    action === 'deploy.zip.url' ||
    action === 'agent.upgrade' ||
    action === 'backups.rollback';
  const timeoutMs = isLongRunning ? 60000 : 15000;
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(targetUrl, {
      method,
      headers,
      body: rawBody,
      redirect: 'manual',
      signal: controller.signal,
    });

    const latencyMs = Date.now() - startedAt;

    if (res.status >= 300 && res.status < 400) {
      throw new Error(
        `Target PHP endpoint returned redirect (${res.status}). Configure the final canonical URL directly.`
      );
    }

    const text = await res.text();
    let parsed: { ok?: boolean; data?: unknown; error?: string; action?: string };
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(
        `PHP endpoint returned non-JSON response (HTTP ${res.status}). Verify api.php is uploaded and PHP 8.1+ is active.`
      );
    }

    const ok = res.ok && parsed.ok === true;
    if (action === 'health') {
      const healthData = parsed.data as { php_version?: string } | undefined;
      updateHostStatus(creds.id, {
        lastStatus: ok ? 'online' : 'error',
        lastPhpVersion: healthData?.php_version,
        lastError: ok ? undefined : parsed.error || `HTTP ${res.status}`,
      });
    }

    recordActivity({
      actor,
      hostId: creds.id,
      hostName: creds.name,
      action,
      status: ok ? 'ok' : 'error',
      detail: ok ? `Completed in ${latencyMs} ms` : parsed.error || `HTTP ${res.status}`,
    });

    return {
      ok,
      action: parsed.action || action,
      data: parsed.data,
      error: ok ? undefined : parsed.error || `HTTP ${res.status}`,
      httpStatus: res.status,
      latencyMs,
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const message =
      err instanceof Error && err.name === 'AbortError'
        ? `Request timed out after ${Math.round(timeoutMs / 1000)} seconds.`
        : err instanceof Error
          ? err.message
          : 'Unknown connection error.';

    if (action === 'health') {
      updateHostStatus(creds.id, {
        lastStatus: 'error',
        lastError: message,
      });
    }

    recordActivity({
      actor,
      hostId: creds.id,
      hostName: creds.name,
      action,
      status: 'error',
      detail: message,
    });

    return {
      ok: false,
      action,
      error: message,
      httpStatus: 502,
      latencyMs,
    };
  } finally {
    clearTimeout(timeout);
  }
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
