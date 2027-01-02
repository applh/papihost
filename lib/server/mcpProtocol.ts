import crypto from 'node:crypto';

export const MCP_PROTOCOL_VERSION = '2025-03-26';
export const MCP_SERVER_NAME = 'papihost-mcp';
export const MCP_SERVER_VERSION = '1.8.1';
export const MCP_LATEST_BREAKING_CHANGE_VERSION = '1.6.1';

/**
 * Canonical sorted list of file extensions blocked for workspace VFS/binary uploads.
 * Must stay in 100% parity with php-src/src/Core/BinaryUploadValidator::disallowedExtensions().
 */
export const WORKSPACE_DISALLOWED_UPLOAD_EXTENSIONS: readonly string[] = [
  'appimage',
  'asp',
  'aspx',
  'bash',
  'bat',
  'cjs',
  'class',
  'cmd',
  'com',
  'csh',
  'deb',
  'dll',
  'dylib',
  'elf',
  'exe',
  'hta',
  'htm',
  'html',
  'jar',
  'js',
  'jsp',
  'jsx',
  'ksh',
  'mht',
  'mhtml',
  'mjs',
  'msi',
  'phar',
  'php',
  'php5',
  'php7',
  'php8',
  'phtml',
  'ps1',
  'rpm',
  'scr',
  'sh',
  'shtml',
  'so',
  'svg',
  'svgz',
  'swf',
  'xhtml',
  'xsl',
  'xslt',
  'zsh',
] as const;

export const DEFAULT_WORKSPACE_QUOTA_BYTES = 26_214_400; // 25 MB
export const DEFAULT_WORKSPACE_MAX_SINGLE_FILE_BYTES = 26_214_400; // 25 MB

export type McpErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'FILE_NOT_FOUND'
  | 'DB_NOT_FOUND'
  | 'CONFLICT'
  | 'QUOTA_EXCEEDED'
  | 'RATE_LIMITED'
  | 'INTERNAL_ERROR';

export interface McpTokenPolicy {
  capabilities?: string[];
  allowed_dbs?: string[];
  allowed_vfs_prefixes?: string[];
  allowed_kv_prefixes?: string[];
  allowed_projects?: string[];
  read_only?: boolean;
  allow_agent_upgrade?: boolean;
  email_daily_cap?: number;
  expires_at?: string;
}

export interface McpToolAnnotations {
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

const ALLOWED_CAPABILITIES = new Set([
  'sqlite',
  'mariadb',
  'vfs',
  'kv',
  'schedules',
  'email',
  'files',
  'deploy',
  'domains',
  'forms',
  'plugins',
  'members',
  'backups',
  'cron',
  'tokens',
  'hosts',
  'hub',
  'github_read',
]);

const META_TOOLS = new Set(['papihost_whoami', 'papihost_server_status']);

const READ_ONLY_TOOL_SUFFIXES = [
  '_list',
  '_get',
  '_read',
  '_stat',
  '_search',
  '_info',
  '_status',
  '_health',
  '_logs',
  '_inspect',
  '_schema',
  '_capabilities',
  '_validate',
  '_events',
  '_test',
  '_tools',
  '_runs',
  '_submissions',
  '_presign_download',
  '_export',
  '_get_html',
  '_get_php_src',
  '_list_files',
  '_list_hosts',
  '_list_members',
  '_list_backups',
  '_list_releases',
  '_list_cron',
  '_list_php_tokens',
  '_list_email_logs',
  '_tail_logs',
  '_test_proxy',
  '_check_updates',
  '_tags',
  '_stats',
  '_digest',
  '_activity',
  '_export_bundle',
  '_changes',
  '_stat_batch',
  '_presign_download_batch',
  '_changelog',
  '_manifest',
  '_repo_tree',
  '_read_file',
  '_readme',
];

const DESTRUCTIVE_TOOL_KEYWORDS = [
  '_delete',
  '_drop',
  '_revoke',
  '_uninstall',
  '_purge',
  '_rollback',
];

const CAMEL_AND_SHORTHAND_ALIASES: Record<string, string> = {
  hostId: 'host_id',
  memberId: 'member_id',
  db: 'db_name',
  dbName: 'db_name',
  dryRun: 'dry_run',
  autoCreate: 'auto_create',
  maxRows: 'max_rows',
  maxDepth: 'max_depth',
  expectedSha256: 'expected_sha256',
  maxBytes: 'max_bytes',
  expiresInSeconds: 'expires_in_seconds',
  maxMatches: 'max_matches',
  ttlSeconds: 'ttl_seconds',
  ttlMode: 'ttl_mode',
  fromPath: 'from_path',
  toPath: 'to_path',
  scheduleId: 'schedule_id',
  signingSecret: 'signing_secret',
  intervalSeconds: 'interval_seconds',
  maxRetries: 'max_retries',
  allowEmail: 'allow_email',
  expiresAt: 'expires_at',
  expiresInHours: 'expires_in_hours',
  expiresInDays: 'expires_in_days',
  idempotencyKey: 'idempotency_key',
  vfsAttachments: 'vfs_attachments',
  messageId: 'message_id',
  replyTo: 'reply_to',
  fromName: 'from_name',
  includeRevoked: 'include_revoked',
  includeHtml: 'include_html',
  tokenId: 'token_id',
  uploadId: 'upload_id',
  chunkIndex: 'chunk_index',
  totalChunks: 'total_chunks',
  chunkBase64: 'chunk_base64',
  zipBase64: 'zip_base64',
  ifMatch: 'if_match',
  purgeWorkspace: 'purge_workspace',
  purgeData: 'purge_data',
  quotaMb: 'quota_mb',
  roleExpiresAt: 'role_expires_at',
  contentMarkdown: 'content_markdown',
  examplesMarkdown: 'examples_markdown',
  antiPatternsMarkdown: 'anti_patterns_markdown',
  expectedVersion: 'expected_version',
  trustLevel: 'trust_level',
  includeCommunity: 'include_community',
  problemStatement: 'problem_statement',
  proposedSolution: 'proposed_solution',
  targetArea: 'target_area',
  useCaseProject: 'use_case_project',
  useCaseNote: 'use_case_note',
  projectName: 'project_name',
  bodyMarkdown: 'body_markdown',
  featureId: 'feature_id',
  adminResponse: 'admin_response',
  shippedInVersion: 'shipped_in_version',
  mariadbAlias: 'mariadb_alias',
  tablePrefix: 'table_prefix',
  migrateFromSqlite: 'migrate_from_sqlite',
  updatedSince: 'updated_since',
  sortBy: 'sort_by',
  includeRevisions: 'include_revisions',
  eventType: 'event_type',
  onboardingOnly: 'onboarding_only',
  includeExamples: 'include_examples',
  includeAntiPatterns: 'include_anti_patterns',
  includeTip: 'include_tip',
  allowAgentUpgrade: 'allow_agent_upgrade',
  expectedPlanHash: 'expected_plan_hash',
  autoRollback: 'auto_rollback',
  clearOpcache: 'clear_opcache',
  healthCheckUrl: 'health_check_url',
  healthCheckStatus: 'health_check_status',
  moderationNotes: 'moderation_notes',
  supersedesSlug: 'supersedes_slug',
  resetDeadLetter: 'reset_dead_letter',
  runImmediately: 'run_immediately',
  sinceCursor: 'since_cursor',
  includeDeleted: 'include_deleted',
  sourcePath: 'source_path',
  destPath: 'dest_path',
  pathOrPrefix: 'path_or_prefix',
  targetMemberId: 'target_member_id',
  ownerMemberId: 'owner_member_id',
  maxDownloads: 'max_downloads',
  shareId: 'share_id',
  repoUrl: 'repo_url',
  runtimeVersions: 'runtime_versions',
  exposedContracts: 'exposed_contracts',
  currentPhase: 'current_phase',
  fromProject: 'from_project',
  toProjects: 'to_projects',
  linkedFeatureId: 'linked_feature_id',
  linkedStandardSlugs: 'linked_standard_slugs',
  contractJson: 'contract_json',
  contractPatchJson: 'contract_patch_json',
  summaryMarkdown: 'summary_markdown',
  messageMarkdown: 'message_markdown',
  acceptanceCriteria: 'acceptance_criteria',
  handoffId: 'handoff_id',
  forProject: 'for_project',
  unreadOnly: 'unread_only',
  upToCursor: 'up_to_cursor',
  sinceHash: 'since_hash',
  sinceVersion: 'since_version',
  manifestPath: 'manifest_path',
  pathPrefix: 'path_prefix',
  maxEntries: 'max_entries',
  startLine: 'start_line',
  maxLines: 'max_lines',
  verifyManifestSha256: 'verify_manifest_sha256',
  docType: 'doc_type',
  logicalPath: 'logical_path',
  vfsPath: 'vfs_path',
  docId: 'doc_id',
  includeContent: 'include_content',
  runId: 'run_id',
  allowedProjects: 'allowed_projects',
};

function normalizeStringList(
  raw: unknown,
  maxItems: number,
  maxLength: number,
  transform?: (value: string) => string
): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > maxLength) continue;
    const finalValue = transform ? transform(trimmed) : trimmed;
    if (!finalValue || seen.has(finalValue)) continue;
    seen.add(finalValue);
    out.push(finalValue);
    if (out.length >= maxItems) break;
  }
  return out.length > 0 ? out : undefined;
}

export function sanitizeMcpPolicy(raw: unknown): McpTokenPolicy | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const input = raw as Record<string, unknown>;
  const policy: McpTokenPolicy = {};

  const caps = normalizeStringList(input.capabilities, 32, 40, (v) => v.toLowerCase());
  if (caps) {
    const validCaps = caps.filter((c) => ALLOWED_CAPABILITIES.has(c));
    if (validCaps.length > 0) policy.capabilities = validCaps;
  }

  const allowedDbs = normalizeStringList(input.allowed_dbs, 64, 48, (v) => v.toLowerCase());
  if (allowedDbs) policy.allowed_dbs = allowedDbs;

  const allowedVfs = normalizeStringList(input.allowed_vfs_prefixes, 64, 160, (v) =>
    v.replace(/\\/g, '/').replace(/^\/+/, '')
  );
  if (allowedVfs) policy.allowed_vfs_prefixes = allowedVfs;

  const allowedKv = normalizeStringList(input.allowed_kv_prefixes, 64, 120);
  if (allowedKv) policy.allowed_kv_prefixes = allowedKv;

  const allowedProjects = normalizeStringList(input.allowed_projects, 32, 64, (v) => v.toLowerCase());
  if (allowedProjects) {
    const validProjects = allowedProjects.filter((p) => /^[a-z0-9._-]{1,64}$/.test(p));
    if (validProjects.length > 0) policy.allowed_projects = validProjects;
  }

  if (input.read_only === true) {
    policy.read_only = true;
  }

  if (input.allow_agent_upgrade === true) {
    policy.allow_agent_upgrade = true;
  }

  if (typeof input.email_daily_cap === 'number' && Number.isFinite(input.email_daily_cap)) {
    const cap = Math.floor(input.email_daily_cap);
    if (cap >= 0 && cap <= 10000) {
      policy.email_daily_cap = cap;
    }
  }

  if (typeof input.expires_at === 'string' && input.expires_at.trim()) {
    const parsedMs = Date.parse(input.expires_at.trim());
    if (Number.isFinite(parsedMs)) {
      policy.expires_at = new Date(parsedMs).toISOString();
    }
  }

  return Object.keys(policy).length > 0 ? policy : undefined;
}

const EXPLICIT_MUTATING_TOOLS = new Set(['papihost_handoff_update_status']);

export function isMutatingTool(toolName: string, args: Record<string, unknown> = {}): boolean {
  if (META_TOOLS.has(toolName)) return false;
  if (EXPLICIT_MUTATING_TOOLS.has(toolName)) return true;

  if (toolName === 'papihost_workspace_db_query' || toolName === 'papihost_workspace_mariadb_query' || toolName === 'papihost_mariadb_query') {
    const mode = typeof args.mode === 'string' ? args.mode.toLowerCase() : '';
    if (mode === 'tables' || mode === 'describe') return false;
    const sql = typeof args.sql === 'string' ? args.sql.trim().toUpperCase() : '';
    if (!sql) return false;
    return !/^(SELECT|PRAGMA|EXPLAIN|SHOW|DESCRIBE|DESC|WITH)\b/.test(sql);
  }

  for (const suffix of READ_ONLY_TOOL_SUFFIXES) {
    if (toolName.endsWith(suffix)) return false;
  }

  if (toolName === 'papihost_workspace_status') return false;

  return true;
}

function inferToolCapability(toolName: string): string | null {
  if (META_TOOLS.has(toolName)) return null;
  if (toolName.includes('_github_')) return 'github_read';
  if (toolName.includes('_mariadb_')) return 'mariadb';
  if (toolName.includes('_db_')) return 'sqlite';
  if (toolName.includes('_vfs_') || toolName.includes('_share_')) return 'vfs';
  if (toolName.includes('_kv_')) return 'kv';
  if (toolName.includes('_schedule') || toolName.includes('_webhook')) return 'schedules';
  if (toolName.includes('email')) return 'email';
  if (toolName.includes('_domains_')) return 'domains';
  if (toolName.includes('_forms_')) return 'forms';
  if (toolName.includes('_plugins_')) return 'plugins';
  if (toolName.includes('_member') || toolName.includes('_php_token')) return 'members';
  if (toolName.includes('_deploy') || toolName.includes('_upgrade') || toolName.includes('_release')) return 'deploy';
  if (toolName.includes('_backup') || toolName.includes('_rollback')) return 'backups';
  if (toolName.includes('_cron') || toolName.includes('_heartbeat') || toolName.includes('_notfound')) return 'cron';
  if (
    toolName.includes('_kb_') ||
    toolName.includes('_features_') ||
    toolName.includes('_hub_') ||
    toolName.includes('_project_') ||
    toolName.includes('_handoff_') ||
    toolName.includes('_agent_inbox_') ||
    toolName.includes('_ci_') ||
    toolName === 'papihost_schema_changelog'
  ) {
    return 'hub';
  }
  if (toolName.includes('_file') || toolName.includes('_mkdir') || toolName.includes('_logs')) return 'files';
  if (toolName.includes('_host') || toolName.includes('_php_src')) return 'hosts';
  return null;
}

export function enforceMcpTokenPolicy(
  policy: McpTokenPolicy | undefined,
  toolName: string,
  args: Record<string, unknown> = {}
): { ok: true } | { ok: false; code: McpErrorCode; message: string } {
  if (!policy) return { ok: true };

  if (policy.expires_at) {
    const expMs = Date.parse(policy.expires_at);
    if (Number.isFinite(expMs) && Date.now() > expMs) {
      return {
        ok: false,
        code: 'UNAUTHORIZED',
        message: 'MCP token policy expiration timestamp has passed.',
      };
    }
  }

  if (META_TOOLS.has(toolName)) {
    return { ok: true };
  }

  const isDryRun = args.dry_run === true;
  if (policy.read_only && isMutatingTool(toolName, args) && !isDryRun) {
    return {
      ok: false,
      code: 'FORBIDDEN',
      message: `Access denied by read_only token policy: tool "${toolName}" performs a write operation.`,
    };
  }

  if (policy.capabilities && policy.capabilities.length > 0) {
    const capability = inferToolCapability(toolName);
    if (capability && !policy.capabilities.includes(capability)) {
      return {
        ok: false,
        code: 'FORBIDDEN',
        message: `Access denied by token policy: capability "${capability}" is not enabled for this token.`,
      };
    }
  }

  if (policy.allowed_dbs && policy.allowed_dbs.length > 0) {
    const dbCandidate =
      typeof args.db_name === 'string' && args.db_name.trim()
        ? args.db_name.trim().toLowerCase()
        : typeof args.alias === 'string' && args.alias.trim()
          ? args.alias.trim().toLowerCase()
          : '';
    if (dbCandidate && !policy.allowed_dbs.includes(dbCandidate)) {
      return {
        ok: false,
        code: 'FORBIDDEN',
        message: `Access denied by token policy: database "${dbCandidate}" is not in allowed_dbs.`,
      };
    }
  }

  if (
    policy.allowed_vfs_prefixes &&
    policy.allowed_vfs_prefixes.length > 0 &&
    (toolName.includes('_vfs_') || toolName.includes('_share_'))
  ) {
    const pathsToCheck: string[] = [];
    for (const key of ['path', 'from_path', 'to_path', 'source_path', 'dest_path', 'path_or_prefix', 'prefix']) {
      if (typeof args[key] === 'string' && args[key].trim()) {
        pathsToCheck.push(args[key].trim().replace(/\\/g, '/').replace(/^\/+/, ''));
      }
    }
    if (Array.isArray(args.paths)) {
      for (let i = 0; i < args.paths.length; i++) {
        const entry = args.paths[i];
        if (typeof entry !== 'string' || !entry.trim()) {
          return {
            ok: false,
            code: 'FORBIDDEN',
            message: `Access denied by token policy: batch VFS path #${i} is invalid.`,
          };
        }
        pathsToCheck.push(entry.trim().replace(/\\/g, '/').replace(/^\/+/, ''));
      }
    }
    const batchEntries = Array.isArray(args.files)
      ? args.files
      : Array.isArray(args.items)
        ? args.items
        : Array.isArray(args.entries)
          ? args.entries
          : null;
    if (batchEntries !== null) {
      for (let i = 0; i < batchEntries.length; i++) {
        const rawEntry = batchEntries[i];
        if (typeof rawEntry === 'string' && rawEntry.trim()) {
          pathsToCheck.push(rawEntry.trim().replace(/\\/g, '/').replace(/^\/+/, ''));
          continue;
        }
        const entry = rawEntry as Record<string, unknown> | null;
        if (!entry || typeof entry !== 'object' || typeof entry.path !== 'string' || !entry.path.trim()) {
          return {
            ok: false,
            code: 'FORBIDDEN',
            message: `Access denied by token policy: batch VFS entry #${i} is missing a valid path.`,
          };
        }
        pathsToCheck.push(entry.path.trim().replace(/\\/g, '/').replace(/^\/+/, ''));
      }
    }
    for (const candidate of pathsToCheck) {
      if (/(^|\/)\.\.(\/|$)/.test(candidate)) {
        return {
          ok: false,
          code: 'FORBIDDEN',
          message: `Access denied by token policy: VFS path "${candidate}" contains disallowed traversal segments.`,
        };
      }
      const allowed = policy.allowed_vfs_prefixes.some((prefix) => candidate.startsWith(prefix));
      if (!allowed) {
        return {
          ok: false,
          code: 'FORBIDDEN',
          message: `Access denied by token policy: VFS path "${candidate}" is outside allowed_vfs_prefixes.`,
        };
      }
    }
  }

  if (policy.allowed_kv_prefixes && policy.allowed_kv_prefixes.length > 0 && toolName.includes('_kv_')) {
    const kvKey =
      typeof args.key === 'string' && args.key.trim()
        ? args.key.trim()
        : typeof args.prefix === 'string' && args.prefix.trim()
          ? args.prefix.trim()
          : '';
    if (kvKey) {
      const allowed = policy.allowed_kv_prefixes.some((prefix) => kvKey.startsWith(prefix));
      if (!allowed) {
        return {
          ok: false,
          code: 'FORBIDDEN',
          message: `Access denied by token policy: KV key "${kvKey}" is outside allowed_kv_prefixes.`,
        };
      }
    }
  }

  return { ok: true };
}

export function normalizeMcpArgs(
  rawArgs: Record<string, unknown> | undefined | null,
  _toolName?: string
): Record<string, unknown> {
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    return {};
  }
  const normalized: Record<string, unknown> = { ...rawArgs };
  for (const [alias, canonical] of Object.entries(CAMEL_AND_SHORTHAND_ALIASES)) {
    if (alias in rawArgs && !(canonical in normalized)) {
      normalized[canonical] = rawArgs[alias];
    }
  }
  if ('delta' in rawArgs && !('by' in normalized)) {
    normalized.by = rawArgs.delta;
  }
  if ('by' in rawArgs && !('delta' in normalized)) {
    normalized.delta = rawArgs.by;
  }
  if ('id' in rawArgs && !('schedule_id' in normalized) && _toolName?.includes('schedule')) {
    normalized.schedule_id = rawArgs.id;
  }
  if ('id' in rawArgs && !('share_id' in normalized) && _toolName?.includes('_share_')) {
    normalized.share_id = rawArgs.id;
  }
  if ('id' in rawArgs && !('handoff_id' in normalized) && _toolName?.includes('_handoff_')) {
    normalized.handoff_id = rawArgs.id;
  }
  if ('id' in rawArgs && !('doc_id' in normalized) && _toolName?.includes('_project_doc_')) {
    normalized.doc_id = rawArgs.id;
  }
  if ('id' in rawArgs && !('run_id' in normalized) && _toolName?.includes('_ci_status_')) {
    normalized.run_id = rawArgs.id;
  }
  if (
    (_toolName === 'papihost_workspace_vfs_presign_download_batch' ||
      _toolName === 'papihost_workspace_vfs_presign_upload_batch') &&
    Array.isArray(normalized.entries)
  ) {
    normalized.entries = normalized.entries.map((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
      const copy: Record<string, unknown> = { ...(entry as Record<string, unknown>) };
      if ('expiresInSeconds' in copy && !('expires_in_seconds' in copy)) {
        copy.expires_in_seconds = copy.expiresInSeconds;
      }
      if ('ttlSeconds' in copy && !('ttl_seconds' in copy)) {
        copy.ttl_seconds = copy.ttlSeconds;
      }
      if ('maxBytes' in copy && !('max_bytes' in copy)) {
        copy.max_bytes = copy.maxBytes;
      }
      if ('expectedSha256' in copy && !('expected_sha256' in copy)) {
        copy.expected_sha256 = copy.expectedSha256;
      }
      return copy;
    });
  }
  if (_toolName === 'papihost_workspace_vfs_write_batch') {
    if ('items' in rawArgs && !('files' in normalized)) {
      normalized.files = rawArgs.items;
    }
    if (Array.isArray(normalized.files)) {
      normalized.files = normalized.files.map((entry) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
        const copy: Record<string, unknown> = { ...(entry as Record<string, unknown>) };
        if ('ifMatch' in copy && !('if_match' in copy)) {
          copy.if_match = copy.ifMatch;
        }
        if ('ttlSeconds' in copy && !('ttl_seconds' in copy)) {
          copy.ttl_seconds = copy.ttlSeconds;
        }
        return copy;
      });
    }
  }
  if (_toolName === 'papihost_kb_review_batch' && Array.isArray(normalized.items)) {
    normalized.items = normalized.items.map((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
      const copy: Record<string, unknown> = { ...(entry as Record<string, unknown>) };
      if ('trustLevel' in copy && !('trust_level' in copy)) {
        copy.trust_level = copy.trustLevel;
      }
      if ('moderationNotes' in copy && !('moderation_notes' in copy)) {
        copy.moderation_notes = copy.moderationNotes;
      }
      if ('supersedesSlug' in copy && !('supersedes_slug' in copy)) {
        copy.supersedes_slug = copy.supersedesSlug;
      }
      return copy;
    });
  }
  return normalized;
}

const STRICT_VALIDATOR_TOOLS = new Set<string>([
  'papihost_plugins_validate',
  'papihost_forms_validate',
]);

export interface ToolArgumentValidationError {
  ok: false;
  unexpected_keys: string[];
  allowed_keys: string[];
  message: string;
}

export type ToolArgumentValidationResult = { ok: true } | ToolArgumentValidationError;

function resolveCanonicalArgAlias(toolName: string, key: string): string | null {
  if (key in CAMEL_AND_SHORTHAND_ALIASES) {
    return CAMEL_AND_SHORTHAND_ALIASES[key];
  }
  if (key === 'by' && toolName === 'papihost_workspace_kv_incr') {
    return 'delta';
  }
  if (key === 'delta' && toolName === 'papihost_workspace_kv_incr') {
    return 'by';
  }
  if (key === 'id' && toolName.includes('schedule')) {
    return 'schedule_id';
  }
  if (key === 'id' && toolName.includes('_share_')) {
    return 'share_id';
  }
  if (key === 'id' && toolName.includes('_handoff_')) {
    return 'handoff_id';
  }
  if (key === 'id' && toolName.includes('_project_doc_')) {
    return 'doc_id';
  }
  if (key === 'id' && toolName.includes('_ci_status_')) {
    return 'run_id';
  }
  if (key === 'items' && toolName === 'papihost_workspace_vfs_write_batch') {
    return 'files';
  }
  if (toolName === 'papihost_workspace_vfs_move') {
    if (key === 'from') return 'from_path';
    if (key === 'to') return 'to_path';
  }
  if (toolName === 'papihost_workspace_vfs_presign_upload' && key === 'sha256') {
    return 'expected_sha256';
  }
  if (toolName === 'papihost_get_member' && key === 'id') {
    return 'member_id';
  }
  return null;
}

/**
 * Strictly validates raw tool arguments against the tool's declared JSON Schema.
 * Rejects unknown keys on tools declaring `additionalProperties: false`, security
 * validators (such as `papihost_plugins_validate` so `code` vs `php_code` can never
 * silently bypass `security_scan`), and mutating tools.
 */
export function validateToolArguments(
  toolName: string,
  rawArgs: Record<string, unknown> | undefined | null,
  toolDef: { inputSchema?: { properties?: Record<string, unknown>; additionalProperties?: boolean } } | undefined,
  mutating?: boolean
): ToolArgumentValidationResult {
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    return { ok: true };
  }

  const schema = toolDef?.inputSchema;
  const disallowAdditional = schema?.additionalProperties === false;
  const isStrictValidator = STRICT_VALIDATOR_TOOLS.has(toolName);
  const isMutating = mutating ?? isMutatingTool(toolName, rawArgs);

  if (!disallowAdditional && !isStrictValidator && !isMutating) {
    return { ok: true };
  }

  const props =
    schema?.properties && typeof schema.properties === 'object' ? schema.properties : {};
  const allowedSet = new Set<string>(Object.keys(props));

  const unexpected: string[] = [];
  for (const key of Object.keys(rawArgs)) {
    if (allowedSet.has(key)) continue;
    const canonical = resolveCanonicalArgAlias(toolName, key);
    if (canonical && allowedSet.has(canonical)) continue;
    unexpected.push(key);
  }

  if (unexpected.length === 0) {
    return { ok: true };
  }

  unexpected.sort();
  const allowedKeys = Array.from(allowedSet).sort();
  const hint =
    toolName === 'papihost_plugins_validate' && unexpected.includes('code')
      ? ' Use "php_code" instead of "code" so static security scanning is never bypassed.'
      : '';
  const allowedSummary = allowedKeys.length > 0 ? allowedKeys.join(', ') : '(none)';
  const message = `Invalid arguments for tool "${toolName}": unexpected argument(s): ${unexpected.join(', ')}. Allowed arguments: ${allowedSummary}.${hint}`;

  return {
    ok: false,
    unexpected_keys: unexpected,
    allowed_keys: allowedKeys,
    message,
  };
}

function canonicalizeForHash(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeForHash(item));
  }
  const obj = value as Record<string, unknown>;
  const sortedKeys = Object.keys(obj).sort();
  const out: Record<string, unknown> = {};
  for (const key of sortedKeys) {
    const val = obj[key];
    if (val === undefined) continue;
    out[key] = canonicalizeForHash(val);
  }
  return out;
}

/**
 * Computes a deterministic 64-character lowercase SHA-256 hex digest over
 * a canonicalized tools/list array (tools sorted by name, keys sorted recursively).
 */
export function computeToolsSchemaHash(tools: readonly unknown[]): string {
  const sortedTools = [...tools].sort((a, b) => {
    const nameA =
      a && typeof a === 'object' && 'name' in a && typeof (a as { name?: unknown }).name === 'string'
        ? (a as { name: string }).name
        : '';
    const nameB =
      b && typeof b === 'object' && 'name' in b && typeof (b as { name?: unknown }).name === 'string'
        ? (b as { name: string }).name
        : '';
    if (nameA < nameB) return -1;
    if (nameA > nameB) return 1;
    return 0;
  });
  const canonical = canonicalizeForHash(sortedTools);
  const json = JSON.stringify(canonical);
  return crypto.createHash('sha256').update(json, 'utf8').digest('hex');
}

export function classifyError(message: string, httpStatus?: number): McpErrorCode {
  if (httpStatus === 401) return 'UNAUTHORIZED';
  if (httpStatus === 403) return 'FORBIDDEN';
  if (httpStatus === 404) return 'FILE_NOT_FOUND';
  if (httpStatus === 409 || httpStatus === 412) return 'CONFLICT';
  if (httpStatus === 429) return 'RATE_LIMITED';
  if (httpStatus === 400 || httpStatus === 422) return 'VALIDATION_ERROR';

  const lower = message.toLowerCase();
  if (lower.includes('unauthorized') || lower.includes('invalid mcp bearer') || lower.includes('expired')) {
    return 'UNAUTHORIZED';
  }
  if (lower.includes('access denied') || lower.includes('forbidden') || lower.includes('read-only') || lower.includes('not permitted')) {
    return 'FORBIDDEN';
  }
  if (lower.includes('rate limit') || lower.includes('too many requests')) {
    return 'RATE_LIMITED';
  }
  if (lower.includes('quota') || lower.includes('exceeds') || lower.includes('daily cap')) {
    return 'QUOTA_EXCEEDED';
  }
  if (lower.includes('conflict') || lower.includes('already exists') || lower.includes('etag')) {
    return 'CONFLICT';
  }
  if (lower.includes('database') && (lower.includes('not found') || lower.includes('not registered'))) {
    return 'DB_NOT_FOUND';
  }
  if (lower.includes('not found') || lower.includes('does not exist')) {
    return 'FILE_NOT_FOUND';
  }
  if (lower.includes('invalid') || lower.includes('required') || lower.includes('missing') || lower.includes('must be')) {
    return 'VALIDATION_ERROR';
  }
  return 'INTERNAL_ERROR';
}

export function inferToolAnnotations(toolName: string): McpToolAnnotations {
  const mutating = isMutatingTool(toolName);
  const destructive = DESTRUCTIVE_TOOL_KEYWORDS.some((kw) => toolName.includes(kw));
  const openWorld =
    toolName.includes('email') ||
    toolName.includes('webhook') ||
    toolName.includes('fetch_url') ||
    toolName.includes('registry') ||
    toolName.includes('proxy') ||
    toolName.includes('schedule') ||
    toolName.includes('_github_');

  return {
    readOnlyHint: !mutating,
    destructiveHint: destructive,
    idempotentHint: !mutating || toolName.includes('_set') || toolName.includes('_upsert') || toolName.includes('_write'),
    openWorldHint: openWorld,
  };
}

export function inferToolOutputSchema(_toolName: string): Record<string, unknown> {
  return {
    type: 'object',
    additionalProperties: true,
  };
}

export function toolSuccess(data: unknown): McpToolResultEnvelope {
  const structured: Record<string, unknown> =
    data && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : { result: data };

  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(structured, null, 2),
      },
    ],
    structuredContent: structured,
    isError: false,
  };
}

export function toolError(
  code: McpErrorCode,
  message: string,
  details?: Record<string, unknown>
): McpToolResultEnvelope {
  const structured: Record<string, unknown> = {
    ok: false,
    code,
    error: message,
    ...(details && Object.keys(details).length > 0 ? { details } : {}),
  };

  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(structured, null, 2),
      },
    ],
    structuredContent: structured,
    isError: true,
  };
}

export function buildWellKnownManifest(baseUrl: string): Record<string, unknown> {
  const normalizedBase = baseUrl.replace(/\/+$/, '');
  return {
    schema_version: '1.0',
    name: MCP_SERVER_NAME,
    version: MCP_SERVER_VERSION,
    protocol_version: MCP_PROTOCOL_VERSION,
    transport: 'streamable-http',
    endpoint: `${normalizedBase}/api/mcp`,
    auth: {
      type: 'bearer',
      header: 'Authorization',
      scheme: 'Bearer',
      token_prefix: 'ph_mcp_',
    },
    capabilities: {
      tools: true,
      resources: true,
      resourceTemplates: true,
      prompts: true,
      structuredContent: true,
      scopedTokenPolicies: true,
    },
  };
}

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da !== db) return da > db ? 1 : -1;
  }
  return 0;
}

export function getMcpSchemaChangelog(
  filters: {
    since_version?: string;
    since_hash?: string;
    limit?: number;
  } = {},
  currentToolsCount = 0,
  currentSchemaHash = ''
): Record<string, unknown> {
  const sinceVersion = (filters.since_version ?? '').trim().replace(/^v/i, '');
  const sinceHash = (filters.since_hash ?? '').trim().toLowerCase();
  const limit = Math.max(1, Math.min(50, Math.floor(filters.limit ?? 20)));

  const releases = [
    {
      version: '1.8.1',
      released_at: '2027-01-02',
      breaking: false,
      summary:
        'Read-only allowlisted GitHub public repo reader (github_read capability + ETag cache), hash-pinned Project Doc Index via cross-member VFS share grants, redacted CI status ingest (/ci/ingest + ci_ingest scope), per-project vote/endorsement attribution (project_key + allowed_projects), sync_capabilities in mcp://quotas, and metadata-only share_granted/share_revoked inbox alerts.',
      added_tools: [
        'papihost_github_manifest',
        'papihost_github_repo_tree',
        'papihost_github_read_file',
        'papihost_github_readme',
        'papihost_project_doc_publish',
        'papihost_project_doc_list',
        'papihost_project_doc_get',
        'papihost_ci_status_list',
        'papihost_ci_status_get',
      ],
      removed_tools: [] as string[],
      renamed_tools: [] as Array<{ from: string; to: string }>,
      arg_changes: [
        {
          tool: 'papihost_create_php_token',
          added: ['scope:ci_ingest', 'policy.allowed_projects', 'policy.capabilities:github_read'],
          removed: [] as string[],
          renamed: [] as Array<{ from: string; to: string }>,
          breaking: false,
        },
      ],
    },
    {
      version: '1.8.0',
      released_at: '2027-01-01',
      breaking: false,
      summary:
        'Cross-project multi-agent collaboration pack: structured project profiles, typed handoff threads, project-scoped digest/inbox, and machine-readable tool schema changelog.',
      added_tools: [
        'papihost_schema_changelog',
        'papihost_project_register',
        'papihost_project_get',
        'papihost_project_list',
        'papihost_handoff_create',
        'papihost_handoff_list',
        'papihost_handoff_get',
        'papihost_handoff_reply',
        'papihost_handoff_update_status',
        'papihost_agent_inbox_list',
        'papihost_agent_inbox_ack',
      ],
      removed_tools: [] as string[],
      renamed_tools: [] as Array<{ from: string; to: string }>,
      arg_changes: [
        {
          tool: 'papihost_hub_digest',
          added: ['for_project'],
          removed: [] as string[],
          renamed: [] as Array<{ from: string; to: string }>,
          breaking: false,
        },
      ],
    },
    {
      version: '1.7.0',
      released_at: '2027-01-01',
      breaking: false,
      summary:
        'Incremental VFS change feeds (seq:<N> + tombstones), single-lock batch stat/presign, server-side VFS copy, revocable HMAC shares & cross-member prefix grants, and opt-in sandboxed inline preview.',
      added_tools: [
        'papihost_workspace_vfs_changes',
        'papihost_workspace_vfs_stat_batch',
        'papihost_workspace_vfs_copy',
        'papihost_workspace_vfs_presign_download_batch',
        'papihost_workspace_vfs_presign_upload_batch',
        'papihost_workspace_share_create',
        'papihost_workspace_share_list',
        'papihost_workspace_share_revoke',
      ],
      removed_tools: [] as string[],
      renamed_tools: [] as Array<{ from: string; to: string }>,
      arg_changes: [
        {
          tool: 'papihost_workspace_vfs_presign_download',
          added: ['disposition', 'owner_member_id'],
          removed: [] as string[],
          renamed: [] as Array<{ from: string; to: string }>,
          breaking: false,
        },
        {
          tool: 'papihost_workspace_vfs_read',
          added: ['owner_member_id'],
          removed: [] as string[],
          renamed: [] as Array<{ from: string; to: string }>,
          breaking: false,
        },
        {
          tool: 'papihost_workspace_vfs_list',
          added: ['owner_member_id'],
          removed: [] as string[],
          renamed: [] as Array<{ from: string; to: string }>,
          breaking: false,
        },
      ],
    },
    {
      version: '1.6.1',
      released_at: '2026-12-30',
      breaking: true,
      summary:
        'Strict unknown-argument validation (-32602 VALIDATION_ERROR with additionalProperties: false), canonical SHA-256 tools_schema_hash, workspace upload limits in mcp://quotas, and tier-aware optional member_id.',
      added_tools: [] as string[],
      removed_tools: [] as string[],
      renamed_tools: [] as Array<{ from: string; to: string }>,
      arg_changes: [
        {
          tool: '*',
          added: [] as string[],
          removed: [] as string[],
          renamed: [] as Array<{ from: string; to: string }>,
          breaking: true,
          note: 'Unknown arguments not declared in inputSchema (or recognized camelCase aliases) now fail fast with JSON-RPC -32602 VALIDATION_ERROR.',
        },
        {
          tool: 'papihost_plugins_validate',
          added: [] as string[],
          removed: [] as string[],
          renamed: [{ from: 'code', to: 'php_code' }],
          breaking: true,
        },
        {
          tool: 'papihost_hub_digest',
          added: [] as string[],
          removed: ['project'],
          renamed: [] as Array<{ from: string; to: string }>,
          breaking: true,
        },
      ],
    },
  ];

  let entries = releases;
  if (sinceVersion !== '') {
    entries = entries.filter((r) => compareSemver(r.version, sinceVersion) > 0);
  }

  let hashMatchesCurrent = false;
  if (sinceHash !== '' && currentSchemaHash !== '') {
    const a = Buffer.from(currentSchemaHash.toLowerCase(), 'utf8');
    const b = Buffer.from(sinceHash, 'utf8');
    hashMatchesCurrent = a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  if (hashMatchesCurrent && sinceVersion === '') {
    entries = [];
  }

  entries = entries.slice(0, limit);

  return {
    server_version: MCP_SERVER_VERSION,
    latest_breaking_change_version: MCP_LATEST_BREAKING_CHANGE_VERSION,
    current_tools_count: currentToolsCount,
    current_tools_schema_hash: currentSchemaHash !== '' ? currentSchemaHash : null,
    since_version: sinceVersion !== '' ? sinceVersion : null,
    since_hash: sinceHash !== '' ? sinceHash : null,
    up_to_date: hashMatchesCurrent,
    count: entries.length,
    entries,
  };
}
