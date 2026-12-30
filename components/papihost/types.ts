export type NavSection =
  | 'overview'
  | 'hosts'
  | 'domains'
  | 'forms'
  | 'plugins'
  | 'files'
  | 'database'
  | 'emails'
  | 'members'
  | 'workspaces'
  | 'media-player'
  | 'php-src'
  | 'agent-hub'
  | 'mcp'
  | 'mcp-docs'
  | 'scaling-docs';

export interface McpInspectorDraft {
  mode: 'direct-php' | 'control-plane';
  method: string;
  params: string;
  label?: string;
}

export type McpTokenScope =
  | { kind: 'admin' }
  | {
      kind: 'member';
      hostId: string;
      memberId: string;
      allowEmail: boolean;
    };

export interface McpTokenPolicy {
  capabilities?: string[];
  allowed_dbs?: string[];
  allowed_vfs_prefixes?: string[];
  allowed_kv_prefixes?: string[];
  read_only?: boolean;
  allow_agent_upgrade?: boolean;
  email_daily_cap?: number;
  expires_at?: string;
}

export interface WorkspaceKvEntry {
  key: string;
  value?: unknown;
  value_preview?: string;
  type?: string;
  size_bytes?: number;
  expires_at?: string | null;
  ttl_remaining_seconds?: number | null;
  updated_at?: string;
}

export interface WorkspaceScheduleRecord {
  id: string;
  name?: string;
  url: string;
  method?: string;
  cron?: string | null;
  cron_expr?: string | null;
  interval_seconds?: number | null;
  enabled?: boolean;
  has_signing_secret?: boolean;
  next_run_at?: string | null;
  last_run_at?: string | null;
  last_status?: number | string | null;
  run_count?: number;
  created_at?: string;
}

export interface WorkspaceScheduleRun {
  id?: string | number;
  schedule_id?: string;
  started_at?: string;
  finished_at?: string;
  created_at?: string;
  status?: string;
  http_status?: number | null;
  duration_ms?: number | null;
  error?: string | null;
  response_preview?: string | null;
}

export interface SqliteDbInfoResult {
  db: string;
  filename?: string;
  size_bytes?: number;
  sqlite_version?: string;
  journal_mode?: string;
  page_size?: number;
  page_count?: number;
  fts5_available?: boolean;
  tables?: Array<{ name: string; row_count?: number; columns?: unknown[] }>;
  indexes?: Array<{ name: string; table?: string }>;
}

export interface AuthStatusResponse {
  ok: boolean;
  authenticated: boolean;
  mode: 'env' | 'claimed' | 'bootstrap_required';
  envPasscodeActive: boolean;
  envMcpTokenConfigured: boolean;
  directEnvMcpTokenConfigured?: boolean;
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
  policy?: McpTokenPolicy;
}

export interface WorkspaceQuotaMetrics {
  db_count: number;
  max_dbs: number;
  db_bytes: number;
  vfs_entries: number;
  max_vfs_entries: number;
  vfs_bytes: number;
  vfs_uncompressed_bytes: number;
  max_single_file_bytes?: number;
  max_import_zip_bytes?: number;
  total_bytes: number;
  quota_bytes: number;
  usage_percent: number;
}

export interface MemberRecord {
  id: string;
  email: string;
  name: string;
  role: 'member' | 'admin';
  effective_role?: 'member' | 'admin';
  role_expires_at?: string | null;
  role_expired?: boolean;
  status: 'active' | 'suspended';
  quota_bytes: number;
  metadata?: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  workspace?: WorkspaceQuotaMetrics;
}

export interface PhpMcpTokenRecord {
  id: string;
  member_id: string | null;
  label: string;
  prefix: string;
  scope: 'member' | 'admin';
  allow_email: boolean;
  policy?: McpTokenPolicy;
  expires_at: string | null;
  expired: boolean;
  revoked_at: string | null;
  active: boolean;
  last_used_at: string | null;
  created_by: string;
  created_at: string;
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

export interface ManagedDomainRecord {
  host: string;
  mode: 'single_html' | 'proxy' | 'zip_site' | 'plugin_site';
  enabled: boolean;
  aliases: string[];
  canonical_redirect: boolean;
  cache_public: boolean;
  cache_ttl_sec: number;
  seo_allow_bots: boolean;
  html_bytes?: number;
  html_size_bytes?: number;
  html_sha256: string | null;
  html_updated_at?: string | null;
  html_present?: boolean;
  proxy_target_url: string | null;
  proxy_path_mode: 'passthrough' | 'root_only';
  proxy_rewrite_redirects: boolean;
  proxy_timeout_sec: number;
  proxy_max_bytes: number;
  zip_docroot?: string;
  zip_sha256?: string | null;
  zip_size_bytes?: number;
  zip_file_count?: number;
  zip_updated_at?: string | null;
  zip_spa_fallback?: boolean;
  zip_source_type?: 'upload' | 'github' | 'url';
  zip_source_url?: string | null;
  zip_present?: boolean;
  plugin_slug?: string | null;
  plugin_version?: string | null;
  plugin_previous_version?: string | null;
  plugin_mount_prefix?: string | null;
  plugin_dynamic_fallback?: boolean;
  plugin_cache_html?: boolean;
  plugin_isolated_storage?: 'per_domain' | 'shared' | null;
  plugin_safe_mode_static_fallback?: boolean;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface ManagedDomainsSummary {
  total: number;
  enabled: number;
  single_html: number;
  proxy: number;
  zip_site: number;
  plugin_site?: number;
  max_html_bytes?: number;
  max_zip_bytes?: number;
  max_zip_uncompressed_bytes?: number;
  max_zip_single_file_bytes?: number;
  max_zip_files?: number;
  allowed_zip_hosts?: string[];
  management_hosts?: string[];
}

export interface ZipFolderEntry {
  path: string;
  name: string;
  depth: number;
  direct_files: number;
  total_files: number;
  total_bytes: number;
  has_index_html: boolean;
  sample_files: string[];
}

export interface ZipDetectedFormInfo {
  id: string;
  path: string;
  docroot: string;
  valid?: boolean;
  title?: string;
  fields_count?: number;
  actions?: string[];
  errors?: string[];
}

export interface ZipInspectResult {
  total_entries: number;
  servable_files: number;
  servable_bytes: number;
  total_uncompressed_bytes: number;
  folders: ZipFolderEntry[];
  candidate_docroots: string[];
  suggested_docroot: string;
  selected_docroot?: string | null;
  selected_docroot_info?: ZipFolderEntry | null;
  warnings: string[];
  skipped_executables: string[];
  skipped_executables_count: number;
  skipped_dotfiles_count: number;
  skipped_macos_count: number;
  detected_forms?: ZipDetectedFormInfo[];
  detected_forms_count?: number;
  upload_id?: string;
  host?: string;
  source_type?: 'upload' | 'github' | 'url';
  source_url?: string | null;
  zip_source_type?: 'upload' | 'github' | 'url';
  zip_source_url?: string | null;
  zip_sha256?: string | null;
  zip_size_bytes?: number;
}

export interface ZipFetchUrlResult {
  upload_id: string;
  source_type: 'github' | 'url';
  source_url: string;
  resolved_download_url: string;
  redirects_followed: number;
  sha256: string;
  size_bytes: number;
  max_zip_bytes: number;
  suggested_subpath: string | null;
  suggested_docroot: string;
  inspection: ZipInspectResult;
}

export interface StagedZipInfo {
  uploadId: string | null;
  sourceType: 'upload' | 'github' | 'url';
  sourceUrl: string | null;
  sha256: string | null;
  sizeBytes: number;
  fileName: string | null;
  servableFiles: number;
  verifiedByServer: boolean;
}

export interface ProxyProbeResult {
  ok: boolean;
  status: number;
  url: string;
  resolved_ip?: string | null;
  content_type?: string | null;
  location?: string | null;
  latency_ms: number;
  error?: string | null;
}

export interface PluginMcpToolInfo {
  slug: string;
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
  read_only: boolean;
}

export interface PluginDomainOverride {
  domain: string;
  enabled: boolean | null;
  settings: Record<string, unknown>;
  updated_at?: string;
}

export interface InstalledPluginRecord {
  slug: string;
  name: string;
  active_version: string;
  previous_version: string | null;
  installed_versions: string[];
  enabled: boolean;
  source_type: string;
  source_url: string;
  source_ref: string;
  source_subpath: string;
  sha256: string;
  signature_status?: 'verified' | 'unsigned' | string;
  signature_key_id?: string | null;
  domain_scope_mode?: 'all' | 'allowlist';
  scoped_domains?: string[];
  domain_overrides?: PluginDomainOverride[];
  manifest: import('@/lib/pluginManifest').PluginManifest;
  settings: Record<string, unknown>;
  scan_report?: import('@/lib/pluginManifest').PhpSecurityScanResult;
  error_count: number;
  last_error: string;
  installed_at: string;
  updated_at?: string;
}

export interface PluginEventRecord {
  id: number;
  slug: string;
  event: string;
  actor: string;
  meta: Record<string, unknown>;
  created_at: string;
}

export interface PluginCredentialProfileInfo {
  id: string;
  type: string;
  allowed_hosts: string[];
  configured: boolean;
}

export interface PluginSigningCapabilities {
  sodium_available: boolean;
  require_signature: boolean;
  trusted_key_ids: string[];
  trusted_keys_count: number;
}

export interface PluginCapabilitiesInfo {
  enabled: boolean;
  safe_mode: boolean;
  max_zip_mb: number;
  max_uncompressed_mb: number;
  max_files: number;
  allow_url_install: boolean;
  allowed_zip_hosts: string[];
  block_high_risk_php: boolean;
  max_runtime_errors: number;
  supported_git_providers: string[];
  zip_extension_loaded: boolean;
  sqlite_extension_loaded: boolean;
  domain_scoping?: boolean;
  signing?: PluginSigningCapabilities;
  credential_profiles?: PluginCredentialProfileInfo[];
  registries?: {
    configured_urls: string[];
    allowed_registry_hosts: string[];
  };
}

export interface ExamplePluginItem {
  id: string;
  slug: string;
  name: string;
  version: string;
  category: import('@/lib/plugins/types').ExamplePluginCategory;
  summary: string;
  highlights: string[];
  testScenario: string;
  manifest: import('@/lib/pluginManifest').PluginManifest;
  files: Record<string, string>;
  zipUrl: string;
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

export interface EditableCompactHost {
  id: string;
  name: string;
  url: string;
  key: string;
  secret: string;
  env: 'production' | 'staging' | 'development';
  provider: string;
  ro: boolean;
}

export interface EditableCompactConfig {
  admin: string;
  mcp: string;
  key: string;
  hosts: EditableCompactHost[];
}

export interface DecodedCompactConfigResult {
  ok: boolean;
  format?: 'phcfg' | 'json' | 'base64';
  config?: EditableCompactConfig;
  error?: string;
}

function decodeBase64Utf8(payload: string): string {
  const normalized = payload.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(padLen);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function normalizeEditableHost(raw: unknown): EditableCompactHost | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const h = raw as Record<string, unknown>;
  const rawEnv = asString(h.env ?? h.environment).trim();
  const env: 'production' | 'staging' | 'development' =
    rawEnv === 'staging' || rawEnv === 'development' ? rawEnv : 'production';
  const rawRo = h.ro ?? h.read_only ?? h.readOnly;
  return {
    id: asString(h.id).trim(),
    name: asString(h.name).trim(),
    url: asString(h.url ?? h.endpointUrl ?? h.endpoint).trim(),
    key: asString(h.key ?? h.api_key ?? h.apiKey).trim(),
    secret: asString(h.secret ?? h.hmac_secret ?? h.hmacSecret).trim(),
    env,
    provider: asString(h.provider).trim(),
    ro: Boolean(rawRo),
  };
}

export function decodeCompactConfigToken(rawInput: string): DecodedCompactConfigResult {
  let trimmed = (rawInput || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Paste a PAPIHOST_CONFIG value (phcfg_... or JSON) to import.' };
  }

  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && !trimmed.startsWith('{"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }

  let jsonText = '';
  let format: 'phcfg' | 'json' | 'base64' = 'json';

  if (trimmed.startsWith('{')) {
    format = 'json';
    jsonText = trimmed;
  } else {
    const isPrefixed = trimmed.startsWith('phcfg_');
    format = isPrefixed ? 'phcfg' : 'base64';
    const payload = (isPrefixed ? trimmed.slice('phcfg_'.length) : trimmed).replace(/\s+/g, '');
    if (!payload) {
      return { ok: false, error: 'The phcfg_ token payload is empty.' };
    }
    try {
      const decoded = decodeBase64Utf8(payload).trim();
      if (!decoded.startsWith('{')) {
        return {
          ok: false,
          error: 'Decoded payload is not a JSON object. Check that the full token was copied.',
        };
      }
      jsonText = decoded;
    } catch {
      return {
        ok: false,
        error: 'Could not decode base64/phcfg_ payload. Check for truncated or invalid characters.',
      };
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: 'Decoded PAPIHOST_CONFIG payload is not valid JSON.' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'PAPIHOST_CONFIG must decode to a JSON object.' };
  }

  const obj = parsed as Record<string, unknown>;
  const hosts: EditableCompactHost[] = [];

  if (obj.host !== undefined) {
    const single = normalizeEditableHost(obj.host);
    if (single) hosts.push(single);
  }
  if (Array.isArray(obj.hosts)) {
    for (const item of obj.hosts) {
      const normalized = normalizeEditableHost(item);
      if (normalized) hosts.push(normalized);
    }
  }

  return {
    ok: true,
    format,
    config: {
      admin: asString(obj.admin ?? obj.adminPasscode ?? obj.admin_passcode).trim(),
      mcp: asString(obj.mcp ?? obj.mcpToken ?? obj.mcp_token).trim(),
      key: asString(obj.key ?? obj.encryptionKey ?? obj.encryption_key).trim(),
      hosts,
    },
  };
}

export function buildCompactConfigPayload(
  config: EditableCompactConfig
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  const admin = config.admin.trim();
  const mcp = config.mcp.trim();
  const key = config.key.trim();

  if (admin) payload.admin = admin;
  if (mcp) payload.mcp = mcp;
  if (key) payload.key = key;

  const hosts = config.hosts
    .filter((h) => h.url.trim() || h.key.trim() || h.secret.trim() || h.name.trim())
    .map((h) => {
      const entry: Record<string, unknown> = {
        ...(h.id.trim() ? { id: h.id.trim() } : {}),
        ...(h.name.trim() ? { name: h.name.trim() } : {}),
        url: h.url.trim(),
        key: h.key.trim(),
        secret: h.secret.trim(),
        ...(h.env !== 'production' ? { env: h.env } : {}),
        ...(h.provider.trim() ? { provider: h.provider.trim() } : {}),
        ...(h.ro ? { ro: true } : {}),
      };
      return entry;
    });

  if (hosts.length > 0) {
    payload.hosts = hosts;
  }

  return payload;
}

