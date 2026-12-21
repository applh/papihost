export type NavSection =
  | 'overview'
  | 'hosts'
  | 'files'
  | 'database'
  | 'emails'
  | 'members'
  | 'workspaces'
  | 'php-src'
  | 'mcp';

export type McpTokenScope =
  | { kind: 'admin' }
  | {
      kind: 'member';
      hostId: string;
      memberId: string;
      allowEmail: boolean;
    };

export interface AuthStatusResponse {
  ok: boolean;
  authenticated: boolean;
  mode: 'env' | 'claimed' | 'bootstrap_required';
  envPasscodeActive: boolean;
  envMcpTokenConfigured: boolean;
  compactConfigStatus?: 'not_set' | 'valid' | 'invalid';
  compactConfigFormat?: 'phcfg' | 'json' | 'base64';
  compactConfigError?: string;
  envHostsCount?: number;
  claimedAt?: string;
}

export interface HostItem {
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

export interface ActivityItem {
  id: string;
  timestamp: string;
  actor: string;
  hostId?: string;
  hostName?: string;
  action: string;
  status: 'ok' | 'error';
  detail: string;
}

export interface PhpSrcFile {
  path: string;
  size: number;
  sha256: string;
  content: string;
  exposure?: 'public' | 'private';
}

export interface McpTokenItem {
  id: string;
  label: string;
  prefix: string;
  createdAt: string;
  lastUsedAt?: string;
  scope?: McpTokenScope;
}

export interface WorkspaceQuotaMetrics {
  db_count: number;
  max_dbs: number;
  db_bytes: number;
  vfs_entries: number;
  max_vfs_entries: number;
  vfs_bytes: number;
  vfs_uncompressed_bytes: number;
  total_bytes: number;
  quota_bytes: number;
  usage_percent: number;
}

export interface MemberRecord {
  id: string;
  email: string;
  name: string;
  role: 'member' | 'admin';
  status: 'active' | 'suspended';
  quota_bytes: number;
  metadata?: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  workspace?: WorkspaceQuotaMetrics;
}

export interface MailPolicy {
  enabled: boolean;
  transport: 'smtp' | 'mail';
  from: string;
  from_name: string;
  smtp_configured: boolean;
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_encryption: string | null;
  rate_limit_per_hour: number;
  sent_last_hour: number;
  remaining_this_hour: number;
  allowed_domains: string[];
}

export interface MailLogEntry {
  id: string;
  ts: string;
  transport: 'smtp' | 'mail';
  from: string;
  to: string[];
  cc?: string[];
  bcc_count?: number;
  subject: string;
  message_id?: string;
  status: 'sent' | 'failed';
  error?: string;
  actor?: string;
}

export interface HostHealthData {
  agent?: string;
  protocol_version?: string;
  server_time_utc?: string;
  php_version?: string;
  sapi?: string;
  os?: string;
  hostname?: string;
  read_only?: boolean;
  allow_db_writes?: boolean;
  site_root_writable?: boolean;
  limits?: {
    memory_limit?: string;
    upload_max_filesize?: string;
    post_max_size?: string;
    max_execution_time?: number;
    max_file_bytes?: number;
  };
  disk?: {
    free_bytes?: number | null;
    total_bytes?: number | null;
  };
  opcache_enabled?: boolean;
  extensions_count?: number;
  key_extensions?: string[];
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = bytes / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(val >= 10 ? 1 : 2)} ${units[idx]}`;
}

export function formatShortTime(iso?: string): string {
  if (!iso) return 'Never';
  try {
    const d = new Date(iso);
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function generateRandomHex(bytesLength: number): string {
  const bytes = new Uint8Array(bytesLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function encodeCompactConfigToken(payload: Record<string, unknown>): string {
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64url = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `phcfg_${b64url}`;
}
