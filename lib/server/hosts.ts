import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { resolvePapiHostEnv } from './envConfig';
import { DATA_DIR, decryptSecret, encryptSecret, maskSecret } from './security';

interface EnvHostHealthCache {
  lastCheckedAt?: string;
  lastStatus?: 'online' | 'error' | 'unverified';
  lastPhpVersion?: string;
  lastError?: string;
}

const envStatusStore = globalThis as typeof globalThis & {
  __papihostEnvHostStatus?: Map<string, EnvHostHealthCache>;
};

function getEnvHostStatusMap(): Map<string, EnvHostHealthCache> {
  if (!envStatusStore.__papihostEnvHostStatus) {
    envStatusStore.__papihostEnvHostStatus = new Map();
  }
  return envStatusStore.__papihostEnvHostStatus;
}

export interface StoredHostRecord {
  id: string;
  name: string;
  endpointUrl: string;
  environment: 'production' | 'staging' | 'development';
  provider: string;
  apiKeyEnc: string;
  hmacSecretEnc: string;
  apiKeyPreview: string;
  readOnly: boolean;
  createdAt: string;
  lastCheckedAt?: string;
  lastStatus?: 'online' | 'error' | 'unverified';
  lastPhpVersion?: string;
  lastError?: string;
  source?: 'stored' | 'env';
}

export interface PublicHostRecord {
  id: string;
  name: string;
  endpointUrl: string;
  environment: 'production' | 'staging' | 'development';
  provider: string;
  apiKeyPreview: string;
  readOnly: boolean;
  createdAt: string;
  lastCheckedAt?: string;
  lastStatus: 'online' | 'error' | 'unverified';
  lastPhpVersion?: string;
  lastError?: string;
  source: 'stored' | 'env';
}

export interface DecryptedHostCredentials {
  id: string;
  name: string;
  endpointUrl: string;
  apiKey: string;
  hmacSecret: string;
  readOnly: boolean;
}

export interface ActivityEntry {
  id: string;
  timestamp: string;
  actor: string;
  hostId?: string;
  hostName?: string;
  action: string;
  status: 'ok' | 'error';
  detail: string;
}

function getHostsFilePath(): string {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
  return path.join(DATA_DIR, 'hosts.json');
}

function getActivityFilePath(): string {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
  return path.join(DATA_DIR, 'activity.json');
}

function readStoredHosts(): StoredHostRecord[] {
  const filePath = getHostsFilePath();
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as StoredHostRecord[]) : [];
  } catch {
    return [];
  }
}

function writeStoredHosts(hosts: StoredHostRecord[]): void {
  fs.writeFileSync(getHostsFilePath(), JSON.stringify(hosts, null, 2), { mode: 0o600 });
}

function getEnvConfiguredHosts(): StoredHostRecord[] {
  const { hosts } = resolvePapiHostEnv();
  const statusMap = getEnvHostStatusMap();
  return hosts.map((h) => {
    const cached = statusMap.get(h.id);
    return {
      id: h.id,
      name: h.name,
      endpointUrl: h.endpointUrl,
      environment: h.environment,
      provider: h.provider,
      apiKeyEnc: '',
      hmacSecretEnc: '',
      apiKeyPreview: maskSecret(h.apiKey),
      readOnly: h.readOnly,
      createdAt: new Date().toISOString(),
      lastCheckedAt: cached?.lastCheckedAt,
      lastStatus: cached?.lastStatus || 'unverified',
      lastPhpVersion: cached?.lastPhpVersion,
      lastError: cached?.lastError,
      source: 'env',
    };
  });
}

export function toPublicHost(record: StoredHostRecord): PublicHostRecord {
  return {
    id: record.id,
    name: record.name,
    endpointUrl: record.endpointUrl,
    environment: record.environment,
    provider: record.provider,
    apiKeyPreview: record.apiKeyPreview,
    readOnly: record.readOnly,
    createdAt: record.createdAt,
    lastCheckedAt: record.lastCheckedAt,
    lastStatus: record.lastStatus || 'unverified',
    lastPhpVersion: record.lastPhpVersion,
    lastError: record.lastError,
    source: record.source || 'stored',
  };
}

export function listPublicHosts(): PublicHostRecord[] {
  const list: PublicHostRecord[] = [];
  for (const envHost of getEnvConfiguredHosts()) {
    list.push(toPublicHost(envHost));
  }
  for (const host of readStoredHosts()) {
    list.push(toPublicHost(host));
  }
  return list;
}

export function getHostCredentials(id: string): DecryptedHostCredentials | null {
  const envMatch = resolvePapiHostEnv().hosts.find((h) => h.id === id);
  if (envMatch) {
    return {
      id: envMatch.id,
      name: envMatch.name,
      endpointUrl: envMatch.endpointUrl,
      apiKey: envMatch.apiKey,
      hmacSecret: envMatch.hmacSecret,
      readOnly: envMatch.readOnly,
    };
  }

  const stored = readStoredHosts().find((h) => h.id === id);
  if (!stored) return null;

  try {
    return {
      id: stored.id,
      name: stored.name,
      endpointUrl: stored.endpointUrl,
      apiKey: decryptSecret(stored.apiKeyEnc),
      hmacSecret: decryptSecret(stored.hmacSecretEnc),
      readOnly: stored.readOnly,
    };
  } catch {
    throw new Error(
      'Stored host credentials could not be decrypted. Set PAPIHOST_CONFIG in Secrets or re-save this host.'
    );
  }
}

export function createHost(input: {
  name: string;
  endpointUrl: string;
  environment: 'production' | 'staging' | 'development';
  provider: string;
  apiKey: string;
  hmacSecret: string;
  readOnly: boolean;
}): PublicHostRecord {
  const hosts = readStoredHosts();
  const record: StoredHostRecord = {
    id: `host_${crypto.randomBytes(6).toString('hex')}`,
    name: input.name.trim(),
    endpointUrl: input.endpointUrl.trim().replace(/\/+$/, ''),
    environment: input.environment,
    provider: input.provider.trim() || 'Shared Hosting',
    apiKeyEnc: encryptSecret(input.apiKey.trim()),
    hmacSecretEnc: encryptSecret(input.hmacSecret.trim()),
    apiKeyPreview: maskSecret(input.apiKey.trim()),
    readOnly: input.readOnly,
    createdAt: new Date().toISOString(),
    lastStatus: 'unverified',
    source: 'stored',
  };
  hosts.unshift(record);
  writeStoredHosts(hosts);
  return toPublicHost(record);
}

export function updateHostStatus(
  id: string,
  patch: {
    lastStatus: 'online' | 'error' | 'unverified';
    lastPhpVersion?: string;
    lastError?: string;
    readOnly?: boolean;
  }
): void {
  if (resolvePapiHostEnv().hosts.some((h) => h.id === id)) {
    const statusMap = getEnvHostStatusMap();
    const prev = statusMap.get(id);
    statusMap.set(id, {
      lastCheckedAt: new Date().toISOString(),
      lastStatus: patch.lastStatus,
      lastPhpVersion: patch.lastPhpVersion ?? prev?.lastPhpVersion,
      lastError: patch.lastError,
    });
    return;
  }
  const hosts = readStoredHosts();
  const idx = hosts.findIndex((h) => h.id === id);
  if (idx === -1) return;
  hosts[idx] = {
    ...hosts[idx],
    lastCheckedAt: new Date().toISOString(),
    lastStatus: patch.lastStatus,
    lastPhpVersion: patch.lastPhpVersion ?? hosts[idx].lastPhpVersion,
    lastError: patch.lastError,
    readOnly: patch.readOnly ?? hosts[idx].readOnly,
  };
  writeStoredHosts(hosts);
}

export function deleteHost(id: string): boolean {
  if (resolvePapiHostEnv().hosts.some((h) => h.id === id)) return false;
  const hosts = readStoredHosts();
  const filtered = hosts.filter((h) => h.id !== id);
  if (filtered.length === hosts.length) return false;
  writeStoredHosts(filtered);
  return true;
}

export function recordActivity(entry: Omit<ActivityEntry, 'id' | 'timestamp'>): void {
  const filePath = getActivityFilePath();
  let items: ActivityEntry[] = [];
  if (fs.existsSync(filePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (Array.isArray(parsed)) items = parsed as ActivityEntry[];
    } catch {
      items = [];
    }
  }
  items.unshift({
    id: `act_${crypto.randomBytes(5).toString('hex')}`,
    timestamp: new Date().toISOString(),
    ...entry,
  });
  fs.writeFileSync(filePath, JSON.stringify(items.slice(0, 100), null, 2), { mode: 0o600 });
}

export function listActivity(): ActivityEntry[] {
  const filePath = getActivityFilePath();
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return Array.isArray(parsed) ? (parsed as ActivityEntry[]) : [];
  } catch {
    return [];
  }
}
