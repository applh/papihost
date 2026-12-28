export const MCP_SERVER_NAME = 'papihost-mcp';
export const MCP_SERVER_VERSION = '1.4.0';
export const MCP_PROTOCOL_VERSION = '2025-03-26';

export type McpErrorCode =
  | 'DB_NOT_FOUND'
  | 'FILE_NOT_FOUND'
  | 'CONFLICT'
  | 'VALIDATION_ERROR'
  | 'QUOTA_EXCEEDED'
  | 'RATE_LIMITED'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'TIMEOUT'
  | 'INTERNAL_ERROR';

export interface McpTokenPolicy {
  capabilities?: string[];
  allowed_dbs?: string[];
  allowed_vfs_prefixes?: string[];
  allowed_kv_prefixes?: string[];
  email_daily_cap?: number;
  read_only?: boolean;
  expires_at?: string;
}

export interface McpToolAnnotations {
  title?: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface McpToolResultEnvelope {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent: Record<string, unknown>;
  isError: boolean;
}

const VALID_CAPABILITIES = new Set([
  'sqlite:read',
  'sqlite:write',
  'mariadb:read',
  'mariadb:write',
  'vfs:read',
  'vfs:write',
  'kv:read',
  'kv:write',
  'schedule:read',
  'schedule:write',
  'webhook:send',
  'email:send',
  'email:read',
  'workspace:read',
  'admin:*',
]);

function normalizeStringList(raw: unknown, maxItems = 64, lowercase = false): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    let clean = item.trim();
    if (lowercase) clean = clean.toLowerCase();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function sanitizeMcpPolicy(raw: unknown): McpTokenPolicy | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const input = raw as Record<string, unknown>;
  const policy: McpTokenPolicy = {};

  if (Array.isArray(input.capabilities)) {
    const caps = normalizeStringList(input.capabilities, 32, true).filter(
      (c) => VALID_CAPABILITIES.has(c) || c === '*'
    );
    if (caps.length > 0) policy.capabilities = caps;
  }

  if (Array.isArray(input.allowed_dbs)) {
    const dbs = normalizeStringList(input.allowed_dbs, 64, true).filter((d) =>
      /^[a-z0-9][a-z0-9_-]{0,47}$/.test(d)
    );
    if (dbs.length > 0) policy.allowed_dbs = dbs;
  }

  if (Array.isArray(input.allowed_vfs_prefixes)) {
    const prefixes = normalizeStringList(input.allowed_vfs_prefixes, 64, false).map((p) =>
      p.replace(/^\/+/, '').replace(/\/+/g, '/')
    );
    const nonEmpty = prefixes.filter(Boolean);
    if (nonEmpty.length > 0) policy.allowed_vfs_prefixes = nonEmpty;
  }

  if (Array.isArray(input.allowed_kv_prefixes)) {
    const prefixes = normalizeStringList(input.allowed_kv_prefixes, 64, false);
    if (prefixes.length > 0) policy.allowed_kv_prefixes = prefixes;
  }

  if (typeof input.email_daily_cap === 'number' && Number.isFinite(input.email_daily_cap)) {
    const cap = Math.floor(input.email_daily_cap);
    if (cap >= 0) policy.email_daily_cap = Math.min(cap, 10000);
  }

  if (typeof input.read_only === 'boolean' && input.read_only) {
    policy.read_only = true;
  }

  if (typeof input.expires_at === 'string' && input.expires_at.trim()) {
    const parsed = Date.parse(input.expires_at.trim());
    if (Number.isFinite(parsed)) {
      policy.expires_at = new Date(parsed).toISOString();
    }
  }

  return Object.keys(policy).length > 0 ? policy : undefined;
}

function camelToSnake(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}

const SHORT_KEY_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  db: 'db_name',
  database: 'db_name',
  database_name: 'db_name',
  member: 'member_id',
  hostId: 'host_id',
  maxRows: 'max_rows',
  dryRun: 'dry_run',
  readOnly: 'read_only',
  autoCreate: 'auto_create',
  ifMatch: 'if_match',
  ttl: 'ttl_seconds',
  ttlSeconds: 'ttl_seconds',
  ttlMode: 'ttl_mode',
  idempotencyKey: 'idempotency_key',
  replyTo: 'reply_to',
  fromName: 'from_name',
  vfsAttachments: 'vfs_attachments',
  cronExpr: 'cron',
  cron_expr: 'cron',
  intervalSeconds: 'interval_seconds',
  signingSecret: 'signing_secret',
  scheduleId: 'schedule_id',
  webhookUrl: 'url',
  dest: 'to_path',
  destination: 'to_path',
  from: 'from_path',
  source: 'from_path',
  destPath: 'to_path',
  dest_path: 'to_path',
  targetPath: 'dest_path',
});

export function normalizeMcpArgs(
  rawArgs: Record<string, unknown> | undefined | null,
  toolName = ''
): Record<string, unknown> {
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    return {};
  }
  const normalized: Record<string, unknown> = { ...rawArgs };

  // 1. Convert camelCase keys to snake_case when snake_case is not already explicitly provided
  for (const [key, value] of Object.entries(rawArgs)) {
    if (value === undefined) continue;
    const snake = camelToSnake(key);
    if (snake !== key && normalized[snake] === undefined) {
      normalized[snake] = value;
    }
  }

  // 2. Apply safe shorthand aliases depending on context
  for (const [alias, canonical] of Object.entries(SHORT_KEY_ALIASES)) {
    if (alias === 'source' && toolName === 'papihost_tail_logs') continue;
    if (alias === 'from' && toolName === 'papihost_send_email') continue;
    if (alias === 'targetPath' && toolName !== 'papihost_workspace_db_backup_to_vfs') continue;
    if (normalized[alias] !== undefined && normalized[canonical] === undefined) {
      normalized[canonical] = normalized[alias];
    }
  }

  // Special-case VFS move where `to` may be used as `to_path`
  if (toolName === 'papihost_workspace_vfs_move') {
    if (normalized.to !== undefined && normalized.to_path === undefined) {
      normalized.to_path = normalized.to;
    }
    if (normalized.from !== undefined && normalized.from_path === undefined) {
      normalized.from_path = normalized.from;
    }
  }

  // Special-case SQLite backup to VFS where `path` or `target_path` maps to `dest_path`
  if (toolName === 'papihost_workspace_db_backup_to_vfs') {
    if (normalized.path !== undefined && normalized.dest_path === undefined) {
      normalized.dest_path = normalized.path;
    }
    if (normalized.target_path !== undefined && normalized.dest_path === undefined) {
      normalized.dest_path = normalized.target_path;
    }
  }

  return normalized;
}

export function matchesAllowedPrefix(target: string, prefixes: string[]): boolean {
  const cleanTarget = target.replace(/^\/+/, '');
  for (const raw of prefixes) {
    const cleanPrefix = raw.replace(/^\/+/, '');
    if (!cleanPrefix || cleanPrefix === '*') return true;
    if (cleanTarget === cleanPrefix || cleanTarget.startsWith(cleanPrefix)) {
      return true;
    }
  }
  return false;
}

export function inferToolCapability(toolName: string, args: Record<string, unknown> = {}): {
  capability: string;
  isWrite: boolean;
} {
  if (
    toolName === 'papihost_whoami' ||
    toolName === 'papihost_server_status' ||
    toolName === 'papihost_workspace_status' ||
    toolName === 'papihost_get_member'
  ) {
    return { capability: 'workspace:read', isWrite: false };
  }

  if (toolName.startsWith('papihost_workspace_db_')) {
    if (
      toolName === 'papihost_workspace_db_list' ||
      toolName === 'papihost_workspace_db_info' ||
      toolName === 'papihost_workspace_db_query_readonly'
    ) {
      return { capability: 'sqlite:read', isWrite: false };
    }
    if (toolName === 'papihost_workspace_db_query') {
      const mode = typeof args.mode === 'string' ? args.mode.toLowerCase() : 'tables';
      const sql = typeof args.sql === 'string' ? args.sql.trim() : '';
      const readOnlySql =
        mode === 'tables' ||
        mode === 'describe' ||
        args.read_only === true ||
        /^(SELECT|PRAGMA|EXPLAIN|WITH)\b/i.test(sql);
      return readOnlySql
        ? { capability: 'sqlite:read', isWrite: false }
        : { capability: 'sqlite:write', isWrite: true };
    }
    return { capability: 'sqlite:write', isWrite: true };
  }

  if (toolName.startsWith('papihost_workspace_mariadb_')) {
    if (toolName === 'papihost_workspace_mariadb_list') {
      return { capability: 'mariadb:read', isWrite: false };
    }
    if (toolName === 'papihost_workspace_mariadb_query') {
      const mode = typeof args.mode === 'string' ? args.mode.toLowerCase() : 'query';
      const sql = typeof args.sql === 'string' ? args.sql.trim() : '';
      const readOnlySql =
        mode === 'tables' ||
        mode === 'describe' ||
        args.read_only === true ||
        /^(SELECT|SHOW|DESCRIBE|DESC|EXPLAIN)\b/i.test(sql);
      return readOnlySql
        ? { capability: 'mariadb:read', isWrite: false }
        : { capability: 'mariadb:write', isWrite: true };
    }
    return { capability: 'mariadb:write', isWrite: true };
  }

  if (toolName.startsWith('papihost_workspace_vfs_')) {
    const readTools = new Set([
      'papihost_workspace_vfs_list',
      'papihost_workspace_vfs_read',
      'papihost_workspace_vfs_stat',
      'papihost_workspace_vfs_search',
      'papihost_workspace_vfs_export',
      'papihost_workspace_vfs_presign_download',
    ]);
    return readTools.has(toolName)
      ? { capability: 'vfs:read', isWrite: false }
      : { capability: 'vfs:write', isWrite: true };
  }

  if (toolName.startsWith('papihost_workspace_kv_')) {
    const readTools = new Set(['papihost_workspace_kv_get', 'papihost_workspace_kv_list']);
    return readTools.has(toolName)
      ? { capability: 'kv:read', isWrite: false }
      : { capability: 'kv:write', isWrite: true };
  }

  if (toolName.startsWith('papihost_workspace_schedule_')) {
    const readTools = new Set([
      'papihost_workspace_schedule_list',
      'papihost_workspace_schedule_runs',
    ]);
    return readTools.has(toolName)
      ? { capability: 'schedule:read', isWrite: false }
      : { capability: 'schedule:write', isWrite: true };
  }

  if (toolName === 'papihost_workspace_webhook_send') {
    return { capability: 'webhook:send', isWrite: true };
  }

  if (toolName === 'papihost_send_email') {
    return { capability: 'email:send', isWrite: true };
  }
  if (toolName === 'papihost_email_status' || toolName === 'papihost_list_email_logs') {
    return { capability: 'email:read', isWrite: false };
  }

  const readOnlyAdminPrefixes = [
    'papihost_list_',
    'papihost_get_',
    'papihost_host_health',
    'papihost_read_',
    'papihost_search_',
    'papihost_tail_',
  ];
  const isReadOnlyAdmin =
    readOnlyAdminPrefixes.some((p) => toolName.startsWith(p)) ||
    toolName.endsWith('_list') ||
    toolName.endsWith('_get') ||
    toolName.endsWith('_schema') ||
    toolName.endsWith('_capabilities') ||
    toolName.endsWith('_validate') ||
    toolName.endsWith('_inspect') ||
    toolName.endsWith('_tables') ||
    toolName.endsWith('_describe') ||
    toolName.endsWith('_events') ||
    toolName.endsWith('_submissions');

  return { capability: 'admin:*', isWrite: !isReadOnlyAdmin };
}

export function enforceMcpTokenPolicy(
  policy: McpTokenPolicy | undefined,
  toolName: string,
  args: Record<string, unknown>
): { ok: true } | { ok: false; code: McpErrorCode; message: string } {
  if (!policy) return { ok: true };

  if (policy.expires_at) {
    const expMs = Date.parse(policy.expires_at);
    if (Number.isFinite(expMs) && Date.now() > expMs) {
      return {
        ok: false,
        code: 'UNAUTHORIZED',
        message: `MCP token expired at ${policy.expires_at}.`,
      };
    }
  }

  const { capability, isWrite } = inferToolCapability(toolName, args);

  if (policy.read_only && isWrite) {
    return {
      ok: false,
      code: 'FORBIDDEN',
      message: `Token policy is read-only and blocks mutating tool "${toolName}".`,
    };
  }

  if (policy.capabilities && policy.capabilities.length > 0) {
    const allowed = new Set(policy.capabilities);
    const hasAccess =
      allowed.has('*') ||
      allowed.has('admin:*') ||
      allowed.has(capability) ||
      (capability === 'workspace:read' && allowed.size > 0);
    if (!hasAccess) {
      return {
        ok: false,
        code: 'FORBIDDEN',
        message: `Token policy lacks required capability "${capability}" for tool "${toolName}".`,
      };
    }
  }

  if (
    policy.allowed_dbs &&
    policy.allowed_dbs.length > 0 &&
    toolName.startsWith('papihost_workspace_db_') &&
    toolName !== 'papihost_workspace_db_list'
  ) {
    const dbName =
      typeof args.db_name === 'string' && args.db_name.trim()
        ? args.db_name.trim().toLowerCase()
        : 'main';
    if (!policy.allowed_dbs.includes(dbName)) {
      return {
        ok: false,
        code: 'FORBIDDEN',
        message: `Token policy restricts SQLite access to [${policy.allowed_dbs.join(', ')}]; database "${dbName}" is not allowed.`,
      };
    }
  }

  if (
    policy.allowed_vfs_prefixes &&
    policy.allowed_vfs_prefixes.length > 0 &&
    toolName.startsWith('papihost_workspace_vfs_')
  ) {
    const candidatePaths: string[] = [];
    for (const k of ['path', 'prefix', 'from_path', 'to_path']) {
      if (typeof args[k] === 'string' && args[k].trim()) {
        candidatePaths.push(args[k].trim());
      }
    }
    if (toolName === 'papihost_workspace_vfs_export' || toolName === 'papihost_workspace_vfs_import') {
      return {
        ok: false,
        code: 'FORBIDDEN',
        message: `Token policy with VFS prefix confinement does not permit full archive "${toolName}".`,
      };
    }
    for (const p of candidatePaths) {
      if (!matchesAllowedPrefix(p, policy.allowed_vfs_prefixes)) {
        return {
          ok: false,
          code: 'FORBIDDEN',
          message: `Token policy denies VFS access to path "${p}" outside allowed prefixes [${policy.allowed_vfs_prefixes.join(', ')}].`,
        };
      }
    }
  }

  if (
    policy.allowed_kv_prefixes &&
    policy.allowed_kv_prefixes.length > 0 &&
    toolName.startsWith('papihost_workspace_kv_')
  ) {
    const candidateKey =
      typeof args.key === 'string' && args.key.trim()
        ? args.key.trim()
        : typeof args.prefix === 'string' && args.prefix.trim()
          ? args.prefix.trim()
          : '';
    if (candidateKey && !matchesAllowedPrefix(candidateKey, policy.allowed_kv_prefixes)) {
      return {
        ok: false,
        code: 'FORBIDDEN',
        message: `Token policy denies KV access to "${candidateKey}" outside allowed prefixes [${policy.allowed_kv_prefixes.join(', ')}].`,
      };
    }
  }

  return { ok: true };
}

export function classifyError(message: string, httpStatus?: number): McpErrorCode {
  const lower = (message || '').toLowerCase();
  if (httpStatus === 401 || lower.includes('unauthorized') || lower.includes('expired')) {
    return 'UNAUTHORIZED';
  }
  if (
    httpStatus === 403 ||
    lower.includes('access denied') ||
    lower.includes('forbidden') ||
    lower.includes('not permitted') ||
    lower.includes('read-only') ||
    lower.includes('scoped exclusively')
  ) {
    return 'FORBIDDEN';
  }
  if (httpStatus === 409 || lower.includes('conflict') || lower.includes('if_match') || lower.includes('already exists')) {
    return 'CONFLICT';
  }
  if (httpStatus === 429 || lower.includes('rate limit') || lower.includes('too many') || lower.includes('daily cap')) {
    return 'RATE_LIMITED';
  }
  if (lower.includes('quota')) {
    return 'QUOTA_EXCEEDED';
  }
  if (httpStatus === 408 || httpStatus === 504 || lower.includes('timed out') || lower.includes('timeout')) {
    return 'TIMEOUT';
  }
  if (lower.includes('database') && lower.includes('not found')) {
    return 'DB_NOT_FOUND';
  }
  if (httpStatus === 404 || lower.includes('not found') || lower.includes('does not exist')) {
    return 'FILE_NOT_FOUND';
  }
  if (
    httpStatus === 400 ||
    httpStatus === 422 ||
    lower.includes('invalid') ||
    lower.includes('missing required') ||
    lower.includes('must be')
  ) {
    return 'VALIDATION_ERROR';
  }
  return 'INTERNAL_ERROR';
}

export function toolSuccess(data: unknown): McpToolResultEnvelope {
  const structuredContent: Record<string, unknown> =
    data && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : { value: data };

  return {
    content: [
      {
        type: 'text',
        text: typeof data === 'string' ? data : JSON.stringify(data, null, 2),
      },
    ],
    structuredContent,
    isError: false,
  };
}

export function toolError(
  code: McpErrorCode,
  message: string,
  extra: Record<string, unknown> = {}
): McpToolResultEnvelope {
  const payload: Record<string, unknown> = {
    ok: false,
    code,
    error: message,
    message,
    ...extra,
  };
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2),
      },
    ],
    structuredContent: payload,
    isError: true,
  };
}

export function inferToolAnnotations(toolName: string): McpToolAnnotations {
  const destructive =
    toolName.includes('_delete') ||
    toolName.includes('_drop') ||
    toolName.includes('_revoke') ||
    toolName.includes('_uninstall') ||
    toolName.includes('_purge') ||
    toolName.includes('_rollback');

  const openWorld =
    toolName.includes('email') ||
    toolName.includes('webhook') ||
    toolName.includes('schedule') ||
    toolName.includes('fetch_url') ||
    toolName.includes('from_url') ||
    toolName.includes('test_proxy') ||
    toolName.includes('registry') ||
    toolName.includes('check_updates');

  const { isWrite } = inferToolCapability(toolName);
  const idempotent =
    !isWrite ||
    toolName.includes('_set') ||
    toolName.includes('_upsert') ||
    toolName.includes('_write') ||
    toolName.includes('_enable') ||
    toolName.includes('_disable') ||
    toolName.includes('_kv_set') ||
    toolName.includes('_kv_delete');

  return {
    readOnlyHint: !isWrite,
    destructiveHint: destructive,
    idempotentHint: idempotent,
    openWorldHint: openWorld,
  };
}

export function inferToolOutputSchema(toolName: string): Record<string, unknown> {
  if (toolName === 'papihost_whoami') {
    return {
      type: 'object',
      properties: {
        actor: { type: 'string' },
        scope: { type: 'object' },
        serverVersion: { type: 'string' },
        protocolVersion: { type: 'string' },
        toolsCount: { type: 'integer' },
        policy: { type: ['object', 'null'] },
      },
      required: ['actor', 'scope', 'serverVersion', 'protocolVersion'],
      additionalProperties: true,
    };
  }
  if (toolName === 'papihost_server_status') {
    return {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        server: { type: 'string' },
        version: { type: 'string' },
        protocolVersion: { type: 'string' },
        capabilities: { type: 'object' },
      },
      required: ['ok', 'server', 'version', 'protocolVersion'],
      additionalProperties: true,
    };
  }
  return {
    type: 'object',
    additionalProperties: true,
  };
}

export function buildWellKnownMcpManifest(origin: string): Record<string, unknown> {
  const cleanOrigin = origin.replace(/\/+$/, '');
  return {
    schema_version: '1.0',
    server: {
      name: MCP_SERVER_NAME,
      version: MCP_SERVER_VERSION,
      description: 'PapiHost Control Plane MCP Server for PHP shared hosting, isolated SQLite/MariaDB/VFS/KV workspaces, and scheduled webhooks.',
    },
    protocol_version: MCP_PROTOCOL_VERSION,
    transport: {
      type: 'streamable-http',
      endpoint: `${cleanOrigin}/api/mcp`,
      supports_sse_post: true,
      supports_json_post: true,
      stateless: true,
    },
    auth: {
      type: 'bearer',
      header: 'Authorization',
      scheme: 'Bearer',
      scoped_tokens: true,
      policy_fields: [
        'capabilities',
        'allowed_dbs',
        'allowed_vfs_prefixes',
        'allowed_kv_prefixes',
        'email_daily_cap',
        'read_only',
        'expires_at',
      ],
    },
    capabilities: {
      tools: true,
      structured_content: true,
      tool_annotations: true,
      output_schema: true,
      resources: true,
      resource_templates: true,
      prompts: true,
      kv_store: true,
      scheduled_webhooks: true,
      mariadb_batch: true,
      sqlite_batch: true,
      vfs_presigned_downloads: true,
    },
    error_codes: [
      'DB_NOT_FOUND',
      'FILE_NOT_FOUND',
      'CONFLICT',
      'VALIDATION_ERROR',
      'QUOTA_EXCEEDED',
      'RATE_LIMITED',
      'UNAUTHORIZED',
      'FORBIDDEN',
      'TIMEOUT',
      'INTERNAL_ERROR',
    ],
  };
}
