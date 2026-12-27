import crypto from 'crypto';
import {
  MARIADB_DEFAULT_MAX_ROWS,
  normalizeTargetId,
  validateMariaDbGrantInput,
  validateMariaDbProfileInput,
  type MariaDbAccessGrant,
  type MariaDbCharset,
  type MariaDbGrantInput,
  type MariaDbProfileInput,
  type MariaDbPublicProfile,
  type MariaDbTargetType,
  type MariaDbTlsMode,
} from '../mariadbCatalog';
import { readJsonFile, writeJsonFileAtomic } from './jsonFileStore';
import { DATA_DIR, decryptSecret, encryptSecret, maskSecret } from './security';

interface StoredMariaDbProfile {
  id: string;
  alias: string;
  label: string;
  hostId: string | null;
  provider: string;
  host: string;
  port: number;
  socket: string;
  database: string;
  username: string;
  passwordEnc: string;
  passwordPreview: string;
  charset: MariaDbCharset;
  tlsMode: MariaDbTlsMode;
  allowWrites: boolean;
  maxConnections: number;
  notes: string;
  lastTestedAt?: string;
  lastTestStatus: 'untested' | 'ok' | 'error';
  lastTestMessage?: string;
  lastServerVersion?: string;
  createdAt: string;
  updatedAt: string;
}

interface StoredMariaDbFile {
  databases: StoredMariaDbProfile[];
  grants: MariaDbAccessGrant[];
}

export interface DecryptedMariaDbProfile extends MariaDbPublicProfile {
  password: string;
}

export interface MariaDbStoreSummary {
  totalDatabases: number;
  verifiedDatabases: number;
  totalGrants: number;
  enabledSiteGrants: number;
  enabledWorkspaceGrants: number;
  writeEnabledDatabases: number;
}

const MARIADB_FILE = 'mariadb.json';

function readStore(dataDir = DATA_DIR): StoredMariaDbFile {
  return readJsonFile<StoredMariaDbFile>(
    dataDir,
    MARIADB_FILE,
    () => ({ databases: [], grants: [] }),
    (raw) => {
      const obj = (raw && typeof raw === 'object' ? raw : {}) as Partial<StoredMariaDbFile>;
      return {
        databases: Array.isArray(obj.databases) ? (obj.databases as StoredMariaDbProfile[]) : [],
        grants: Array.isArray(obj.grants) ? (obj.grants as MariaDbAccessGrant[]) : [],
      };
    }
  );
}

function writeStore(data: StoredMariaDbFile, dataDir = DATA_DIR): void {
  writeJsonFileAtomic(dataDir, MARIADB_FILE, data);
}

function toPublicProfile(record: StoredMariaDbProfile): MariaDbPublicProfile {
  return {
    id: record.id,
    alias: record.alias,
    label: record.label,
    hostId: record.hostId ?? null,
    provider: record.provider || 'Shared Hosting',
    host: record.host,
    port: record.port,
    socket: record.socket || '',
    database: record.database,
    username: record.username,
    passwordPreview: record.passwordPreview || '••••••••',
    hasPassword: Boolean(record.passwordEnc),
    charset: record.charset || 'utf8mb4',
    tlsMode: record.tlsMode || 'preferred',
    allowWrites: Boolean(record.allowWrites),
    maxConnections: record.maxConnections || 15,
    notes: record.notes || '',
    source: 'control_plane',
    lastTestedAt: record.lastTestedAt,
    lastTestStatus: record.lastTestStatus || 'untested',
    lastTestMessage: record.lastTestMessage,
    lastServerVersion: record.lastServerVersion,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function listMariaDbOverview(
  options?: { hostId?: string; dataDir?: string }
): {
  databases: MariaDbPublicProfile[];
  grants: MariaDbAccessGrant[];
  summary: MariaDbStoreSummary;
} {
  const store = readStore(options?.dataDir);
  const hostFilter = options?.hostId?.trim();
  const filteredDbs = hostFilter
    ? store.databases.filter((d) => !d.hostId || d.hostId === hostFilter)
    : store.databases;
  const dbIds = new Set(filteredDbs.map((d) => d.id));
  const filteredGrants = store.grants.filter((g) => dbIds.has(g.databaseId));

  const publicDbs = filteredDbs.map(toPublicProfile);
  const summary: MariaDbStoreSummary = {
    totalDatabases: publicDbs.length,
    verifiedDatabases: publicDbs.filter((d) => d.lastTestStatus === 'ok').length,
    totalGrants: filteredGrants.length,
    enabledSiteGrants: filteredGrants.filter((g) => g.enabled && g.targetType === 'site').length,
    enabledWorkspaceGrants: filteredGrants.filter(
      (g) => g.enabled && g.targetType === 'workspace'
    ).length,
    writeEnabledDatabases: publicDbs.filter((d) => d.allowWrites).length,
  };

  return {
    databases: publicDbs,
    grants: filteredGrants,
    summary,
  };
}

export function getMariaDbProfileDecrypted(
  id: string,
  dataDir = DATA_DIR
): DecryptedMariaDbProfile | null {
  const store = readStore(dataDir);
  const found = store.databases.find((d) => d.id === id);
  if (!found) return null;
  let password = '';
  if (found.passwordEnc) {
    try {
      password = decryptSecret(found.passwordEnc);
    } catch {
      throw new Error(
        'Stored MariaDB password could not be decrypted. Set PAPIHOST_CONFIG in Secrets or re-enter the password.'
      );
    }
  }
  return {
    ...toPublicProfile(found),
    password,
  };
}

export function createMariaDbProfile(
  rawInput: Partial<MariaDbProfileInput>,
  dataDir = DATA_DIR
): { ok: true; database: MariaDbPublicProfile } | { ok: false; error: string } {
  const validated = validateMariaDbProfileInput(rawInput, { requirePassword: true });
  if (!validated.ok) {
    return { ok: false, error: validated.errors[0] };
  }

  const input = validated.value;
  const store = readStore(dataDir);
  if (store.databases.some((d) => d.alias === input.alias)) {
    return { ok: false, error: `A MariaDB profile with alias "${input.alias}" already exists.` };
  }

  const now = new Date().toISOString();
  const rawPassword = input.password || '';
  const record: StoredMariaDbProfile = {
    id: `mdb_${crypto.randomBytes(6).toString('hex')}`,
    alias: input.alias,
    label: input.label,
    hostId: input.hostId || null,
    provider: input.provider || 'Shared Hosting',
    host: input.host,
    port: input.port,
    socket: input.socket || '',
    database: input.database,
    username: input.username,
    passwordEnc: encryptSecret(rawPassword),
    passwordPreview: maskSecret(rawPassword),
    charset: input.charset,
    tlsMode: input.tlsMode,
    allowWrites: input.allowWrites,
    maxConnections: input.maxConnections ?? 15,
    notes: input.notes || '',
    lastTestStatus: 'untested',
    createdAt: now,
    updatedAt: now,
  };

  store.databases.unshift(record);
  writeStore(store, dataDir);
  return { ok: true, database: toPublicProfile(record) };
}

export function updateMariaDbProfile(
  id: string,
  rawInput: Partial<MariaDbProfileInput>,
  dataDir = DATA_DIR
): { ok: true; database: MariaDbPublicProfile } | { ok: false; error: string; status?: number } {
  const store = readStore(dataDir);
  const idx = store.databases.findIndex((d) => d.id === id);
  if (idx === -1) {
    return { ok: false, error: 'MariaDB database profile not found.', status: 404 };
  }

  const existing = store.databases[idx];
  const merged: Partial<MariaDbProfileInput> = {
    alias: rawInput.alias ?? existing.alias,
    label: rawInput.label ?? existing.label,
    hostId: rawInput.hostId !== undefined ? rawInput.hostId : existing.hostId ?? undefined,
    provider: rawInput.provider ?? existing.provider,
    host: rawInput.host ?? existing.host,
    port: rawInput.port ?? existing.port,
    socket: rawInput.socket ?? existing.socket,
    database: rawInput.database ?? existing.database,
    username: rawInput.username ?? existing.username,
    password: rawInput.password,
    charset: rawInput.charset ?? existing.charset,
    tlsMode: rawInput.tlsMode ?? existing.tlsMode,
    allowWrites: rawInput.allowWrites ?? existing.allowWrites,
    maxConnections: rawInput.maxConnections ?? existing.maxConnections,
    notes: rawInput.notes ?? existing.notes,
  };

  const validated = validateMariaDbProfileInput(merged, { requirePassword: false });
  if (!validated.ok) {
    return { ok: false, error: validated.errors[0], status: 400 };
  }

  const input = validated.value;
  if (
    input.alias !== existing.alias &&
    store.databases.some((d) => d.id !== id && d.alias === input.alias)
  ) {
    return {
      ok: false,
      error: `Another MariaDB profile already uses alias "${input.alias}".`,
      status: 409,
    };
  }

  const nextPasswordEnc =
    input.password && input.password.length > 0
      ? encryptSecret(input.password)
      : existing.passwordEnc;
  const nextPasswordPreview =
    input.password && input.password.length > 0
      ? maskSecret(input.password)
      : existing.passwordPreview;

  const updated: StoredMariaDbProfile = {
    ...existing,
    alias: input.alias,
    label: input.label,
    hostId: input.hostId || null,
    provider: input.provider || 'Shared Hosting',
    host: input.host,
    port: input.port,
    socket: input.socket || '',
    database: input.database,
    username: input.username,
    passwordEnc: nextPasswordEnc,
    passwordPreview: nextPasswordPreview,
    charset: input.charset,
    tlsMode: input.tlsMode,
    allowWrites: input.allowWrites,
    maxConnections: input.maxConnections ?? 15,
    notes: input.notes || '',
    updatedAt: new Date().toISOString(),
  };

  store.databases[idx] = updated;
  if (updated.alias !== existing.alias) {
    for (const grant of store.grants) {
      if (grant.databaseId === id) {
        grant.databaseAlias = updated.alias;
        grant.updatedAt = updated.updatedAt;
      }
    }
  }

  writeStore(store, dataDir);
  return { ok: true, database: toPublicProfile(updated) };
}

export function deleteMariaDbProfile(
  id: string,
  dataDir = DATA_DIR
): { ok: true; removedGrants: number } | { ok: false; error: string } {
  const store = readStore(dataDir);
  const exists = store.databases.some((d) => d.id === id);
  if (!exists) {
    return { ok: false, error: 'MariaDB database profile not found.' };
  }
  const beforeGrants = store.grants.length;
  store.databases = store.databases.filter((d) => d.id !== id);
  store.grants = store.grants.filter((g) => g.databaseId !== id);
  writeStore(store, dataDir);
  return { ok: true, removedGrants: beforeGrants - store.grants.length };
}

export function updateMariaDbTestStatus(
  id: string,
  patch: {
    status: 'ok' | 'error' | 'untested';
    message?: string;
    serverVersion?: string;
  },
  dataDir = DATA_DIR
): MariaDbPublicProfile | null {
  const store = readStore(dataDir);
  const idx = store.databases.findIndex((d) => d.id === id);
  if (idx === -1) return null;
  store.databases[idx] = {
    ...store.databases[idx],
    lastTestedAt: new Date().toISOString(),
    lastTestStatus: patch.status,
    lastTestMessage: patch.message,
    lastServerVersion: patch.serverVersion ?? store.databases[idx].lastServerVersion,
  };
  writeStore(store, dataDir);
  return toPublicProfile(store.databases[idx]);
}

export function upsertMariaDbGrant(
  rawInput: Partial<MariaDbGrantInput>,
  dataDir = DATA_DIR
): { ok: true; grant: MariaDbAccessGrant; created: boolean } | { ok: false; error: string; status?: number } {
  const validated = validateMariaDbGrantInput(rawInput);
  if (!validated.ok) {
    return { ok: false, error: validated.errors[0], status: 400 };
  }

  const input = validated.value;
  const store = readStore(dataDir);
  const db = store.databases.find((d) => d.id === input.databaseId);
  if (!db) {
    return { ok: false, error: 'Referenced MariaDB database profile was not found.', status: 404 };
  }

  const normalizedTarget = normalizeTargetId(input.targetType, input.targetId);
  const now = new Date().toISOString();
  const existingIdx = store.grants.findIndex(
    (g) =>
      g.databaseId === db.id &&
      g.targetType === input.targetType &&
      g.targetId === normalizedTarget
  );

  if (existingIdx !== -1) {
    const updated: MariaDbAccessGrant = {
      ...store.grants[existingIdx],
      databaseAlias: db.alias,
      permission: input.permission,
      allowDdl: input.allowDdl,
      tablePrefix: input.tablePrefix || '',
      maxRows: input.maxRows ?? MARIADB_DEFAULT_MAX_ROWS,
      enabled: input.enabled,
      notes: input.notes || '',
      updatedAt: now,
    };
    store.grants[existingIdx] = updated;
    writeStore(store, dataDir);
    return { ok: true, grant: updated, created: false };
  }

  const createdGrant: MariaDbAccessGrant = {
    id: `mbg_${crypto.randomBytes(6).toString('hex')}`,
    databaseId: db.id,
    databaseAlias: db.alias,
    targetType: input.targetType,
    targetId: normalizedTarget,
    permission: input.permission,
    allowDdl: input.allowDdl,
    tablePrefix: input.tablePrefix || '',
    maxRows: input.maxRows ?? MARIADB_DEFAULT_MAX_ROWS,
    enabled: input.enabled,
    notes: input.notes || '',
    createdAt: now,
    updatedAt: now,
  };

  store.grants.unshift(createdGrant);
  writeStore(store, dataDir);
  return { ok: true, grant: createdGrant, created: true };
}

export function deleteMariaDbGrant(
  databaseId: string,
  grantId: string,
  dataDir = DATA_DIR
): boolean {
  const store = readStore(dataDir);
  const before = store.grants.length;
  store.grants = store.grants.filter(
    (g) => !(g.id === grantId && g.databaseId === databaseId)
  );
  if (store.grants.length === before) return false;
  writeStore(store, dataDir);
  return true;
}

export function listGrantsForTarget(
  targetType: MariaDbTargetType,
  targetId: string,
  dataDir = DATA_DIR
): MariaDbAccessGrant[] {
  const normalized = normalizeTargetId(targetType, targetId);
  const store = readStore(dataDir);
  return store.grants.filter(
    (g) => g.targetType === targetType && g.targetId === normalized
  );
}
