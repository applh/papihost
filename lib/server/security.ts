import crypto from 'crypto';
import dns from 'dns/promises';
import net from 'net';
import os from 'os';
import path from 'path';
import type { NextRequest } from 'next/server';
import { resolvePapiHostEnv } from './envConfig';
import { readJsonFile, writeJsonFileAtomic } from './jsonFileStore';
import { sanitizeMcpPolicy, type McpTokenPolicy } from './mcpProtocol';

export const DATA_DIR = path.join(os.tmpdir(), 'papihost-data');
const AUTH_FILE = 'auth.json';
const MCP_TOKEN_TOUCH_THROTTLE_MS = 60_000;

const globalStore = globalThis as typeof globalThis & {
  __papihostSessionKey?: Buffer;
  __papihostEncKey?: Buffer;
};

function getSessionKey(): Buffer {
  const { encryptionSeed } = resolvePapiHostEnv();
  if (encryptionSeed.length > 0) {
    return crypto.createHash('sha256').update(`session:${encryptionSeed}`).digest();
  }
  if (!globalStore.__papihostSessionKey) {
    globalStore.__papihostSessionKey = crypto.randomBytes(32);
  }
  return globalStore.__papihostSessionKey;
}

function getEncryptionKey(): Buffer {
  const { encryptionSeed } = resolvePapiHostEnv();
  if (encryptionSeed.length > 0) {
    return crypto.createHash('sha256').update(`enc:${encryptionSeed}`).digest();
  }
  if (!globalStore.__papihostEncKey) {
    globalStore.__papihostEncKey = crypto.randomBytes(32);
  }
  return globalStore.__papihostEncKey;
}

export function encryptSecret(plaintext: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptSecret(ciphertext: string): string {
  const parts = ciphertext.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted payload.');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(ivB64, 'base64url')
  );
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64url')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export function maskSecret(secret: string): string {
  if (!secret || secret.length < 8) return '••••••••';
  return `${secret.slice(0, 4)}••••${secret.slice(-4)}`;
}

// --- Admin Authentication (Env override + First-run Scrypt Bootstrap) ---

interface StoredAuthFile {
  adminHash?: string;
  adminSalt?: string;
  claimedAt?: string;
  mcpTokens: StoredMcpToken[];
}

export type McpTokenScope =
  | { kind: 'admin' }
  | {
      kind: 'member';
      hostId: string;
      memberId: string;
      allowEmail: boolean;
    };

export interface StoredMcpToken {
  id: string;
  label: string;
  prefix: string;
  hash: string;
  createdAt: string;
  lastUsedAt?: string;
  scope?: McpTokenScope;
  policy?: McpTokenPolicy;
}

function readAuthFile(): StoredAuthFile {
  return readJsonFile<StoredAuthFile>(
    DATA_DIR,
    AUTH_FILE,
    () => ({ mcpTokens: [] }),
    (raw) => {
      const parsed = (raw && typeof raw === 'object' ? raw : {}) as Partial<StoredAuthFile>;
      return {
        adminHash: typeof parsed.adminHash === 'string' ? parsed.adminHash : undefined,
        adminSalt: typeof parsed.adminSalt === 'string' ? parsed.adminSalt : undefined,
        claimedAt: typeof parsed.claimedAt === 'string' ? parsed.claimedAt : undefined,
        mcpTokens: Array.isArray(parsed.mcpTokens) ? parsed.mcpTokens : [],
      };
    }
  );
}

function writeAuthFile(data: StoredAuthFile): void {
  writeJsonFileAtomic(DATA_DIR, AUTH_FILE, data);
}

function hashPasscode(passcode: string, saltHex: string): string {
  return crypto.scryptSync(passcode, saltHex, 64).toString('hex');
}

function timingSafeEqualsString(a: string, b: string): boolean {
  const bufA = crypto.createHash('sha256').update(a).digest();
  const bufB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(bufA, bufB);
}

export function getAuthStatus(): {
  mode: 'env' | 'claimed' | 'bootstrap_required';
  envPasscodeActive: boolean;
  envMcpTokenConfigured: boolean;
  directEnvMcpTokenConfigured: boolean;
  compactConfigStatus: 'not_set' | 'valid' | 'invalid';
  compactConfigFormat?: 'phcfg' | 'json' | 'base64';
  compactConfigError?: string;
  envHostsCount: number;
  claimedAt?: string;
} {
  const {
    adminPasscode: envPass,
    mcpToken: envMcp,
    hosts: envHosts,
    compactDiagnostic,
  } = resolvePapiHostEnv();
  const directEnvMcpTokenConfigured = (process.env.PAPIHOST_MCP_TOKEN || '').trim().length > 0;
  const base = {
    envMcpTokenConfigured: envMcp.length > 0,
    directEnvMcpTokenConfigured,
    compactConfigStatus: compactDiagnostic.status,
    compactConfigFormat: compactDiagnostic.format,
    compactConfigError: compactDiagnostic.error,
    envHostsCount: envHosts.length,
  };

  if (envPass.length > 0) {
    return {
      mode: 'env',
      envPasscodeActive: true,
      ...base,
    };
  }
  const stored = readAuthFile();
  if (stored.adminHash && stored.adminSalt) {
    return {
      mode: 'claimed',
      envPasscodeActive: false,
      claimedAt: stored.claimedAt,
      ...base,
    };
  }
  return {
    mode: 'bootstrap_required',
    envPasscodeActive: false,
    ...base,
  };
}

export function claimFirstRunAdmin(passcode: string): { ok: boolean; error?: string } {
  const status = getAuthStatus();
  if (status.mode !== 'bootstrap_required') {
    return { ok: false, error: 'Admin credentials are already configured.' };
  }
  if (passcode.length < 8 || passcode.length > 128) {
    return { ok: false, error: 'Passcode must be between 8 and 128 characters.' };
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = hashPasscode(passcode, salt);
  const current = readAuthFile();
  current.adminSalt = salt;
  current.adminHash = hash;
  current.claimedAt = new Date().toISOString();
  writeAuthFile(current);
  return { ok: true };
}

export function verifyAdminPasscode(passcode: string): boolean {
  const { adminPasscode: envPass } = resolvePapiHostEnv();
  if (envPass.length > 0) {
    return timingSafeEqualsString(passcode, envPass);
  }
  const stored = readAuthFile();
  if (!stored.adminHash || !stored.adminSalt) {
    return false;
  }
  const derived = hashPasscode(passcode, stored.adminSalt);
  return crypto.timingSafeEqual(
    Buffer.from(derived, 'hex'),
    Buffer.from(stored.adminHash, 'hex')
  );
}

// --- Signed In-Memory Session Bearer Token ---

export function issueSessionToken(): { token: string; expiresAt: string } {
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const nonce = crypto.randomBytes(12).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: 'admin', exp, nonce })).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionKey())
    .update(payload)
    .digest('base64url');
  return {
    token: `ph_sess_${payload}.${sig}`,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

export function verifySessionToken(token: string | null): boolean {
  if (!token || !token.startsWith('ph_sess_')) return false;
  const raw = token.slice('ph_sess_'.length);
  const parts = raw.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expected = crypto
    .createHmac('sha256', getSessionKey())
    .update(payload)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return false;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      sub?: string;
      exp?: number;
    };
    if (parsed.sub !== 'admin' || typeof parsed.exp !== 'number') return false;
    return parsed.exp > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

export function extractBearerToken(req: NextRequest): string | null {
  const authHeader = req.headers.get('authorization');
  if (!authHeader) return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export function requireAdminSession(req: NextRequest): boolean {
  const token = extractBearerToken(req);
  return verifySessionToken(token);
}

// --- MCP Bearer Tokens ---

export function listMcpTokens(): Array<{
  id: string;
  label: string;
  prefix: string;
  createdAt: string;
  lastUsedAt?: string;
  scope: McpTokenScope;
  policy?: McpTokenPolicy;
}> {
  const stored = readAuthFile();
  return stored.mcpTokens.map((t) => ({
    id: t.id,
    label: t.label,
    prefix: t.prefix,
    createdAt: t.createdAt,
    lastUsedAt: t.lastUsedAt,
    scope: t.scope ?? { kind: 'admin' },
    policy: sanitizeMcpPolicy(t.policy),
  }));
}

export function createMcpToken(
  label: string,
  scope?: McpTokenScope,
  policy?: McpTokenPolicy
): {
  id: string;
  label: string;
  prefix: string;
  token: string;
  createdAt: string;
  scope: McpTokenScope;
  policy?: McpTokenPolicy;
} {
  const rawSecret = `ph_mcp_${crypto.randomBytes(24).toString('base64url')}`;
  const hash = crypto.createHash('sha256').update(rawSecret).digest('hex');
  const id = `tok_${crypto.randomBytes(6).toString('hex')}`;
  const prefix = `${rawSecret.slice(0, 13)}••••`;
  const createdAt = new Date().toISOString();
  const normalizedScope: McpTokenScope =
    scope?.kind === 'member'
      ? {
          kind: 'member',
          hostId: scope.hostId.trim(),
          memberId: scope.memberId.trim().toLowerCase(),
          allowEmail: Boolean(scope.allowEmail),
        }
      : { kind: 'admin' };
  const normalizedPolicy = sanitizeMcpPolicy(policy);

  const stored = readAuthFile();
  stored.mcpTokens.unshift({
    id,
    label: label.trim().slice(0, 64) || 'AI Agent Token',
    prefix,
    hash,
    createdAt,
    scope: normalizedScope,
    ...(normalizedPolicy ? { policy: normalizedPolicy } : {}),
  });
  stored.mcpTokens = stored.mcpTokens.slice(0, 50);
  writeAuthFile(stored);

  return {
    id,
    label: label.trim() || 'AI Agent Token',
    prefix,
    token: rawSecret,
    createdAt,
    scope: normalizedScope,
    ...(normalizedPolicy ? { policy: normalizedPolicy } : {}),
  };
}

export function revokeMcpToken(id: string): boolean {
  const stored = readAuthFile();
  const before = stored.mcpTokens.length;
  stored.mcpTokens = stored.mcpTokens.filter((t) => t.id !== id);
  if (stored.mcpTokens.length === before) return false;
  writeAuthFile(stored);
  return true;
}

export function verifyMcpAccess(req: NextRequest): {
  ok: boolean;
  actor: string;
  scope: McpTokenScope;
  policy?: McpTokenPolicy;
  reason?: 'missing' | 'expired' | 'invalid';
  error?: string;
} {
  const token = extractBearerToken(req);
  if (!token) {
    return {
      ok: false,
      actor: 'anonymous',
      scope: { kind: 'admin' },
      reason: 'missing',
      error: 'Unauthorized. Provide Authorization: Bearer <MCP_TOKEN>.',
    };
  }

  // 1. Allow authenticated admin session token (for in-console MCP Playground)
  if (verifySessionToken(token)) {
    return { ok: true, actor: 'console-admin', scope: { kind: 'admin' } };
  }

  // 2. Check static environment tokens (PAPIHOST_CONFIG.mcp or PAPIHOST_MCP_TOKEN)
  const { mcpToken: envMcp } = resolvePapiHostEnv();
  if (envMcp.length > 0 && timingSafeEqualsString(token, envMcp)) {
    return { ok: true, actor: 'env-mcp-token', scope: { kind: 'admin' } };
  }
  const directEnvMcp = (process.env.PAPIHOST_MCP_TOKEN || '').trim();
  if (directEnvMcp.length > 0 && timingSafeEqualsString(token, directEnvMcp)) {
    return { ok: true, actor: 'env-direct-mcp-token', scope: { kind: 'admin' } };
  }

  // 3. Check generated hashed MCP tokens stored in Control Plane auth.json
  const stored = readAuthFile();
  const incomingHash = crypto.createHash('sha256').update(token).digest();
  for (const item of stored.mcpTokens) {
    const itemBuf = Buffer.from(item.hash, 'hex');
    if (itemBuf.length === incomingHash.length && crypto.timingSafeEqual(incomingHash, itemBuf)) {
      const policy = sanitizeMcpPolicy(item.policy);
      if (policy?.expires_at) {
        const expMs = Date.parse(policy.expires_at);
        if (Number.isFinite(expMs) && Date.now() > expMs) {
          return {
            ok: false,
            actor: 'expired',
            scope: { kind: 'admin' },
            reason: 'expired',
            error: `MCP token "${item.label}" expired at ${policy.expires_at}. Issue a new token in MCP & AI Agents.`,
          };
        }
      }
      const nowMs = Date.now();
      const prevMs = item.lastUsedAt ? Date.parse(item.lastUsedAt) : 0;
      if (!Number.isFinite(prevMs) || nowMs - prevMs >= MCP_TOKEN_TOUCH_THROTTLE_MS) {
        item.lastUsedAt = new Date(nowMs).toISOString();
        writeAuthFile(stored);
      }
      const scope: McpTokenScope = item.scope ?? { kind: 'admin' };
      const actorPrefix =
        scope.kind === 'member' ? `mcp-member:${scope.memberId}` : `mcp:${item.label}`;
      return { ok: true, actor: actorPrefix, scope, policy };
    }
  }

  return {
    ok: false,
    actor: 'invalid',
    scope: { kind: 'admin' },
    reason: 'invalid',
    error:
      'Invalid Control Plane MCP bearer token. Issue a Control Plane token in MCP & AI Agents (/api/mcp) or use a Direct PHP token against your PHP host /mcp endpoint.',
  };
}

// --- SSRF Protection ---

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isBlockedIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === '::1' || lower === '::') return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // unique local
  if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
    return true; // link-local
  }
  if (lower.startsWith('::ffff:')) {
    const mapped = lower.slice('::ffff:'.length);
    if (net.isIPv4(mapped)) return isBlockedIpv4(mapped);
  }
  return false;
}

export async function validateOutboundTargetUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Target URL is malformed.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only http:// and https:// endpoints are supported.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('Embedded credentials in target URLs are not permitted.');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error('Loopback and internal hostnames are blocked for security.');
  }

  const ipType = net.isIP(host);
  if (ipType === 4) {
    if (isBlockedIpv4(host)) {
      throw new Error('Private, loopback, or metadata IPv4 addresses are blocked.');
    }
    return parsed;
  }
  if (ipType === 6) {
    if (isBlockedIpv6(host)) {
      throw new Error('Private, loopback, or link-local IPv6 addresses are blocked.');
    }
    return parsed;
  }

  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await dns.lookup(host, { all: true });
  } catch {
    throw new Error(`Could not resolve hostname "${host}".`);
  }

  if (!addresses.length) {
    throw new Error(`Hostname "${host}" returned no DNS records.`);
  }

  for (const record of addresses) {
    if (record.family === 4 && isBlockedIpv4(record.address)) {
      throw new Error('Resolved target address is in a blocked private or loopback range.');
    }
    if (record.family === 6 && isBlockedIpv6(record.address)) {
      throw new Error('Resolved target IPv6 address is in a blocked private or link-local range.');
    }
  }

  return parsed;
}
