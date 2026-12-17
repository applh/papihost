import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { DATA_DIR, decryptSecret, encryptSecret, maskSecret } from './security';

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

function getEnvDefaultHost(): StoredHostRecord | null {
  const url = (process.env.PAPIHOST_DEFAULT_HOST_URL || '').trim();
  const apiKey = (process.env.PAPIHOST_DEFAULT_API_KEY || '').trim();
  const hmacSecret = (process.env.PAPIHOST_DEFAULT_HMAC_SECRET || '').trim();
  if (!url || !apiKey || !hmacSecret) return null;

  return {
    id: 'env-default',
    name: (process.env.PAPIHOST_DEFAULT_HOST_NAME || 'Default Shared Host').trim(),
    endpointUrl: url,
    environment: 'production',
    provider: 'Environment Configured',
    apiKeyEnc: '',
    hmacSecretEnc: '',
    apiKeyPreview: maskSecret(apiKey),
    readOnly: false,
    createdAt: new Date().toISOString(),
    lastStatus: 'unverified',
    source: 'env',
  };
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
  const envHost = getEnvDefaultHost();
  if (envHost) {
    list.push(toPublicHost(envHost));
  }
  for (const host of readStoredHosts()) {
    list.push(toPublicHost(host));
  }
  return list;
}

export function getHostCredentials(id: string): DecryptedHostCredentials | null {
  if (id === 'env-default') {
    const url = (process.env.PAPIHOST_DEFAULT_HOST_URL || '').trim();
    const apiKey = (process.env.PAPIHOST_DEFAULT_API_KEY || '').trim();
    const hmacSecret = (process.env.PAPIHOST_DEFAULT_HMAC_SECRET || '').trim();
    if (!url || !apiKey || !hmacSecret) return null;
    return {
      id: 'env-default',
      name: (process.env.PAPIHOST_DEFAULT_HOST_NAME || 'Default Shared Host').trim(),
      endpointUrl: url,
      apiKey,
      hmacSecret,
      readOnly: false,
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
      'Stored host credentials could not be decrypted. Set PAPIHOST_ENCRYPTION_KEY in Secrets or re-save this host.'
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
  if (id === 'env-default') return;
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
  if (id === 'env-default') return false;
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
