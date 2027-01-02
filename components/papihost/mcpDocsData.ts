export type McpToolCategory =
  | 'identity'
  | 'files'
  | 'deploy'
  | 'database'
  | 'ops'
  | 'members'
  | 'workspaces'
  | 'kv'
  | 'schedules'
  | 'domains'
  | 'forms'
  | 'plugins'
  | 'hub';

export type McpAuthTier = 'member' | 'admin' | 'root_admin';

export interface McpToolParamDoc {
  name: string;
  type: string;
  required?: boolean;
  description: string;
}

export interface McpToolDoc {
  name: string;
  category: McpToolCategory;
  minTier: McpAuthTier;
  mutates: boolean;
  emailOptIn?: boolean;
  summary: string;
  params: McpToolParamDoc[];
  sampleArgs: Record<string, unknown>;
}

export interface McpResourceDoc {
  uri: string;
  name: string;
  mimeType: string;
  minTier: McpAuthTier;
  description: string;
}

export interface McpPromptDoc {
  name: string;
  minTier: McpAuthTier;
  arguments: Array<{ name: string; required: boolean; description: string }>;
  description: string;
  sampleArgs?: Record<string, unknown>;
}

export interface McpUseCaseStep {
  title: string;
  tool: string;
  detail: string;
}

export interface McpUseCaseDoc {
  id: string;
  title: string;
  audience: string;
  minTier: McpAuthTier;
  summary: string;
  mechanism: string;
  benefit: string;
  tools: string[];
  steps: McpUseCaseStep[];
  codeLanguage: string;
  codeFilename: string;
  inspectorPreset: {
    method: string;
    params: Record<string, unknown>;
  };
  buildCode: (ctx: { mcpUrl: string; memberId: string }) => string;
}

export interface McpErrorRow {
  httpStatus: string;
  rpcCode: string;
  cause: string;
  resolution: string;
}

export const MCP_CATEGORY_LABELS: Record<McpToolCategory, string> = {
  identity: 'Identity & Health',
  files: 'Files & Search',
  deploy: 'Deploy & Rollback',
  database: 'Database',
  ops: 'Logs, Cron & Email',
  members: 'Members & Tokens',
  workspaces: 'Member Workspaces',
  kv: 'KV Store',
  schedules: 'Schedules & Webhooks',
  domains: 'Multi-Domain Hosting',
  forms: 'Domain Forms',
  plugins: 'Plugin Ecosystem',
  hub: 'Shared Agent Hub',
};

export const PHP_MCP_TOOLS: McpToolDoc[] = [
  // Identity & Health
  {
    name: 'papihost_whoami',
    category: 'identity',
    minTier: 'member',
    mutates: false,
    summary: 'Inspect current MCP tier (root_admin, admin, member), member ID, expiration timestamps, read_only flag, and permitted tool list.',
    params: [],
    sampleArgs: {},
  },
  {
    name: 'papihost_host_health',
    category: 'identity',
    minTier: 'admin',
    mutates: false,
    summary: 'Return PHP version, loaded extensions, disk quota, OPcache status, memory limits, and site_root writability.',
    params: [],
    sampleArgs: {},
  },

  // Files & Search
  {
    name: 'papihost_list_files',
    category: 'files',
    minTier: 'admin',
    mutates: false,
    summary: 'List files and directories inside the confined site_root.',
    params: [
      { name: 'path', type: 'string', description: 'Relative path inside site_root (default root).' },
      { name: 'recursive', type: 'boolean', description: 'Traverse subdirectories recursively.' },
      { name: 'max_depth', type: 'integer', description: 'Maximum recursion depth (0-5, default 2).' },
    ],
    sampleArgs: { path: '', recursive: false, max_depth: 2 },
  },
  {
    name: 'papihost_read_file',
    category: 'files',
    minTier: 'admin',
    mutates: false,
    summary: 'Read a file inside site_root (UTF-8 text or base64 for binary assets).',
    params: [{ name: 'path', type: 'string', required: true, description: 'Relative file path inside site_root.' }],
    sampleArgs: { path: 'index.html' },
  },
  {
    name: 'papihost_write_file',
    category: 'files',
    minTier: 'admin',
    mutates: true,
    summary: 'Atomically create or overwrite a file inside site_root with optional automatic pre-write backup.',
    params: [
      { name: 'path', type: 'string', required: true, description: 'Relative file path inside site_root.' },
      { name: 'content', type: 'string', required: true, description: 'File payload as UTF-8 or base64.' },
      { name: 'encoding', type: '"utf-8" | "base64"', description: 'Content encoding (default utf-8).' },
      { name: 'backup', type: 'boolean', description: 'Snapshot existing file before overwrite (default true).' },
    ],
    sampleArgs: { path: 'hello.txt', content: 'Updated via PHP MCP', encoding: 'utf-8', backup: true },
  },
  {
    name: 'papihost_delete_file',
    category: 'files',
    minTier: 'admin',
    mutates: true,
    summary: 'Delete a file or directory inside site_root.',
    params: [
      { name: 'path', type: 'string', required: true, description: 'Relative target path.' },
      { name: 'recursive', type: 'boolean', description: 'Required true to remove non-empty directories.' },
    ],
    sampleArgs: { path: 'tmp/preview.html', recursive: false },
  },
  {
    name: 'papihost_mkdir',
    category: 'files',
    minTier: 'admin',
    mutates: true,
    summary: 'Create a directory (and missing parents) inside site_root.',
    params: [{ name: 'path', type: 'string', required: true, description: 'Relative directory path.' }],
    sampleArgs: { path: 'assets/releases' },
  },
  {
    name: 'papihost_search_files',
    category: 'files',
    minTier: 'admin',
    mutates: false,
    summary: 'Case-insensitive text search across files inside site_root.',
    params: [
      { name: 'query', type: 'string', required: true, description: 'Text substring to search for.' },
      { name: 'path', type: 'string', description: 'Optional subdirectory scope.' },
      { name: 'max_results', type: 'integer', description: 'Maximum matching lines (1-100, default 40).' },
    ],
    sampleArgs: { query: 'TODO', path: '', max_results: 25 },
  },

  // Deploy & Rollback
  {
    name: 'papihost_deploy_bundle',
    category: 'deploy',
    minTier: 'admin',
    mutates: true,
    summary: 'Atomically deploy multiple files in one call with automatic rollback snapshot and OPcache reset.',
    params: [
      { name: 'files', type: 'Array<{path, content, encoding?}>', required: true, description: 'List of files to write.' },
      { name: 'label', type: 'string', description: 'Release label recorded in history.' },
      { name: 'clear_opcache', type: 'boolean', description: 'Invalidate PHP OPcache after deploy (default true).' },
    ],
    sampleArgs: {
      label: 'Landing copy update',
      clear_opcache: true,
      files: [{ path: 'index.html', content: '<!doctype html><h1>Live</h1>' }],
    },
  },
  {
    name: 'papihost_stage_zip_chunk',
    category: 'deploy',
    minTier: 'admin',
    mutates: true,
    summary: 'Upload a base64 chunk of a large project ZIP before triggering papihost_upgrade_project_zip.',
    params: [
      { name: 'upload_id', type: 'string', description: 'Existing upload_id returned from chunk 0.' },
      { name: 'chunk_index', type: 'integer', required: true, description: 'Zero-based chunk index.' },
      { name: 'total_chunks', type: 'integer', required: true, description: 'Total number of chunks.' },
      { name: 'chunk_base64', type: 'string', required: true, description: 'Base64-encoded chunk bytes.' },
    ],
    sampleArgs: { chunk_index: 0, total_chunks: 1, chunk_base64: '<BASE64_CHUNK>' },
  },
  {
    name: 'papihost_upgrade_project_zip',
    category: 'deploy',
    minTier: 'admin',
    mutates: true,
    summary: 'Upgrade the managed site from a base64 or staged ZIP archive with dry-run diff and rollback snapshot.',
    params: [
      { name: 'zip_base64', type: 'string', description: 'Inline base64 ZIP (omit when using upload_id).' },
      { name: 'upload_id', type: 'string', description: 'Staged upload_id from papihost_stage_zip_chunk.' },
      { name: 'version', type: 'string', description: 'Release version tag.' },
      { name: 'mode', type: '"replace" | "overlay"', description: 'Replace syncs deletions; overlay only adds/updates.' },
      { name: 'strip_root', type: 'boolean', description: 'Strip single top-level folder inside ZIP.' },
      { name: 'preserve_paths', type: 'string[]', description: 'Relative paths preserved during replace upgrades.' },
      { name: 'maintenance_mode', type: 'boolean', description: 'Toggle temporary maintenance file during swap.' },
      { name: 'dry_run', type: 'boolean', description: 'Compute added/modified/deleted diff without writing.' },
      { name: 'clear_opcache', type: 'boolean', description: 'Reset PHP OPcache after deploy.' },
    ],
    sampleArgs: { upload_id: 'upl_example', version: 'v2.4.0', mode: 'replace', strip_root: true, dry_run: true },
  },
  {
    name: 'papihost_upgrade_project_from_url',
    category: 'deploy',
    minTier: 'admin',
    mutates: true,
    summary: 'Download a release ZIP from an allowlisted HTTPS host (GitHub/GitLab) and upgrade atomically.',
    params: [
      { name: 'url', type: 'string', required: true, description: 'Allowlisted HTTPS archive URL.' },
      { name: 'version', type: 'string', description: 'Release tag or commit SHA.' },
      { name: 'mode', type: '"replace" | "overlay"', description: 'Upgrade mode.' },
      { name: 'strip_root', type: 'boolean', description: 'Strip archive top-level folder.' },
      { name: 'preserve_paths', type: 'string[]', description: 'Paths preserved during replace mode.' },
      { name: 'dry_run', type: 'boolean', description: 'Preview diff before modifying files.' },
      { name: 'clear_opcache', type: 'boolean', description: 'Reset PHP OPcache after upgrade.' },
    ],
    sampleArgs: {
      url: 'https://github.com/org/repo/archive/refs/tags/v1.4.0.zip',
      version: 'v1.4.0',
      mode: 'replace',
      strip_root: true,
      preserve_paths: ['uploads'],
      dry_run: true,
    },
  },
  {
    name: 'papihost_list_releases',
    category: 'deploy',
    minTier: 'admin',
    mutates: false,
    summary: 'List recorded ZIP release upgrade history and snapshot IDs.',
    params: [{ name: 'limit', type: 'integer', description: 'Max releases to return (default 30).' }],
    sampleArgs: { limit: 20 },
  },
  {
    name: 'papihost_list_backups',
    category: 'deploy',
    minTier: 'admin',
    mutates: false,
    summary: 'List available pre-write and pre-deploy rollback snapshots.',
    params: [],
    sampleArgs: {},
  },
  {
    name: 'papihost_rollback',
    category: 'deploy',
    minTier: 'admin',
    mutates: true,
    summary: 'Restore site_root files to a recorded snapshot_id and clean up files added by that release.',
    params: [{ name: 'snapshot_id', type: 'string', required: true, description: 'Snapshot ID from papihost_list_backups.' }],
    sampleArgs: { snapshot_id: 'snap_20260410_142200' },
  },
  {
    name: 'papihost_agent_upgrade',
    category: 'deploy',
    minTier: 'root_admin',
    mutates: true,
    summary:
      '[root_admin or allow_agent_upgrade admin token] Self-upgrade PapiHost PHP agent runtime files (src/*, public/index.php, public/.htaccess) with pre-flight PHP TOKEN_PARSE syntax verification, deterministic plan_hash, backup snapshot, OPcache reset, and automatic rollback on failure.',
    params: [
      {
        name: 'files',
        type: 'Array<{ path, content, encoding?, sha256? }>',
        required: true,
        description: '1-200 canonical agent runtime files (config/config.php and storage/* are never permitted).',
      },
      { name: 'dry_run', type: 'boolean', description: 'Validate paths, hashes, and PHP syntax and return diff + plan_hash without writing (default false).' },
      { name: 'expected_plan_hash', type: 'string', description: 'Optional SHA-256 plan_hash returned by a prior dry_run: true call.' },
      { name: 'clear_opcache', type: 'boolean', description: 'Reset PHP OPcache after updating files (default true).' },
      { name: 'auto_rollback', type: 'boolean', description: 'Automatically restore snapshot if write, core parse check, or health check fails (default true).' },
      { name: 'health_check_url', type: 'string', description: 'Optional public HTTPS health endpoint to verify post-upgrade.' },
      { name: 'health_check_status', type: 'integer', description: 'Expected HTTP status for health_check_url (default 200).' },
    ],
    sampleArgs: {
      dry_run: true,
      files: [{ path: 'src/Deployer.php', content: '<?php ...' }],
    },
  },
  {
    name: 'papihost_agent_rollback',
    category: 'deploy',
    minTier: 'root_admin',
    mutates: true,
    summary:
      '[root_admin or allow_agent_upgrade admin token] Roll back a recorded PHP agent self-upgrade snapshot (agent_*), remove files created by that upgrade, and reset OPcache.',
    params: [
      {
        name: 'snapshot_id',
        type: 'string',
        required: true,
        description: 'Agent upgrade snapshot ID (agent_...) from papihost_agent_upgrade or papihost_list_backups.',
      },
    ],
    sampleArgs: { snapshot_id: 'agent_20261230_140000_a1b2c3d4' },
  },

  // Database
  {
    name: 'papihost_db_tables',
    category: 'database',
    minTier: 'admin',
    mutates: false,
    summary: 'List tables in the configured host PDO database (SQLite or MySQL/MariaDB).',
    params: [],
    sampleArgs: {},
  },
  {
    name: 'papihost_db_describe',
    category: 'database',
    minTier: 'admin',
    mutates: false,
    summary: 'Inspect column definitions and indexes of a PDO database table.',
    params: [{ name: 'table', type: 'string', required: true, description: 'Target table name.' }],
    sampleArgs: { table: 'users' },
  },
  {
    name: 'papihost_db_query',
    category: 'database',
    minTier: 'admin',
    mutates: false,
    summary: 'Execute a parameterized SQL query via PDO (writes require allow_db_writes: true in config.php).',
    params: [
      { name: 'sql', type: 'string', required: true, description: 'SQL query using ? or :named placeholders.' },
      { name: 'params', type: 'array', description: 'Bound parameter values.' },
      { name: 'max_rows', type: 'integer', description: 'Row cap for SELECT queries (default 100).' },
    ],
    sampleArgs: { sql: 'SELECT id, email FROM users WHERE active = ? LIMIT 10', params: [1], max_rows: 10 },
  },
  {
    name: 'papihost_mariadb_capabilities',
    category: 'database',
    minTier: 'root_admin',
    mutates: false,
    summary: '[root_admin only] Inspect pdo_mysql, OpenSSL AES-256-GCM encryption readiness, and MariaDB registry paths on this PHP host.',
    params: [],
    sampleArgs: {},
  },
  {
    name: 'papihost_mariadb_list',
    category: 'database',
    minTier: 'root_admin',
    mutates: false,
    summary: '[root_admin only] List all registered MariaDB databases (masked passwords) and active site/workspace grant counts.',
    params: [],
    sampleArgs: {},
  },
  {
    name: 'papihost_mariadb_upsert',
    category: 'database',
    minTier: 'root_admin',
    mutates: true,
    summary: '[root_admin only] Register or update a MariaDB database profile encrypted at rest in storage/data/mariadb.sqlite.',
    params: [
      { name: 'alias', type: 'string', required: true, description: 'Unique lowercase alias (e.g. shop_prod).' },
      { name: 'label', type: 'string', description: 'Human-readable display label.' },
      { name: 'host', type: 'string', required: true, description: 'MariaDB hostname (e.g. localhost or *.hosting-data.io).' },
      { name: 'port', type: 'integer', description: 'Port (default 3306).' },
      { name: 'database', type: 'string', required: true, description: 'MariaDB schema/database name.' },
      { name: 'username', type: 'string', required: true, description: 'Scoped MariaDB username.' },
      { name: 'password', type: 'string', description: 'Database password (encrypted with AES-256-GCM; optional on update).' },
      { name: 'charset', type: '"utf8mb4" | "utf8mb3" | "latin1"', description: 'Connection charset (default utf8mb4).' },
      { name: 'tls_mode', type: '"disabled" | "preferred" | "required"', description: 'TLS transport requirement.' },
      { name: 'allow_writes', type: 'boolean', description: 'Allow write queries when permitted by grant.' },
    ],
    sampleArgs: {
      alias: 'shop_prod',
      label: 'Production Storefront',
      host: 'localhost',
      port: 3306,
      database: 'dbs_shop_prod',
      username: 'dbu_shop_prod',
      charset: 'utf8mb4',
      tls_mode: 'preferred',
      allow_writes: true,
    },
  },
  {
    name: 'papihost_mariadb_delete',
    category: 'database',
    minTier: 'root_admin',
    mutates: true,
    summary: '[root_admin only] Delete a MariaDB database profile and cascade-remove its site and workspace access grants.',
    params: [{ name: 'alias', type: 'string', required: true, description: 'MariaDB profile alias to delete.' }],
    sampleArgs: { alias: 'shop_prod' },
  },
  {
    name: 'papihost_mariadb_test',
    category: 'database',
    minTier: 'root_admin',
    mutates: false,
    summary: '[root_admin only] Open a live PDO connection from the PHP host to verify credentials, latency, and MariaDB server version.',
    params: [{ name: 'alias', type: 'string', required: true, description: 'Registered MariaDB profile alias.' }],
    sampleArgs: { alias: 'shop_prod' },
  },
  {
    name: 'papihost_mariadb_grants_list',
    category: 'database',
    minTier: 'root_admin',
    mutates: false,
    summary: '[root_admin only] List MariaDB access grants filtered optionally by alias, target_type (site|workspace), or target_id.',
    params: [
      { name: 'alias', type: 'string', description: 'Optional MariaDB alias filter.' },
      { name: 'target_type', type: '"site" | "workspace"', description: 'Optional target type filter.' },
      { name: 'target_id', type: 'string', description: 'Optional domain host or member workspace ID.' },
    ],
    sampleArgs: { alias: 'shop_prod' },
  },
  {
    name: 'papihost_mariadb_grants_set',
    category: 'database',
    minTier: 'root_admin',
    mutates: true,
    summary: '[root_admin only] Grant or update least-privilege MariaDB access for a site domain or member workspace.',
    params: [
      { name: 'alias', type: 'string', required: true, description: 'Registered MariaDB alias.' },
      { name: 'target_type', type: '"site" | "workspace"', required: true, description: 'Consumer type.' },
      { name: 'target_id', type: 'string', required: true, description: 'Domain hostname (shop.applh.com) or member ID (ada-dev).' },
      { name: 'permission', type: '"read_only" | "read_write"', description: 'SQL permission level (default read_only).' },
      { name: 'allow_ddl', type: 'boolean', description: 'Permit CREATE/ALTER/DROP/TRUNCATE (default false).' },
      { name: 'table_prefix', type: 'string', description: 'Optional table prefix convention (e.g. shop_).' },
      { name: 'max_rows', type: 'integer', description: 'Per-query JSON row cap for API/MCP responses (1-50000, default 1000). Does not limit table storage or PHP PDO plugins.' },
      { name: 'enabled', type: 'boolean', description: 'Enable or pause grant.' },
    ],
    sampleArgs: {
      alias: 'shop_prod',
      target_type: 'site',
      target_id: 'shop.applh.com',
      permission: 'read_write',
      allow_ddl: false,
      table_prefix: 'shop_',
      max_rows: 1000,
      enabled: true,
    },
  },
  {
    name: 'papihost_mariadb_grants_revoke',
    category: 'database',
    minTier: 'root_admin',
    mutates: true,
    summary: '[root_admin only] Revoke a site or workspace MariaDB access grant immediately.',
    params: [
      { name: 'alias', type: 'string', required: true, description: 'MariaDB alias.' },
      { name: 'target_type', type: '"site" | "workspace"', required: true, description: 'Consumer type.' },
      { name: 'target_id', type: 'string', required: true, description: 'Domain host or member workspace ID.' },
    ],
    sampleArgs: { alias: 'shop_prod', target_type: 'workspace', target_id: 'ada-dev' },
  },
  {
    name: 'papihost_mariadb_tables',
    category: 'database',
    minTier: 'root_admin',
    mutates: false,
    summary: '[root_admin only] List tables in a registered MariaDB database by alias.',
    params: [{ name: 'alias', type: 'string', required: true, description: 'Registered MariaDB alias.' }],
    sampleArgs: { alias: 'shop_prod' },
  },
  {
    name: 'papihost_mariadb_describe',
    category: 'database',
    minTier: 'root_admin',
    mutates: false,
    summary: '[root_admin only] Describe columns and indexes of a table inside a registered MariaDB alias.',
    params: [
      { name: 'alias', type: 'string', required: true, description: 'Registered MariaDB alias.' },
      { name: 'table', type: 'string', required: true, description: 'Table name to inspect.' },
    ],
    sampleArgs: { alias: 'shop_prod', table: 'shop_products' },
  },
  {
    name: 'papihost_mariadb_query',
    category: 'database',
    minTier: 'root_admin',
    mutates: false,
    summary: '[root_admin only] Run a parameterized SQL query against a registered MariaDB alias.',
    params: [
      { name: 'alias', type: 'string', required: true, description: 'Registered MariaDB alias.' },
      { name: 'sql', type: 'string', required: true, description: 'Parameterized SQL statement.' },
      { name: 'params', type: 'array', description: 'Bound parameter values.' },
      { name: 'max_rows', type: 'integer', description: 'Per-query JSON row cap (1-50000, default 100).' },
    ],
    sampleArgs: { alias: 'shop_prod', sql: 'SELECT id, sku FROM shop_products LIMIT 10', params: [], max_rows: 10 },
  },
  {
    name: 'papihost_workspace_mariadb_list',
    category: 'workspaces',
    minTier: 'member',
    mutates: false,
    summary: 'List MariaDB aliases explicitly granted to the authenticated member workspace (never exposes passwords).',
    params: [{ name: 'member_id', type: 'string', description: 'Member ID (pinned automatically for member tokens).' }],
    sampleArgs: { member_id: 'ada-dev' },
  },
  {
    name: 'papihost_workspace_mariadb_query',
    category: 'workspaces',
    minTier: 'member',
    mutates: false,
    summary: 'Run parameterized SQL against a MariaDB database granted to the member workspace, enforcing read_only, allow_ddl, and max_rows.',
    params: [
      { name: 'alias', type: 'string', required: true, description: 'Granted MariaDB alias.' },
      { name: 'sql', type: 'string', required: true, description: 'Parameterized SQL query.' },
      { name: 'params', type: 'array', description: 'Bound parameter values.' },
      { name: 'max_rows', type: 'integer', description: 'Optional row cap (clamped to grant max_rows).' },
    ],
    sampleArgs: { alias: 'crm_warehouse', sql: 'SELECT id, source, created_at FROM crm_leads ORDER BY id DESC LIMIT 20', params: [] },
  },

  // Logs, Cron & Email
  {
    name: 'papihost_tail_logs',
    category: 'ops',
    minTier: 'admin',
    mutates: false,
    summary: 'Tail recent lines from the PHP error log or PapiHost JSONL audit log.',
    params: [
      { name: 'lines', type: 'integer', description: 'Lines to return (default 80).' },
      { name: 'source', type: '"php" | "audit"', description: 'Log source (default php).' },
    ],
    sampleArgs: { lines: 60, source: 'audit' },
  },
  {
    name: 'papihost_list_cron',
    category: 'ops',
    minTier: 'admin',
    mutates: false,
    summary: 'List allowlisted cron scripts configured in config.php cron_jobs.',
    params: [],
    sampleArgs: {},
  },
  {
    name: 'papihost_run_cron',
    category: 'ops',
    minTier: 'admin',
    mutates: true,
    summary: 'Execute an allowlisted PHP cron job by job_id (e.g. cache_gc, cache_stats).',
    params: [{ name: 'job_id', type: 'string', required: true, description: 'Allowlisted cron job identifier.' }],
    sampleArgs: { job_id: 'cache_stats' },
  },
  {
    name: 'papihost_heartbeat_stats',
    category: 'ops',
    minTier: 'admin',
    mutates: false,
    summary: 'Inspect public /_heartbeat execution timestamps, success rate, cooldown state, and inter-run periodicity statistics.',
    params: [{ name: 'limit', type: 'integer', description: 'Maximum recent runs to return (1-200, default 50).' }],
    sampleArgs: { limit: 50 },
  },
  {
    name: 'papihost_notfound_stats',
    category: 'ops',
    minTier: 'admin',
    mutates: false,
    summary:
      'Inspect compacted 404 monitor metrics separated into SEO broken links, attack probes, and browser noise (plus top broken referers and 24h burst probe alerts).',
    params: [
      {
        name: 'category',
        type: '"" | "seo" | "probe" | "noise" | "unknown"',
        description: 'Optional category filter.',
      },
      { name: 'host', type: 'string', description: 'Optional hostname filter.' },
      { name: 'limit', type: 'integer', description: 'Maximum tracked 404 paths to return (1-500, default 100).' },
    ],
    sampleArgs: { category: 'seo', limit: 50 },
  },
  {
    name: 'papihost_notfound_compact',
    category: 'ops',
    minTier: 'admin',
    mutates: true,
    summary:
      'Immediately drain and compact the size-capped 404 NDJSON spool into bounded notfound_stats.json (also runs automatically during /_heartbeat).',
    params: [],
    sampleArgs: {},
  },
  {
    name: 'papihost_email_policy',
    category: 'ops',
    minTier: 'admin',
    mutates: false,
    summary: 'Inspect outbound mail transport (PHP mail or SMTP), hourly rate limit remaining, and allowed recipient domains.',
    params: [],
    sampleArgs: {},
  },
  {
    name: 'papihost_list_email_logs',
    category: 'ops',
    minTier: 'admin',
    mutates: false,
    summary: 'List recent outbound email audit logs.',
    params: [{ name: 'limit', type: 'integer', description: 'Max log entries (default 50).' }],
    sampleArgs: { limit: 25 },
  },
  {
    name: 'papihost_send_email',
    category: 'ops',
    minTier: 'admin',
    mutates: false,
    emailOptIn: true,
    summary: 'Send outbound email via PHP mail() or configured SMTP relay. Also permitted for member tokens with allow_email: true.',
    params: [
      { name: 'to', type: 'string', required: true, description: 'Recipient address (or comma-separated list).' },
      { name: 'subject', type: 'string', required: true, description: 'Email subject line.' },
      { name: 'text', type: 'string', description: 'Plain-text body.' },
      { name: 'html', type: 'string', description: 'Optional HTML body.' },
      { name: 'cc / bcc / reply_to / from_name', type: 'string', description: 'Optional delivery headers.' },
    ],
    sampleArgs: {
      to: 'ops@example.com',
      subject: 'Nightly health report',
      text: 'All checks passed on shared host.',
    },
  },

  // Members & Tokens
  {
    name: 'papihost_list_members',
    category: 'members',
    minTier: 'admin',
    mutates: false,
    summary: 'List members, effective roles, expirations, and isolated workspace quota usage.',
    params: [
      { name: 'search', type: 'string', description: 'Optional name/email/ID filter.' },
      { name: 'status', type: '"active" | "suspended" | ""', description: 'Optional status filter.' },
    ],
    sampleArgs: { search: '', status: 'active' },
  },
  {
    name: 'papihost_get_member',
    category: 'members',
    minTier: 'member',
    mutates: false,
    summary: 'Fetch a member profile, effective role, and workspace summary (member tier is pinned to own member_id).',
    params: [{ name: 'member_id', type: 'string', required: true, description: 'Member ID or slug.' }],
    sampleArgs: { member_id: 'ada-dev' },
  },
  {
    name: 'papihost_create_member',
    category: 'members',
    minTier: 'admin',
    mutates: true,
    summary: 'Create a member and provision their isolated SQLite + ZIP workspace (creating admin role requires root_admin).',
    params: [
      { name: 'name', type: 'string', required: true, description: 'Display name.' },
      { name: 'email', type: 'string', required: true, description: 'Member email.' },
      { name: 'id', type: 'string', description: 'Optional lowercase slug.' },
      { name: 'role', type: '"member" | "admin"', description: 'Initial role (admin requires root_admin).' },
      { name: 'quota_mb', type: 'integer', description: 'Workspace storage quota in MB.' },
    ],
    sampleArgs: { id: 'acme-tenant', name: 'Acme Workspace', email: 'team@acme.example', quota_mb: 50 },
  },
  {
    name: 'papihost_update_member',
    category: 'members',
    minTier: 'admin',
    mutates: true,
    summary: 'Update member status, quota, name, or email (role changes require root_admin).',
    params: [
      { name: 'member_id', type: 'string', required: true, description: 'Target member ID.' },
      { name: 'status', type: '"active" | "suspended"', description: 'Account status.' },
      { name: 'quota_mb', type: 'integer', description: 'Updated workspace quota in MB.' },
    ],
    sampleArgs: { member_id: 'ada-dev', quota_mb: 100 },
  },
  {
    name: 'papihost_delete_member',
    category: 'members',
    minTier: 'admin',
    mutates: true,
    summary: 'Delete a member, invalidate their PHP MCP tokens, and optionally purge their workspace.',
    params: [
      { name: 'member_id', type: 'string', required: true, description: 'Target member ID.' },
      { name: 'purge_workspace', type: 'boolean', description: 'Also delete SQLite DBs and ZIP archive.' },
    ],
    sampleArgs: { member_id: 'temp-user', purge_workspace: false },
  },
  {
    name: 'papihost_grant_member_admin',
    category: 'members',
    minTier: 'root_admin',
    mutates: true,
    summary: '[root_admin only] Grant an active member the admin role with an optional expiration timestamp or duration.',
    params: [
      { name: 'member_id', type: 'string', required: true, description: 'Target active member ID.' },
      { name: 'expires_in_hours', type: 'number', description: 'Optional JIT duration in hours (e.g. 4).' },
      { name: 'expires_in_days', type: 'number', description: 'Optional duration in days.' },
      { name: 'role_expires_at', type: 'string', description: 'Explicit ISO-8601 UTC timestamp.' },
      { name: 'reason', type: 'string', description: 'Audit note explaining the grant.' },
    ],
    sampleArgs: { member_id: 'ada-dev', expires_in_hours: 4, reason: 'Release window maintenance' },
  },
  {
    name: 'papihost_revoke_member_admin',
    category: 'members',
    minTier: 'root_admin',
    mutates: true,
    summary: '[root_admin only] Revoke a member admin role immediately and invalidate their active admin MCP tokens.',
    params: [{ name: 'member_id', type: 'string', required: true, description: 'Target member ID.' }],
    sampleArgs: { member_id: 'ada-dev' },
  },
  {
    name: 'papihost_list_php_tokens',
    category: 'members',
    minTier: 'admin',
    mutates: false,
    summary: 'List SQLite-backed direct PHP /mcp tokens (metadata, scope, expiration, last_used_at).',
    params: [
      { name: 'member_id', type: 'string', description: 'Filter by member ID.' },
      { name: 'include_revoked', type: 'boolean', description: 'Include revoked tokens (default false).' },
    ],
    sampleArgs: { include_revoked: false },
  },
  {
    name: 'papihost_create_php_token',
    category: 'members',
    minTier: 'admin',
    mutates: true,
    summary: 'Mint a hashed direct PHP /mcp (or /ci/ingest) Bearer token stored in members.sqlite (admin and ci_ingest scopes require root_admin).',
    params: [
      { name: 'member_id', type: 'string', description: 'Required for member scope.' },
      { name: 'scope', type: '"member" | "admin" | "ci_ingest"', description: 'Token tier (default member; ci_ingest is blocked from /mcp and valid only on POST /ci/ingest).' },
      { name: 'label', type: 'string', description: 'Human-readable token label.' },
      { name: 'allow_email', type: 'boolean', description: 'Permit papihost_send_email for member token.' },
      { name: 'expires_in_hours / expires_in_days / expires_at', type: 'number | string', description: 'Optional expiration.' },
    ],
    sampleArgs: { member_id: 'ada-dev', scope: 'member', label: 'External App Sync', allow_email: false, expires_in_days: 30 },
  },
  {
    name: 'papihost_revoke_php_token',
    category: 'members',
    minTier: 'admin',
    mutates: true,
    summary: 'Revoke a direct PHP /mcp token immediately by token_id (delegated admins can revoke member tokens only).',
    params: [{ name: 'token_id', type: 'string', required: true, description: 'Token ID (ptok_...).' }],
    sampleArgs: { token_id: 'ptok_example123' },
  },

  // Member Workspaces
  {
    name: 'papihost_workspace_status',
    category: 'workspaces',
    minTier: 'member',
    mutates: false,
    summary: 'Inspect storage quota, upload limits (max_single_file_bytes, workspace_quota_bytes, used_bytes, free_bytes, active_file_count, disallowed_extensions), database count, and ZIP virtual filesystem summary for a member.',
    params: [{ name: 'member_id', type: 'string', required: false, description: 'Member ID (optional and auto-pinned for member-scoped tokens; required for admin tokens).' }],
    sampleArgs: { member_id: 'ada-dev' },
  },
  {
    name: 'papihost_workspace_db_list',
    category: 'workspaces',
    minTier: 'member',
    mutates: false,
    summary: 'List named SQLite databases inside a member workspace.',
    params: [{ name: 'member_id', type: 'string', required: true, description: 'Member ID.' }],
    sampleArgs: { member_id: 'ada-dev' },
  },
  {
    name: 'papihost_workspace_db_create',
    category: 'workspaces',
    minTier: 'member',
    mutates: true,
    summary: 'Create a named isolated SQLite database inside a member workspace.',
    params: [
      { name: 'member_id', type: 'string', required: true, description: 'Member ID.' },
      { name: 'db_name', type: 'string', required: true, description: 'Database name (e.g. crm).' },
    ],
    sampleArgs: { member_id: 'ada-dev', db_name: 'crm' },
  },
  {
    name: 'papihost_workspace_db_drop',
    category: 'workspaces',
    minTier: 'member',
    mutates: true,
    summary: 'Drop a named SQLite database inside a member workspace.',
    params: [
      { name: 'member_id', type: 'string', required: true, description: 'Member ID.' },
      { name: 'db_name', type: 'string', required: true, description: 'Database name.' },
    ],
    sampleArgs: { member_id: 'ada-dev', db_name: 'scratch' },
  },
  {
    name: 'papihost_workspace_db_query',
    category: 'workspaces',
    minTier: 'member',
    mutates: false,
    summary: 'List tables, describe schema, or run parameterized SQL on a member SQLite database.',
    params: [
      { name: 'member_id', type: 'string', required: true, description: 'Member ID.' },
      { name: 'db_name', type: 'string', description: 'Database name (default main).' },
      { name: 'mode', type: '"tables" | "describe" | "query"', description: 'Operation mode.' },
      { name: 'table', type: 'string', description: 'Table name when mode is describe.' },
      { name: 'sql', type: 'string', description: 'Parameterized SQL statement when mode is query.' },
      { name: 'params', type: 'array', description: 'Bound parameter values.' },
    ],
    sampleArgs: { member_id: 'ada-dev', db_name: 'main', mode: 'tables' },
  },
  {
    name: 'papihost_workspace_vfs_list',
    category: 'workspaces',
    minTier: 'member',
    mutates: false,
    summary: 'List files stored inside a member ZIP virtual filesystem.',
    params: [
      { name: 'member_id', type: 'string', required: true, description: 'Member ID.' },
      { name: 'prefix', type: 'string', description: 'Optional path prefix filter.' },
      { name: 'search', type: 'string', description: 'Optional filename substring filter.' },
    ],
    sampleArgs: { member_id: 'ada-dev', prefix: '' },
  },
  {
    name: 'papihost_workspace_vfs_read',
    category: 'workspaces',
    minTier: 'member',
    mutates: false,
    summary: 'Read a file entry from a member ZIP virtual filesystem.',
    params: [
      { name: 'member_id', type: 'string', required: true, description: 'Member ID.' },
      { name: 'path', type: 'string', required: true, description: 'Path inside the ZIP archive.' },
    ],
    sampleArgs: { member_id: 'ada-dev', path: 'notes/welcome.md' },
  },
  {
    name: 'papihost_workspace_vfs_write',
    category: 'workspaces',
    minTier: 'member',
    mutates: true,
    summary: 'Write or update a file inside a member ZIP virtual filesystem.',
    params: [
      { name: 'member_id', type: 'string', required: true, description: 'Member ID.' },
      { name: 'path', type: 'string', required: true, description: 'Destination path inside ZIP.' },
      { name: 'content', type: 'string', required: true, description: 'UTF-8 text or base64 binary payload.' },
      { name: 'encoding', type: '"utf-8" | "base64"', description: 'Encoding (default utf-8).' },
    ],
    sampleArgs: { member_id: 'ada-dev', path: 'notes/welcome.md', content: '# Workspace Ready', encoding: 'utf-8' },
  },
  {
    name: 'papihost_workspace_vfs_write_batch',
    category: 'workspaces',
    minTier: 'member',
    mutates: true,
    summary:
      'Atomically write or update up to 100 files inside a member ZIP virtual filesystem in a single ZipArchive flush with dry_run, overwrite, if_match ETag, and ttl_seconds support.',
    params: [
      { name: 'member_id', type: 'string', description: 'Member ID (auto-scoped for member tokens).' },
      {
        name: 'files',
        type: 'Array<{ path, content, encoding?, if_match?, overwrite?, ttl_seconds? }>',
        required: true,
        description: 'Array of 1-100 file entries to commit atomically.',
      },
      { name: 'overwrite', type: 'boolean', description: 'Default overwrite flag for all entries (default true).' },
      { name: 'ttl_seconds', type: 'integer', description: 'Default expiration TTL in seconds (1-31536000).' },
      { name: 'dry_run', type: 'boolean', description: 'Validate all entries, quotas, and ETags without modifying workspace.zip.' },
    ],
    sampleArgs: {
      member_id: 'ada-dev',
      dry_run: true,
      files: [
        { path: 'templates/index.html', content: '<h1>Hello</h1>', encoding: 'utf-8' },
        { path: 'templates/styles.css', content: 'body { margin: 0; }', encoding: 'utf-8' },
      ],
    },
  },
  {
    name: 'papihost_workspace_vfs_delete',
    category: 'workspaces',
    minTier: 'member',
    mutates: true,
    summary: 'Delete a file or directory prefix inside a member ZIP virtual filesystem.',
    params: [
      { name: 'member_id', type: 'string', required: true, description: 'Member ID.' },
      { name: 'path', type: 'string', required: true, description: 'Path or folder prefix.' },
      { name: 'recursive', type: 'boolean', description: 'Delete all entries matching the prefix.' },
    ],
    sampleArgs: { member_id: 'ada-dev', path: 'drafts/', recursive: true },
  },
  {
    name: 'papihost_workspace_vfs_export',
    category: 'workspaces',
    minTier: 'member',
    mutates: false,
    summary: 'Export the member entire ZIP virtual filesystem as a base64 archive.',
    params: [{ name: 'member_id', type: 'string', required: true, description: 'Member ID.' }],
    sampleArgs: { member_id: 'ada-dev' },
  },
  {
    name: 'papihost_workspace_vfs_import',
    category: 'workspaces',
    minTier: 'member',
    mutates: true,
    summary: 'Import a base64 ZIP archive into a member virtual filesystem (replace or merge mode).',
    params: [
      { name: 'member_id', type: 'string', required: true, description: 'Member ID.' },
      { name: 'zip_base64', type: 'string', required: true, description: 'Base64-encoded ZIP payload.' },
      { name: 'mode', type: '"replace" | "merge"', description: 'Merge with existing files or replace archive.' },
    ],
    sampleArgs: { member_id: 'ada-dev', zip_base64: '<BASE64_ZIP>', mode: 'merge' },
  },

  // Multi-Domain Hosting (Single HTML, Site Proxy, and ZIP Site)
  {
    name: 'papihost_domains_list',
    category: 'domains',
    minTier: 'root_admin',
    mutates: false,
    summary:
      '[root_admin only] List dynamically managed multi-domain configurations (Single HTML, Site Proxy, and ZIP Site) served by this shared document root.',
    params: [
      {
        name: 'search',
        type: 'string',
        description: 'Optional hostname, alias, docroot, source URL, or target URL filter.',
      },
      {
        name: 'mode',
        type: '"single_html" | "proxy" | "zip_site" | ""',
        description: 'Optional hosting mode filter.',
      },
    ],
    sampleArgs: { search: '', mode: '' },
  },
  {
    name: 'papihost_domains_get',
    category: 'domains',
    minTier: 'root_admin',
    mutates: false,
    summary:
      '[root_admin only] Fetch configuration details (and optional HTML body) for a managed domain.',
    params: [
      {
        name: 'host',
        type: 'string',
        required: true,
        description: 'Primary domain hostname (e.g. launch.example.com).',
      },
      {
        name: 'include_html',
        type: 'boolean',
        description: 'Include raw HTML content when in single_html mode.',
      },
    ],
    sampleArgs: { host: 'launch.example.com', include_html: true },
  },
  {
    name: 'papihost_domains_upsert',
    category: 'domains',
    minTier: 'root_admin',
    mutates: true,
    summary:
      '[root_admin only] Create or update a managed domain in single_html, proxy, or zip_site mode, compile OPcache DomainRegistry, and purge stale cache.',
    params: [
      { name: 'host', type: 'string', required: true, description: 'Primary domain hostname.' },
      {
        name: 'mode',
        type: '"single_html" | "proxy" | "zip_site"',
        required: true,
        description: 'Hosting mode for this domain.',
      },
      { name: 'enabled', type: 'boolean', description: 'Enable or pause serving for this domain.' },
      {
        name: 'aliases',
        type: 'string[]',
        description: 'Additional hostnames (e.g. www alias) mapped to this domain.',
      },
      {
        name: 'canonical_redirect',
        type: 'boolean',
        description: 'Redirect alias hostnames to primary host with HTTP 301.',
      },
      { name: 'cache_public', type: 'boolean', description: 'Enable Apache public file cache bypass.' },
      { name: 'cache_ttl_sec', type: 'integer', description: 'Public Cache-Control max-age TTL in seconds.' },
      {
        name: 'seo_allow_bots',
        type: 'boolean',
        description: 'Allow search indexing in per-domain robots.txt and sitemap.xml.',
      },
      {
        name: 'html',
        type: 'string',
        description: 'Optional Single-HTML body to publish immediately in single_html mode.',
      },
      {
        name: 'proxy_target_url',
        type: 'string',
        description: 'Validated https:// or http:// origin URL for proxy mode.',
      },
      {
        name: 'proxy_path_mode',
        type: '"passthrough" | "root_only"',
        description: 'Upstream path forwarding mode for proxy domains.',
      },
      {
        name: 'proxy_rewrite_redirects',
        type: 'boolean',
        description: 'Rewrite upstream Location redirects to stay on the managed hostname.',
      },
      { name: 'proxy_timeout_sec', type: 'integer', description: 'Upstream proxy timeout in seconds.' },
      { name: 'proxy_max_bytes', type: 'integer', description: 'Maximum proxied response size in bytes.' },
      {
        name: 'zip_spa_fallback',
        type: 'boolean',
        description: 'Fallback extensionless 404 routes to <zip_docroot>/index.html in zip_site mode.',
      },
      { name: 'notes', type: 'string', description: 'Optional operator notes.' },
    ],
    sampleArgs: {
      host: 'launch.example.com',
      mode: 'single_html',
      enabled: true,
      aliases: ['www.launch.example.com'],
      canonical_redirect: true,
      cache_public: true,
      cache_ttl_sec: 300,
      seo_allow_bots: false,
      html: '<!doctype html><html><head><meta charset="utf-8"><title>Launch</title></head><body><h1>Live on PapiHost</h1></body></html>',
    },
  },
  {
    name: 'papihost_domains_delete',
    category: 'domains',
    minTier: 'root_admin',
    mutates: true,
    summary:
      '[root_admin only] Delete a managed domain, remove its stored HTML and site.zip archive, purge its public cache, and recompile DomainRegistry.',
    params: [
      { name: 'host', type: 'string', required: true, description: 'Primary domain hostname to remove.' },
    ],
    sampleArgs: { host: 'launch.example.com' },
  },
  {
    name: 'papihost_domains_get_html',
    category: 'domains',
    minTier: 'root_admin',
    mutates: false,
    summary: '[root_admin only] Read the stored Single-HTML document for a managed domain.',
    params: [{ name: 'host', type: 'string', required: true, description: 'Managed domain hostname.' }],
    sampleArgs: { host: 'launch.example.com' },
  },
  {
    name: 'papihost_domains_set_html',
    category: 'domains',
    minTier: 'root_admin',
    mutates: true,
    summary:
      '[root_admin only] Atomically update the Single-HTML document for a managed domain and purge cached files.',
    params: [
      { name: 'host', type: 'string', required: true, description: 'Managed domain hostname.' },
      { name: 'html', type: 'string', required: true, description: 'Full HTML document payload.' },
    ],
    sampleArgs: {
      host: 'launch.example.com',
      html: '<!doctype html><html><head><meta charset="utf-8"><title>Updated Landing</title></head><body><h1>Published via MCP</h1></body></html>',
    },
  },
  {
    name: 'papihost_domains_purge_cache',
    category: 'domains',
    minTier: 'root_admin',
    mutates: true,
    summary:
      '[root_admin only] Purge cached public files for a specific managed domain (or all managed domains if host is omitted).',
    params: [
      {
        name: 'host',
        type: 'string',
        description: 'Optional hostname; omit to purge public cache for all managed domains.',
      },
    ],
    sampleArgs: { host: 'launch.example.com' },
  },
  {
    name: 'papihost_domains_test_proxy',
    category: 'domains',
    minTier: 'root_admin',
    mutates: false,
    summary:
      '[root_admin only] Run a safe outbound diagnostic probe against an upstream proxy URL (validating DNS, SSRF IP safety, status, and latency).',
    params: [
      { name: 'proxy_target_url', type: 'string', description: 'Upstream http/https URL to probe.' },
      {
        name: 'host',
        type: 'string',
        description: 'Optional existing proxy hostname to probe using its saved target URL.',
      },
      { name: 'timeout_sec', type: 'integer', description: 'Timeout in seconds (1-15).' },
    ],
    sampleArgs: { proxy_target_url: 'https://example.com', timeout_sec: 8 },
  },
  {
    name: 'papihost_domains_zip_stage',
    category: 'domains',
    minTier: 'root_admin',
    mutates: true,
    summary:
      '[root_admin only] Stage a sequential base64 chunk of a site ZIP archive outside public/ for inspection and publishing to a zip_site domain.',
    params: [
      {
        name: 'upload_id',
        type: 'string',
        description: 'Staged upload ID (dzip_...); omit on chunk_index 0 to allocate a new ID.',
      },
      {
        name: 'chunk_index',
        type: 'integer',
        required: true,
        description: 'Zero-based sequential chunk index.',
      },
      {
        name: 'total_chunks',
        type: 'integer',
        required: true,
        description: 'Total number of chunks (1-200).',
      },
      {
        name: 'chunk_base64',
        type: 'string',
        required: true,
        description: 'Base64-encoded chunk bytes.',
      },
      {
        name: 'sha256',
        type: 'string',
        description: 'Optional expected 64-char hex SHA-256 checksum verified on the final chunk.',
      },
    ],
    sampleArgs: { chunk_index: 0, total_chunks: 1, chunk_base64: '<BASE64_ZIP_CHUNK>' },
  },
  {
    name: 'papihost_domains_zip_fetch_url',
    category: 'domains',
    minTier: 'root_admin',
    mutates: true,
    summary:
      '[root_admin only] Safely download a site ZIP archive from a GitHub repository URL (repo, /tree/<branch>[/<folder>], or release ZIP) or any public HTTPS .zip URL into private staging and inspect its folder tree.',
    params: [
      {
        name: 'url',
        type: 'string',
        required: true,
        description: 'Public HTTPS GitHub repository URL or direct .zip URL.',
      },
      {
        name: 'branch',
        type: 'string',
        description: 'Optional GitHub branch, tag, or commit ref override.',
      },
      {
        name: 'sha256',
        type: 'string',
        description: 'Optional expected 64-char hex SHA-256 digest of the downloaded archive.',
      },
    ],
    sampleArgs: { url: 'https://github.com/org/static-site/tree/main/dist' },
  },
  {
    name: 'papihost_domains_zip_inspect',
    category: 'domains',
    minTier: 'root_admin',
    mutates: false,
    summary:
      '[root_admin only] Inspect folders, candidate index.html document roots, file counts, and static-only security warnings inside a staged upload_id or already-published zip_site domain.',
    params: [
      { name: 'upload_id', type: 'string', description: 'Completed staged upload ID (dzip_...).' },
      {
        name: 'host',
        type: 'string',
        description: 'Existing zip_site hostname to inspect its published site.zip archive.',
      },
      {
        name: 'zip_docroot',
        type: 'string',
        description: 'Optional relative folder inside the archive to inspect specifically.',
      },
    ],
    sampleArgs: { host: 'launch.example.com' },
  },
  {
    name: 'papihost_domains_zip_publish',
    category: 'domains',
    minTier: 'root_admin',
    mutates: true,
    summary:
      '[root_admin only] Validate a selected folder as zip_docroot, atomically publish a staged ZIP archive to storage/domains/<host>/site.zip, update SQLite, purge public cache, and recompile OPcache DomainRegistry.',
    params: [
      {
        name: 'host',
        type: 'string',
        required: true,
        description: 'Primary domain hostname (e.g. launch.example.com).',
      },
      {
        name: 'upload_id',
        type: 'string',
        required: true,
        description: 'Completed staged upload ID (dzip_...) returned by stage or fetch_url.',
      },
      {
        name: 'zip_docroot',
        type: 'string',
        description: 'Relative folder inside the ZIP to serve as document root (empty string for archive root).',
      },
      {
        name: 'zip_spa_fallback',
        type: 'boolean',
        description: 'Serve <zip_docroot>/index.html on extensionless 404 routes for SPAs.',
      },
      { name: 'enabled', type: 'boolean', description: 'Enable or pause public serving.' },
      { name: 'aliases', type: 'string[]', description: 'Optional alias hostnames.' },
      {
        name: 'canonical_redirect',
        type: 'boolean',
        description: 'Redirect aliases to the primary hostname with HTTP 301.',
      },
      { name: 'cache_public', type: 'boolean', description: 'Cache served static files in Apache public cache.' },
      { name: 'cache_ttl_sec', type: 'integer', description: 'Public Cache-Control max-age TTL in seconds.' },
      { name: 'seo_allow_bots', type: 'boolean', description: 'Allow indexing in robots.txt and sitemap.xml.' },
      { name: 'notes', type: 'string', description: 'Optional release notes.' },
    ],
    sampleArgs: {
      host: 'launch.example.com',
      upload_id: 'dzip_example123',
      zip_docroot: 'dist',
      zip_spa_fallback: true,
      enabled: true,
      cache_public: true,
    },
  },
  {
    name: 'papihost_domains_zip_set_docroot',
    category: 'domains',
    minTier: 'root_admin',
    mutates: true,
    summary:
      '[root_admin only] Instantly switch the active zip_docroot folder (and/or zip_spa_fallback) on an existing zip_site domain without re-uploading site.zip, purging caches and recompiling DomainRegistry.',
    params: [
      { name: 'host', type: 'string', required: true, description: 'Existing zip_site domain hostname.' },
      {
        name: 'zip_docroot',
        type: 'string',
        required: true,
        description: 'New relative folder inside site.zip to serve as document root (empty string for archive root).',
      },
      {
        name: 'zip_spa_fallback',
        type: 'boolean',
        description: 'Optional SPA fallback toggle update.',
      },
    ],
    sampleArgs: { host: 'launch.example.com', zip_docroot: 'dist', zip_spa_fallback: true },
  },
  {
    name: 'papihost_domains_plugin_site_deploy',
    category: 'domains',
    minTier: 'root_admin',
    mutates: true,
    summary:
      '[root_admin only] Deploy a Site App plugin ZIP (Schema v1.1 with site.docroot) from staged upload_id, inline zip_base64, HTTPS URL, or Git repo directly onto a domain. Snapshots per-domain SQLite before upgrades, validates strict static/PHP separation, packs static assets into immutable site.zip, and recompiles DomainRegistry.',
    params: [
      { name: 'host', type: 'string', required: true, description: 'Primary domain hostname (e.g. notes.example.com).' },
      { name: 'upload_id', type: 'string', description: 'Staged plugin upload ID from papihost_plugins_zip_stage.' },
      { name: 'zip_base64', type: 'string', description: 'Inline base64-encoded Site App ZIP (for smaller archives).' },
      { name: 'url', type: 'string', description: 'Direct HTTPS .zip URL to fetch via SSRF-guarded downloader.' },
      { name: 'git_url', type: 'string', description: 'GitHub/GitLab/Bitbucket/Codeberg repository URL.' },
      { name: 'ref', type: 'string', description: 'Optional Git branch, tag, or commit ref.' },
      { name: 'subpath', type: 'string', description: 'Optional monorepo subfolder containing plugin.json.' },
      { name: 'sha256', type: 'string', description: 'Optional expected 64-char hex SHA-256 checksum.' },
      { name: 'signature', type: 'string', description: 'Optional 64-byte detached Ed25519 signature.' },
      { name: 'signature_key_id', type: 'string', description: 'Optional trusted Ed25519 key ID.' },
      { name: 'credential_id', type: 'string', description: 'Optional server-side Git credential profile ID.' },
      { name: 'mount_prefix', type: 'string', description: 'Clean API mount prefix (default /api). Reserved prefixes blocked.' },
      { name: 'isolated_storage', type: 'string', description: 'per_domain (default) or shared.' },
      { name: 'dynamic_fallback', type: 'boolean', description: 'Enable opt-in SSR/404 hook for unmatched static paths.' },
      { name: 'cache_html', type: 'boolean', description: 'Allow Tier-1 Apache caching of static HTML pages.' },
      { name: 'zip_spa_fallback', type: 'boolean', description: 'Serve index.html on extensionless 404 routes.' },
      { name: 'safe_mode_static_fallback', type: 'boolean', description: 'Continue serving static site.zip when Safe Mode is active.' },
      { name: 'enabled', type: 'boolean', description: 'Enable or pause public routing (default true).' },
      { name: 'aliases', type: 'string[]', description: 'Optional alias hostnames.' },
    ],
    sampleArgs: {
      host: 'notes.example.com',
      url: 'https://github.com/org/site-app/releases/download/v1.0.0/site-app-1.0.0.zip',
      mount_prefix: '/api',
      isolated_storage: 'per_domain',
      dynamic_fallback: true,
      enabled: true,
    },
  },
  {
    name: 'papihost_domains_plugin_site_bind',
    category: 'domains',
    minTier: 'root_admin',
    mutates: true,
    summary:
      '[root_admin only] Bind an already-installed Site App plugin (with optional pinned SemVer plugin_version) to a managed domain in 1-to-many mode with per-domain SQLite & KV isolation, pre-upgrade SQLite snapshotting, and atomic DomainRegistry recompilation.',
    params: [
      { name: 'host', type: 'string', required: true, description: 'Primary domain hostname.' },
      { name: 'plugin_slug', type: 'string', required: true, description: 'Installed Site App plugin slug (e.g. site-app-starter).' },
      { name: 'plugin_version', type: 'string', description: 'Optional pinned SemVer version installed on the host.' },
      { name: 'mount_prefix', type: 'string', description: 'Clean API mount prefix (default /api).' },
      { name: 'isolated_storage', type: 'string', description: 'per_domain (default) or shared.' },
      { name: 'dynamic_fallback', type: 'boolean', description: 'Opt-in SSR/404 dynamic fallback.' },
      { name: 'cache_html', type: 'boolean', description: 'Allow Tier-1 Apache static HTML caching.' },
      { name: 'zip_spa_fallback', type: 'boolean', description: 'Serve index.html for extensionless SPA paths.' },
      { name: 'safe_mode_static_fallback', type: 'boolean', description: 'Serve static assets if Plugins Safe Mode is active.' },
      { name: 'enabled', type: 'boolean', description: 'Enable or pause live routing.' },
      { name: 'aliases', type: 'string[]', description: 'Optional alias hostnames.' },
    ],
    sampleArgs: {
      host: 'notes.example.com',
      plugin_slug: 'site-app-starter',
      plugin_version: '1.0.0',
      mount_prefix: '/api',
      isolated_storage: 'per_domain',
      dynamic_fallback: true,
    },
  },
  {
    name: 'papihost_domains_plugin_site_rollback',
    category: 'domains',
    minTier: 'root_admin',
    mutates: true,
    summary:
      '[root_admin only] Atomically roll back a plugin_site domain to its previous pinned plugin_previous_version (or an explicit target_version), purge public cache, and recompile OPcache DomainRegistry.',
    params: [
      { name: 'host', type: 'string', required: true, description: 'Existing plugin_site domain hostname.' },
      { name: 'target_version', type: 'string', description: 'Optional explicit installed SemVer version to roll back to (defaults to plugin_previous_version).' },
    ],
    sampleArgs: { host: 'notes.example.com' },
  },

  // Domain Forms
  {
    name: 'papihost_forms_schema',
    category: 'forms',
    minTier: 'member',
    mutates: false,
    summary:
      'Return the PapiHost Domain Form JSON Schema v1.0 metadata, supported field types, operators, action types, ZIP/proxy file path conventions, and a starter template.',
    params: [],
    sampleArgs: {},
  },
  {
    name: 'papihost_forms_capabilities',
    category: 'forms',
    minTier: 'root_admin',
    mutates: false,
    summary:
      '[root_admin only] Inspect configured email_aliases, webhook_aliases, rate-limit caps, and Form Builder mount path on this PHP host (never exposes raw recipient addresses or secrets).',
    params: [],
    sampleArgs: {},
  },
  {
    name: 'papihost_forms_validate',
    category: 'forms',
    minTier: 'member',
    mutates: false,
    summary:
      'Validate a candidate PapiHost Domain Form JSON v1.0 specification and return normalized JSON, stripped public projection, or detailed schema errors.',
    params: [
      { name: 'spec', type: 'object', description: 'Form JSON object to validate (provide either spec or spec_json).' },
      { name: 'spec_json', type: 'string', description: 'Raw JSON string to validate.' },
    ],
    sampleArgs: {
      spec: {
        schema_version: '1.0',
        id: 'contact',
        public: {
          title: 'Contact Us',
          submit_label: 'Send Message',
          fields: [
            { name: 'full_name', type: 'text', label: 'Full Name', required: true, min_length: 2 },
            { name: 'email', type: 'email', label: 'Email Address', required: true },
            { name: 'message', type: 'textarea', label: 'Message', required: true, min_length: 10 },
          ],
        },
        private: {
          anti_spam: { honeypot: true, require_token: true },
          actions: [
            { type: 'save_db', collection: 'contact_leads' },
            { type: 'send_email', to_alias: 'sales', subject_template: '[{{host}}] Contact from {{full_name}}' },
          ],
        },
      },
    },
  },
  {
    name: 'papihost_forms_list',
    category: 'forms',
    minTier: 'root_admin',
    mutates: false,
    summary:
      '[root_admin only] List all active forms for a managed domain across admin overrides, .papihost/forms/*.json inside site.zip, and synced proxy forms, including submission counts.',
    params: [{ name: 'host', type: 'string', required: true, description: 'Managed domain hostname.' }],
    sampleArgs: { host: 'launch.example.com' },
  },
  {
    name: 'papihost_forms_get',
    category: 'forms',
    minTier: 'root_admin',
    mutates: false,
    summary:
      '[root_admin only] Fetch a single domain form definition, its resolution source, public projection, and <papihost-form> HTML embed snippet.',
    params: [
      { name: 'host', type: 'string', required: true, description: 'Managed domain hostname.' },
      { name: 'form_id', type: 'string', required: true, description: 'Form slug identifier (e.g. contact).' },
    ],
    sampleArgs: { host: 'launch.example.com', form_id: 'contact' },
  },
  {
    name: 'papihost_forms_upsert',
    category: 'forms',
    minTier: 'root_admin',
    mutates: true,
    summary:
      '[root_admin only] Validate and atomically attach or override a Domain Form JSON specification on a managed domain (zip_site, proxy, or single_html) and purge stale public cache.',
    params: [
      { name: 'host', type: 'string', required: true, description: 'Managed domain hostname.' },
      { name: 'spec', type: 'object', description: 'Validated Domain Form JSON v1.0 object.' },
      { name: 'spec_json', type: 'string', description: 'Alternative raw JSON string.' },
    ],
    sampleArgs: {
      host: 'launch.example.com',
      spec: {
        schema_version: '1.0',
        id: 'contact',
        public: {
          title: 'Contact Us',
          submit_label: 'Send Message',
          fields: [
            { name: 'full_name', type: 'text', label: 'Full Name', required: true, min_length: 2 },
            { name: 'email', type: 'email', label: 'Email Address', required: true },
            { name: 'message', type: 'textarea', label: 'Message', required: true, min_length: 10 },
          ],
        },
        private: {
          anti_spam: { honeypot: true, require_token: true },
          actions: [
            { type: 'save_db', collection: 'contact_leads' },
            { type: 'send_email', to_alias: 'sales', subject_template: '[{{host}}] Contact from {{full_name}}' },
          ],
        },
      },
    },
  },
  {
    name: 'papihost_forms_delete',
    category: 'forms',
    minTier: 'root_admin',
    mutates: true,
    summary:
      '[root_admin only] Delete a stored form override (and optionally synced proxy form cache) from a managed domain.',
    params: [
      { name: 'host', type: 'string', required: true, description: 'Managed domain hostname.' },
      { name: 'form_id', type: 'string', required: true, description: 'Form slug identifier to remove.' },
      { name: 'include_synced', type: 'boolean', description: 'Also remove synced proxy form cache (default false).' },
    ],
    sampleArgs: { host: 'launch.example.com', form_id: 'contact', include_synced: false },
  },
  {
    name: 'papihost_forms_sync',
    category: 'forms',
    minTier: 'root_admin',
    mutates: true,
    summary:
      '[root_admin only] Discover and validate .papihost/forms/*.json from site.zip (for zip_site) or fetch safely via ProxySecurityGuard from the upstream origin (for proxy domains).',
    params: [
      { name: 'host', type: 'string', required: true, description: 'Managed domain hostname.' },
      {
        name: 'form_ids',
        type: 'string[]',
        description: 'Optional explicit form IDs to sync from a proxy origin if /.papihost/forms/index.json is absent.',
      },
    ],
    sampleArgs: { host: 'launch.example.com' },
  },
  {
    name: 'papihost_forms_submissions',
    category: 'forms',
    minTier: 'root_admin',
    mutates: false,
    summary:
      "[root_admin only] Read paginated form submissions stored in a domain's isolated per-domain SQLite database (storage/domains/<host>/forms.sqlite).",
    params: [
      { name: 'host', type: 'string', required: true, description: 'Managed domain hostname.' },
      { name: 'form_id', type: 'string', description: 'Optional form_id filter.' },
      { name: 'limit', type: 'integer', description: 'Maximum submissions to return (1-200, default 50).' },
      { name: 'offset', type: 'integer', description: 'Pagination offset (default 0).' },
    ],
    sampleArgs: { host: 'launch.example.com', form_id: 'contact', limit: 25, offset: 0 },
  },

  // Plugin Ecosystem (ZIP Archives, Git Repos & Dynamic plugin_<slug>_* Tools)
  {
    name: 'papihost_plugins_schema',
    category: 'plugins',
    minTier: 'member',
    mutates: false,
    summary:
      'Return the PapiHost Plugin Manifest Schema v1.0, supported capabilities, lifecycle hooks, route/MCP tool rules, and a starter plugin.json template.',
    params: [],
    sampleArgs: {},
  },
  {
    name: 'papihost_plugins_validate',
    category: 'plugins',
    minTier: 'member',
    mutates: false,
    summary:
      'Validate a candidate plugin.json manifest (and optional php_code source snippet) with the static PHP token security scanner without installing anything. Strictly rejects unknown arguments (such as code instead of php_code) with JSON-RPC -32602.',
    params: [
      { name: 'manifest', type: 'object', description: 'Candidate plugin.json object (or supply manifest_json).' },
      { name: 'manifest_json', type: 'string', description: 'Raw plugin.json string to validate.' },
      { name: 'php_code', type: 'string', description: 'Optional PHP entry source to scan with token_get_all() (strictly named php_code).' },
    ],
    sampleArgs: {
      manifest: {
        schema_version: '1.0',
        slug: 'security-headers',
        name: 'Security Headers Guard',
        version: '1.0.0',
        entry: 'plugin.php',
        capabilities: ['http_headers', 'hooks'],
        hooks: ['http.response_headers'],
      },
    },
  },
  {
    name: 'papihost_plugins_capabilities',
    category: 'plugins',
    minTier: 'root_admin',
    mutates: false,
    summary:
      '[root_admin only] Inspect host plugin engine configuration: enabled/safe_mode flags, ZIP size caps, allow_url_install, allowed_zip_hosts, and circuit-breaker limits.',
    params: [],
    sampleArgs: {},
  },
  {
    name: 'papihost_plugins_list',
    category: 'plugins',
    minTier: 'root_admin',
    mutates: false,
    summary:
      '[root_admin only] List installed PHP ZIP plugins, active versions, enabled status, error counts, declared capabilities, and source metadata.',
    params: [
      { name: 'enabled_only', type: 'boolean', description: 'Filter to currently enabled plugins only.' },
    ],
    sampleArgs: { enabled_only: false },
  },
  {
    name: 'papihost_plugins_get',
    category: 'plugins',
    minTier: 'root_admin',
    mutates: false,
    summary:
      '[root_admin only] Fetch full details for one installed plugin slug, including manifest, current settings, available rollback versions, routes, and custom MCP tools.',
    params: [
      { name: 'slug', type: 'string', required: true, description: 'Installed plugin slug (e.g. security-headers).' },
    ],
    sampleArgs: { slug: 'security-headers' },
  },
  {
    name: 'papihost_plugins_zip_stage',
    category: 'plugins',
    minTier: 'root_admin',
    mutates: true,
    summary:
      '[root_admin only] Stage sequential base64 chunks of a plugin .zip archive into private storage/plugins/staging/ before inspection and installation.',
    params: [
      { name: 'upload_id', type: 'string', description: 'Existing pzip_... upload ID (omit on chunk_index 0).' },
      { name: 'chunk_index', type: 'integer', required: true, description: 'Zero-based sequential chunk index.' },
      { name: 'total_chunks', type: 'integer', required: true, description: 'Total number of chunks.' },
      { name: 'chunk_base64', type: 'string', required: true, description: 'Base64-encoded chunk bytes.' },
      { name: 'sha256', type: 'string', description: 'Optional 64-char hex SHA-256 checksum verified on final chunk.' },
    ],
    sampleArgs: { chunk_index: 0, total_chunks: 1, chunk_base64: '<BASE64_PLUGIN_ZIP>' },
  },
  {
    name: 'papihost_plugins_zip_fetch_url',
    category: 'plugins',
    minTier: 'root_admin',
    mutates: true,
    summary:
      '[root_admin only] Download a plugin ZIP archive over SSRF-hardened HTTPS from a direct .zip URL or Git repository (GitHub, GitLab, Bitbucket, Codeberg) into private staging and inspect it.',
    params: [
      { name: 'url', type: 'string', required: true, description: 'Public HTTPS .zip URL or Git repository URL.' },
      { name: 'git_ref', type: 'string', description: 'Optional branch, tag, or commit ref override for Git URLs.' },
      { name: 'subpath', type: 'string', description: 'Optional subdirectory inside a monorepo containing plugin.json.' },
      { name: 'sha256', type: 'string', description: 'Optional expected 64-char hex SHA-256 digest.' },
      {
        name: 'credential_id',
        type: 'string',
        description:
          'Optional named server-side Git credential profile ID from config.php plugins.git_credentials (raw tokens are never sent over MCP).',
      },
    ],
    sampleArgs: {
      url: 'https://github.com/your-org/papihost-plugins',
      git_ref: 'v1.0.0',
      subpath: 'plugins/security-headers',
    },
  },
  {
    name: 'papihost_plugins_zip_inspect',
    category: 'plugins',
    minTier: 'root_admin',
    mutates: false,
    summary:
      '[root_admin only] Inspect a staged plugin upload_id: validates plugin.json v1.0, computes SHA-256, checks Zip Slip/symlinks/size caps, and runs the static PHP security scanner.',
    params: [
      { name: 'upload_id', type: 'string', required: true, description: 'Completed staged upload ID (pzip_...).' },
      { name: 'subpath', type: 'string', description: 'Optional subdirectory inside archive containing plugin.json.' },
    ],
    sampleArgs: { upload_id: 'pzip_example123' },
  },
  {
    name: 'papihost_plugins_install',
    category: 'plugins',
    minTier: 'root_admin',
    mutates: true,
    summary:
      '[root_admin only] Atomically extract and register a plugin from upload_id, inline zip_base64, or HTTPS/Git url into storage/plugins/installed/<slug>/<version>/ with optional Ed25519 signature verification and server-side Git credential_id (defaults to disabled).',
    params: [
      { name: 'upload_id', type: 'string', description: 'Staged pzip_... upload ID from stage or fetch_url.' },
      { name: 'zip_base64', type: 'string', description: 'Optional inline base64-encoded .zip archive.' },
      { name: 'url', type: 'string', description: 'Optional direct HTTPS .zip URL or Git repo URL.' },
      { name: 'git_ref', type: 'string', description: 'Optional Git branch or release tag when using url.' },
      { name: 'subpath', type: 'string', description: 'Optional monorepo subfolder containing plugin.json.' },
      { name: 'sha256', type: 'string', description: 'Optional expected 64-char hex SHA-256 digest.' },
      {
        name: 'credential_id',
        type: 'string',
        description: 'Optional named server-side Git credential profile ID for private repos.',
      },
      {
        name: 'signature',
        type: 'string',
        description: 'Optional detached 64-byte Ed25519 signature (base64/base64url/hex) over the raw ZIP archive.',
      },
      {
        name: 'signature_key_id',
        type: 'string',
        description: 'Optional key ID from config.php plugins.signing.trusted_public_keys.',
      },
      { name: 'enable', type: 'boolean', description: 'Enable immediately after install (recommended false: test first).' },
    ],
    sampleArgs: { upload_id: 'pzip_example123', enable: false },
  },
  {
    name: 'papihost_plugins_test',
    category: 'plugins',
    minTier: 'root_admin',
    mutates: false,
    summary:
      '[root_admin only] Boot-test an installed plugin in an isolated sandboxed context and report registered hooks, routes, and custom plugin_<slug>_* MCP tools without serving live traffic.',
    params: [
      { name: 'slug', type: 'string', required: true, description: 'Installed plugin slug to boot-test.' },
    ],
    sampleArgs: { slug: 'security-headers' },
  },
  {
    name: 'papihost_plugins_enable',
    category: 'plugins',
    minTier: 'root_admin',
    mutates: true,
    summary:
      '[root_admin only] Boot-verify and enable an installed plugin, resetting its circuit-breaker error count and triggering the plugin.enabled lifecycle hook.',
    params: [
      { name: 'slug', type: 'string', required: true, description: 'Installed plugin slug to enable.' },
    ],
    sampleArgs: { slug: 'security-headers' },
  },
  {
    name: 'papihost_plugins_disable',
    category: 'plugins',
    minTier: 'root_admin',
    mutates: true,
    summary:
      '[root_admin only] Immediately disable an active plugin while preserving its version files, settings, and isolated KV storage.',
    params: [
      { name: 'slug', type: 'string', required: true, description: 'Installed plugin slug to disable.' },
    ],
    sampleArgs: { slug: 'security-headers' },
  },
  {
    name: 'papihost_plugins_set_settings',
    category: 'plugins',
    minTier: 'root_admin',
    mutates: true,
    summary:
      '[root_admin only] Validate typed configuration values against settings_schema and save them for an installed plugin.',
    params: [
      { name: 'slug', type: 'string', required: true, description: 'Installed plugin slug.' },
      { name: 'settings', type: 'object', required: true, description: 'Key-value settings object matching settings_schema.' },
    ],
    sampleArgs: {
      slug: 'maintenance-banner',
      settings: { enabled: true, message: 'Scheduled upgrade tonight at 02:00 UTC', tone: 'info' },
    },
  },
  {
    name: 'papihost_plugins_rollback',
    category: 'plugins',
    minTier: 'root_admin',
    mutates: true,
    summary:
      '[root_admin only] Switch an installed plugin back to its previously extracted version directory without re-uploading.',
    params: [
      { name: 'slug', type: 'string', required: true, description: 'Installed plugin slug.' },
      { name: 'version', type: 'string', description: 'Optional target version string (defaults to previous_version).' },
    ],
    sampleArgs: { slug: 'security-headers' },
  },
  {
    name: 'papihost_plugins_uninstall',
    category: 'plugins',
    minTier: 'root_admin',
    mutates: true,
    summary:
      '[root_admin only] Uninstall a plugin, remove its extracted version directories, and optionally purge its isolated KV storage.',
    params: [
      { name: 'slug', type: 'string', required: true, description: 'Installed plugin slug to remove.' },
      { name: 'purge_data', type: 'boolean', description: 'Also delete isolated plugin_kv rows (default false).' },
    ],
    sampleArgs: { slug: 'maintenance-banner', purge_data: false },
  },
  {
    name: 'papihost_plugins_events',
    category: 'plugins',
    minTier: 'root_admin',
    mutates: false,
    summary:
      '[root_admin only] Read recent plugin lifecycle audit events, runtime errors, and circuit-breaker trips from storage/data/plugins.sqlite.',
    params: [
      { name: 'slug', type: 'string', description: 'Optional plugin slug filter.' },
      { name: 'limit', type: 'integer', description: 'Maximum events to return (1-200, default 50).' },
    ],
    sampleArgs: { limit: 30 },
  },
  {
    name: 'papihost_plugins_set_domain_scope',
    category: 'plugins',
    minTier: 'root_admin',
    mutates: true,
    summary:
      '[root_admin only] Configure host-wide vs domain allowlist scoping and per-domain enable/disable or settings overrides for an installed plugin.',
    params: [
      { name: 'slug', type: 'string', required: true, description: 'Installed plugin slug.' },
      {
        name: 'domain_scope_mode',
        type: '"all" | "allowlist"',
        description: 'Run on all domains or only listed scoped_domains.',
      },
      {
        name: 'scoped_domains',
        type: 'string[]',
        description: 'Allowed domain hostnames when domain_scope_mode is allowlist.',
      },
      {
        name: 'domain_override',
        type: 'object',
        description: 'Optional per-domain override ({ domain, enabled: true|false|null, settings, remove }).',
      },
    ],
    sampleArgs: {
      slug: 'maintenance-banner',
      domain_scope_mode: 'allowlist',
      scoped_domains: ['launch.example.com'],
      domain_override: {
        domain: 'launch.example.com',
        enabled: true,
        settings: { message: 'Launch domain maintenance window tonight' },
      },
    },
  },
  {
    name: 'papihost_plugins_registry_list',
    category: 'plugins',
    minTier: 'root_admin',
    mutates: false,
    summary:
      '[root_admin only] Fetch and validate plugins from configured static JSON plugin registries (papihost.plugin_registry/v1) with SSRF IP-pinning and 5-minute caching.',
    params: [
      {
        name: 'registry_url',
        type: 'string',
        description: 'Optional allowlisted HTTPS registry.json URL (defaults to config.php plugins.registries).',
      },
      { name: 'refresh', type: 'boolean', description: 'Bypass cache and re-fetch (default false).' },
      { name: 'search', type: 'string', description: 'Optional keyword filter across slug, name, and description.' },
    ],
    sampleArgs: { refresh: false },
  },
  {
    name: 'papihost_plugins_check_updates',
    category: 'plugins',
    minTier: 'root_admin',
    mutates: false,
    summary:
      '[root_admin only] Compare installed plugin versions against configured static JSON registries and return available SemVer upgrades with SHA-256 and signature metadata.',
    params: [
      { name: 'registry_url', type: 'string', description: 'Optional allowlisted HTTPS registry.json URL.' },
      { name: 'refresh', type: 'boolean', description: 'Bypass cache and re-fetch (default false).' },
    ],
    sampleArgs: { refresh: false },
  },
  // MCP v1.4 Server Status, Email Ledger, Schedules Tick & Workspace v1.4 Tools
  {
    name: 'papihost_server_status',
    category: 'identity',
    minTier: 'member',
    mutates: false,
    summary:
      'Return MCP server version, protocol version, PHP runtime version, tools_count, deterministic SHA-256 tools_schema_hash, action_groups summary, and active capabilities.',
    params: [],
    sampleArgs: {},
  },
  {
    name: 'papihost_email_status',
    category: 'ops',
    minTier: 'member',
    mutates: false,
    emailOptIn: true,
    summary:
      'Look up a sent email delivery record by delivery_id or idempotency_key from the persistent mail delivery ledger.',
    params: [
      { name: 'delivery_id', type: 'string', description: 'Delivery ID returned by papihost_send_email.' },
      { name: 'idempotency_key', type: 'string', description: 'Idempotency key passed when sending the email.' },
    ],
    sampleArgs: { idempotency_key: 'welcome-user-42' },
  },
  {
    name: 'papihost_schedules_tick',
    category: 'schedules',
    minTier: 'admin',
    mutates: true,
    summary:
      'Evaluate all enabled workspace webhook schedules and execute due webhooks (supports CLI cron, HTTP cron, or manual MCP tick).',
    params: [
      { name: 'member_id', type: 'string', description: 'Optional member ID to scope the tick to a single workspace.' },
      { name: 'limit', type: 'number', description: 'Maximum due schedules to dispatch in one tick (default 25).' },
      { name: 'dry_run', type: 'boolean', description: 'Return due schedules without sending outbound requests.' },
    ],
    sampleArgs: { limit: 25, dry_run: true },
  },
  {
    name: 'papihost_workspace_db_query_readonly',
    category: 'workspaces',
    minTier: 'member',
    mutates: false,
    summary:
      'Execute a strictly read-only SQLite query (PRAGMA query_only = ON) inside a member workspace database.',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'db', type: 'string', required: true, description: 'SQLite database name (e.g. main).' },
      { name: 'sql', type: 'string', required: true, description: 'Read-only SELECT / WITH / EXPLAIN statement.' },
      { name: 'params', type: 'array', description: 'Optional positional or named bind parameters.' },
    ],
    sampleArgs: { member_id: 'ada-dev', db: 'main', sql: 'SELECT name FROM sqlite_master WHERE type = ?', params: ['table'] },
  },
  {
    name: 'papihost_workspace_db_batch',
    category: 'workspaces',
    minTier: 'member',
    mutates: true,
    summary:
      'Execute multiple parameterized SQLite statements atomically inside a single transaction (supports dry_run and auto_create).',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'db', type: 'string', required: true, description: 'SQLite database name (e.g. main).' },
      { name: 'statements', type: 'array', required: true, description: 'Array of { sql, params } objects.' },
      { name: 'auto_create', type: 'boolean', description: 'Automatically create the SQLite database if missing.' },
      { name: 'dry_run', type: 'boolean', description: 'Validate statements and roll back transaction without persisting.' },
    ],
    sampleArgs: {
      member_id: 'ada-dev',
      db: 'main',
      statements: [{ sql: 'CREATE TABLE IF NOT EXISTS kv_notes (id INTEGER PRIMARY KEY, body TEXT)', params: [] }],
      dry_run: true,
    },
  },
  {
    name: 'papihost_workspace_db_info',
    category: 'workspaces',
    minTier: 'member',
    mutates: false,
    summary:
      'Inspect SQLite database diagnostics including file size, journal mode, page count, FTS5 availability, tables, row counts, and indexes.',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'db', type: 'string', required: true, description: 'SQLite database name (default main).' },
    ],
    sampleArgs: { member_id: 'ada-dev', db: 'main' },
  },
  {
    name: 'papihost_workspace_db_backup_to_vfs',
    category: 'workspaces',
    minTier: 'member',
    mutates: true,
    summary:
      'Create a consistent snapshot of a workspace SQLite database and store it directly inside workspace.zip.',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'db', type: 'string', required: true, description: 'Source SQLite database name.' },
      { name: 'vfs_path', type: 'string', description: 'Optional destination path in workspace.zip (e.g. backups/main.sqlite).' },
    ],
    sampleArgs: { member_id: 'ada-dev', db: 'main', vfs_path: 'backups/main.sqlite' },
  },
  {
    name: 'papihost_workspace_mariadb_batch',
    category: 'workspaces',
    minTier: 'member',
    mutates: true,
    summary:
      'Execute an atomic transactional batch of parameterized SQL statements against a granted workspace MariaDB alias.',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'alias', type: 'string', required: true, description: 'Granted MariaDB alias name.' },
      { name: 'statements', type: 'array', required: true, description: 'Array of { sql, params } objects.' },
      { name: 'dry_run', type: 'boolean', description: 'Execute inside a transaction and roll back without committing.' },
    ],
    sampleArgs: {
      member_id: 'ada-dev',
      alias: 'app_main',
      statements: [{ sql: 'SELECT 1 AS ok', params: [] }],
      dry_run: true,
    },
  },
  {
    name: 'papihost_workspace_vfs_stat',
    category: 'workspaces',
    minTier: 'member',
    mutates: false,
    summary:
      'Return metadata for a workspace.zip file including size, compressed size, MIME type, SHA-256 ETag, and optional TTL expiration.',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'path', type: 'string', required: true, description: 'Virtual path inside workspace.zip.' },
    ],
    sampleArgs: { member_id: 'ada-dev', path: 'notes/welcome.md' },
  },
  {
    name: 'papihost_workspace_vfs_move',
    category: 'workspaces',
    minTier: 'member',
    mutates: true,
    summary:
      'Atomically rename or move a file inside workspace.zip while preserving sidecar ETag, MIME, and TTL metadata.',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'from', type: 'string', required: true, description: 'Current virtual file path.' },
      { name: 'to', type: 'string', required: true, description: 'Destination virtual file path.' },
      { name: 'overwrite', type: 'boolean', description: 'Allow overwriting an existing destination file (default false).' },
    ],
    sampleArgs: { member_id: 'ada-dev', from: 'notes/draft.md', to: 'notes/published.md', overwrite: false },
  },
  {
    name: 'papihost_workspace_vfs_search',
    category: 'workspaces',
    minTier: 'member',
    mutates: false,
    summary:
      'Search inside text files stored in workspace.zip by substring or regex with optional path prefix filtering.',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'query', type: 'string', required: true, description: 'Search substring or regex pattern.' },
      { name: 'prefix', type: 'string', description: 'Optional virtual folder prefix to restrict search.' },
      { name: 'regex', type: 'boolean', description: 'Treat query as a regular expression (default false).' },
      { name: 'limit', type: 'number', description: 'Maximum matches to return (default 50).' },
    ],
    sampleArgs: { member_id: 'ada-dev', query: 'TODO', prefix: 'notes/' },
  },
  {
    name: 'papihost_workspace_vfs_presign_download',
    category: 'workspaces',
    minTier: 'member',
    mutates: false,
    summary:
      'Generate a short-lived HMAC-signed HTTPS download URL for a file stored inside workspace.zip (with optional safe inline preview headers for PNG, JPEG, WEBP, and PDF).',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'owner_member_id', type: 'string', description: 'Optional owning member ID via cross-member read grant.' },
      { name: 'path', type: 'string', required: true, description: 'Virtual file path inside workspace.zip.' },
      { name: 'expires_in_seconds', type: 'number', description: 'Signature validity in seconds (30 to 86400, default 900).' },
      { name: 'disposition', type: '"attachment" | "inline"', description: 'Safe inline allowed only for PNG, JPEG, WEBP, and PDF.' },
    ],
    sampleArgs: { member_id: 'ada-dev', path: 'exports/report.pdf', expires_in_seconds: 900, disposition: 'inline' },
  },
  {
    name: 'papihost_workspace_vfs_presign_download_batch',
    category: 'workspaces',
    minTier: 'member',
    mutates: false,
    summary:
      'Generate 1 to 50 short-lived HMAC-signed HTTPS download URLs in a single round-trip with per-entry status isolation and optional safe inline preview headers.',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'owner_member_id', type: 'string', description: 'Optional owning member ID via cross-member read grant.' },
      { name: 'entries', type: 'Array<{ path, expires_in_seconds?, disposition? }>', required: true, description: '1 to 50 VFS file entries.' },
      { name: 'expires_in_seconds', type: 'number', description: 'Default TTL in seconds (30 to 86400, default 900).' },
      { name: 'disposition', type: '"attachment" | "inline"', description: 'Default disposition (safe inline for PNG/JPEG/WEBP/PDF only).' },
    ],
    sampleArgs: {
      member_id: 'ada-dev',
      entries: [{ path: 'media/cover.png', disposition: 'inline' }, { path: 'exports/report.pdf' }],
    },
  },
  {
    name: 'papihost_workspace_vfs_presign_upload',
    category: 'workspaces',
    minTier: 'member',
    mutates: true,
    summary:
      'Generate a short-lived HMAC-signed HTTPS streaming binary upload URL (PUT/POST /workspace/{member_id}/upload) with magic-byte validation, active-content blocking, and mid-stream quota enforcement.',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'path', type: 'string', required: true, description: 'Target virtual file path inside workspace.zip.' },
      { name: 'expires_in_seconds', type: 'number', description: 'Signature validity in seconds (30 to 86400, default 900).' },
      { name: 'max_bytes', type: 'number', description: 'Optional max upload size in bytes.' },
      { name: 'expected_sha256', type: 'string', description: 'Optional expected 64-char hex SHA-256 checksum.' },
      { name: 'overwrite', type: 'boolean', description: 'Allow replacing an existing file at path (default true).' },
    ],
    sampleArgs: { member_id: 'ada-dev', path: 'media/banner.png', expires_in_seconds: 900, max_bytes: 5242880 },
  },
  {
    name: 'papihost_workspace_vfs_presign_upload_batch',
    category: 'workspaces',
    minTier: 'member',
    mutates: true,
    summary:
      'Generate 1 to 50 short-lived HMAC-signed HTTPS streaming binary upload URLs in a single round-trip with per-entry extension and quota validation.',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'entries', type: 'Array<{ path, expires_in_seconds?, max_bytes?, expected_sha256?, overwrite? }>', required: true, description: '1 to 50 upload target entries.' },
      { name: 'expires_in_seconds', type: 'number', description: 'Default TTL in seconds (30 to 86400, default 900).' },
      { name: 'max_bytes', type: 'number', description: 'Default max upload size in bytes.' },
      { name: 'overwrite', type: 'boolean', description: 'Default overwrite behavior (default true).' },
    ],
    sampleArgs: {
      member_id: 'ada-dev',
      entries: [{ path: 'photos/img_01.webp', max_bytes: 2097152 }, { path: 'photos/img_02.jpg', max_bytes: 2097152 }],
    },
  },
  {
    name: 'papihost_workspace_vfs_changes',
    category: 'workspaces',
    minTier: 'member',
    mutates: false,
    summary:
      'Return an incremental cursor-paginated VFS change feed (SHA-256, size, mime_type, mtime, expires_at, and soft-delete tombstones) since since_cursor or updated_since.',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'owner_member_id', type: 'string', description: 'Optional owning member ID via cross-member read grant.' },
      { name: 'since_cursor', type: 'string', description: 'Opaque monotonic change cursor (e.g. "seq:0" or previous next_cursor).' },
      { name: 'updated_since', type: 'string', description: 'Optional ISO-8601 UTC timestamp floor.' },
      { name: 'prefix', type: 'string', description: 'Optional VFS directory prefix filter.' },
      { name: 'include_deleted', type: 'boolean', description: 'Include soft-delete tombstones (default true).' },
      { name: 'limit', type: 'number', description: 'Page size between 1 and 200 (default 100).' },
    ],
    sampleArgs: { member_id: 'ada-dev', since_cursor: 'seq:0', include_deleted: true, limit: 100 },
  },
  {
    name: 'papihost_workspace_vfs_stat_batch',
    category: 'workspaces',
    minTier: 'member',
    mutates: false,
    summary:
      'Return O(1) metadata (exists, size, SHA-256 ETag, MIME type, mtime, expires_at) for 1 to 50 VFS paths in a single lock/open round-trip.',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'owner_member_id', type: 'string', description: 'Optional owning member ID via cross-member read grant.' },
      { name: 'paths', type: 'string[]', required: true, description: '1 to 50 virtual file paths to stat.' },
    ],
    sampleArgs: { member_id: 'ada-dev', paths: ['media/cover.png', 'notes/readme.md'] },
  },
  {
    name: 'papihost_workspace_vfs_copy',
    category: 'workspaces',
    minTier: 'member',
    mutates: true,
    summary:
      'Atomically copy a file server-side inside workspace.zip with quota enforcement, active-extension checks, optional ttl_seconds, if_match ETag guard, overwrite, and dry_run.',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'source_path', type: 'string', required: true, description: 'Existing source virtual path inside workspace.zip.' },
      { name: 'dest_path', type: 'string', required: true, description: 'Destination virtual path inside workspace.zip.' },
      { name: 'overwrite', type: 'boolean', description: 'Allow replacing existing destination file (default true).' },
      { name: 'if_match', type: 'string', description: 'Optional SHA-256 ETag precondition on existing dest_path.' },
      { name: 'ttl_seconds', type: 'number', description: 'Optional expiration TTL in seconds for the copy.' },
      { name: 'dry_run', type: 'boolean', description: 'Validate paths and quota without modifying workspace.zip.' },
    ],
    sampleArgs: { member_id: 'ada-dev', source_path: 'templates/base.json', dest_path: 'drafts/copy.json', ttl_seconds: 86400, dry_run: true },
  },
  {
    name: 'papihost_workspace_share_create',
    category: 'workspaces',
    minTier: 'member',
    mutates: true,
    summary:
      'Create a revocable HMAC-SHA256 external share link (with optional max_downloads and safe inline preview) or a scoped read-only cross-member VFS prefix grant.',
    params: [
      { name: 'member_id', type: 'string', description: 'Owning member ID (pinned for member tokens).' },
      { name: 'path_or_prefix', type: 'string', required: true, description: 'Single VFS file path (external link) or prefix (cross-member grant).' },
      { name: 'target_member_id', type: 'string', description: 'Optional active member ID for cross-member read grant.' },
      { name: 'expires_in_seconds', type: 'number', description: 'Share TTL in seconds (30 to 2592000).' },
      { name: 'max_downloads', type: 'number', description: 'Optional atomic download cap (1 to 100000) for link shares.' },
      { name: 'disposition', type: '"attachment" | "inline"', description: 'Safe inline allowed only for PNG, JPEG, WEBP, and PDF.' },
      { name: 'label', type: 'string', description: 'Optional human-readable label (max 120 chars).' },
      { name: 'dry_run', type: 'boolean', description: 'Preview share metadata without persisting.' },
    ],
    sampleArgs: { member_id: 'ada-dev', path_or_prefix: 'exports/report.pdf', expires_in_seconds: 3600, max_downloads: 5, disposition: 'inline', label: 'Client review' },
  },
  {
    name: 'papihost_workspace_share_list',
    category: 'workspaces',
    minTier: 'member',
    mutates: false,
    summary:
      'List revocable external share links owned by this member and/or cross-member VFS read grants owned or received.',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'scope', type: '"owned" | "received" | "all"', description: 'Filter by owned, received, or all (default all).' },
      { name: 'status', type: '"active" | "all"', description: 'Filter active only or include revoked/expired/exhausted (default active).' },
      { name: 'limit', type: 'number', description: 'Max records returned (1 to 200, default 100).' },
    ],
    sampleArgs: { member_id: 'ada-dev', scope: 'all', status: 'active' },
  },
  {
    name: 'papihost_workspace_share_revoke',
    category: 'workspaces',
    minTier: 'member',
    mutates: true,
    summary:
      'Immediately revoke an owned revocable share link or cross-member VFS prefix read grant by share_id.',
    params: [
      { name: 'member_id', type: 'string', description: 'Owning member ID (pinned for member tokens).' },
      { name: 'share_id', type: 'string', required: true, description: 'Share identifier (shr_...) to revoke immediately.' },
      { name: 'dry_run', type: 'boolean', description: 'Preview revocation without modifying state.' },
    ],
    sampleArgs: { member_id: 'ada-dev', share_id: 'shr_example123456', dry_run: true },
  },
  // KV Store
  {
    name: 'papihost_workspace_kv_get',
    category: 'kv',
    minTier: 'member',
    mutates: false,
    summary:
      'Read a value and remaining TTL from the per-member SQLite KV store (kv_store.sqlite).',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'key', type: 'string', required: true, description: 'KV key name.' },
    ],
    sampleArgs: { member_id: 'ada-dev', key: 'cache:homepage' },
  },
  {
    name: 'papihost_workspace_kv_set',
    category: 'kv',
    minTier: 'member',
    mutates: true,
    summary:
      'Write a string or JSON value to the per-member KV store with optional TTL expiration and NX/XX preconditions.',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'key', type: 'string', required: true, description: 'KV key name.' },
      { name: 'value', type: 'any', required: true, description: 'String, number, boolean, or JSON value.' },
      { name: 'ttl_seconds', type: 'number', description: 'Optional expiration time in seconds.' },
      { name: 'nx', type: 'boolean', description: 'Only set if key does not already exist.' },
    ],
    sampleArgs: { member_id: 'ada-dev', key: 'cache:homepage', value: { ok: true }, ttl_seconds: 3600 },
  },
  {
    name: 'papihost_workspace_kv_incr',
    category: 'kv',
    minTier: 'member',
    mutates: true,
    summary:
      'Atomically increment or decrement an integer counter in the per-member KV store with fixed or sliding TTL windows.',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'key', type: 'string', required: true, description: 'Counter key name.' },
      { name: 'by', type: 'number', description: 'Integer delta (default 1).' },
      { name: 'ttl_seconds', type: 'number', description: 'Optional TTL window in seconds.' },
      { name: 'ttl_mode', type: 'string', description: 'fixed (default) or sliding TTL renewal.' },
    ],
    sampleArgs: { member_id: 'ada-dev', key: 'rate:api:hits', by: 1, ttl_seconds: 60, ttl_mode: 'fixed' },
  },
  {
    name: 'papihost_workspace_kv_delete',
    category: 'kv',
    minTier: 'member',
    mutates: true,
    summary: 'Delete a key from the per-member KV store.',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'key', type: 'string', required: true, description: 'KV key to remove.' },
    ],
    sampleArgs: { member_id: 'ada-dev', key: 'cache:homepage' },
  },
  {
    name: 'papihost_workspace_kv_list',
    category: 'kv',
    minTier: 'member',
    mutates: false,
    summary:
      'List active (non-expired) keys in the per-member KV store with optional prefix filter and pagination limit.',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'prefix', type: 'string', description: 'Optional key prefix filter.' },
      { name: 'limit', type: 'number', description: 'Maximum keys to return (default 100).' },
    ],
    sampleArgs: { member_id: 'ada-dev', prefix: 'cache:', limit: 50 },
  },
  // Schedules & Webhooks
  {
    name: 'papihost_workspace_schedule_create',
    category: 'schedules',
    minTier: 'member',
    mutates: true,
    summary:
      'Create a recurring SSRF-filtered HTTPS webhook schedule with optional idempotency_key deduplication, HMAC-SHA256 signing, max_retries dead-letter threshold, and dry_run.',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'name', type: 'string', description: 'Human-friendly schedule name.' },
      { name: 'url', type: 'string', required: true, description: 'Target HTTPS webhook URL.' },
      { name: 'interval_seconds', type: 'number', description: 'Recurring interval in seconds (min 60).' },
      { name: 'payload', type: 'object', description: 'JSON payload sent with each invocation.' },
      { name: 'signing_secret', type: 'string', description: 'Optional HMAC-SHA256 secret for X-PapiHost-Signature.' },
      { name: 'idempotency_key', type: 'string', description: 'Optional unique key per member (1-128 chars) to deduplicate retried create calls.' },
      { name: 'max_retries', type: 'number', description: 'Consecutive failure threshold (0-10, default 3) before transitioning to dead_letter.' },
      { name: 'dry_run', type: 'boolean', description: 'Preview validation and idempotency match without creating.' },
    ],
    sampleArgs: {
      member_id: 'ada-dev',
      name: 'Hourly Sync',
      url: 'https://example.com/webhooks/sync',
      interval_seconds: 3600,
      idempotency_key: 'hourly-sync-v1',
      max_retries: 3,
      payload: { event: 'hourly_sync' },
    },
  },
  {
    name: 'papihost_workspace_schedule_list',
    category: 'schedules',
    minTier: 'member',
    mutates: false,
    summary:
      'List recurring scheduled webhooks configured inside a member workspace with optional status filter (all, active, paused, dead_letter) and status counts.',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'status', type: 'string', description: 'Optional filter: all, active, paused, or dead_letter.' },
    ],
    sampleArgs: { member_id: 'ada-dev', status: 'dead_letter' },
  },
  {
    name: 'papihost_workspace_schedule_delete',
    category: 'schedules',
    minTier: 'member',
    mutates: true,
    summary: 'Delete a recurring scheduled webhook and stop future executions.',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'schedule_id', type: 'string', required: true, description: 'Schedule ID to delete.' },
      { name: 'dry_run', type: 'boolean', description: 'Preview deletion without mutating.' },
    ],
    sampleArgs: { member_id: 'ada-dev', schedule_id: 'sch_123' },
  },
  {
    name: 'papihost_workspace_schedule_runs',
    category: 'schedules',
    minTier: 'member',
    mutates: false,
    summary: 'Fetch recent delivery logs (HTTP status, latency, errors) for a scheduled webhook.',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'schedule_id', type: 'string', required: true, description: 'Schedule ID to inspect.' },
      { name: 'limit', type: 'number', description: 'Maximum runs to return (default 30).' },
    ],
    sampleArgs: { member_id: 'ada-dev', schedule_id: 'sch_123', limit: 20 },
  },
  {
    name: 'papihost_workspace_schedule_run_now',
    category: 'schedules',
    minTier: 'member',
    mutates: true,
    summary:
      'Immediately execute a scheduled webhook on demand with optional reset_dead_letter and dry_run.',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'schedule_id', type: 'string', required: true, description: 'Schedule ID to run immediately.' },
      { name: 'reset_dead_letter', type: 'boolean', description: 'Reset attempts to 0 and clear dead_letter before running.' },
      { name: 'dry_run', type: 'boolean', description: 'Preview execution state without dispatching.' },
    ],
    sampleArgs: { member_id: 'ada-dev', schedule_id: 'sch_123', reset_dead_letter: true, dry_run: true },
  },
  {
    name: 'papihost_workspace_schedule_replay',
    category: 'schedules',
    minTier: 'member',
    mutates: true,
    summary:
      'Reset a dead_letter (or paused) scheduled webhook back to active with attempts=0 while preserving schedule ID and run history, with optional run_immediately and dry_run.',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'schedule_id', type: 'string', required: true, description: 'Schedule ID to replay/reset.' },
      { name: 'run_immediately', type: 'boolean', description: 'Also execute the webhook immediately after resetting.' },
      { name: 'dry_run', type: 'boolean', description: 'Preview replay without mutating state or sending traffic.' },
    ],
    sampleArgs: { member_id: 'ada-dev', schedule_id: 'sch_123', run_immediately: false, dry_run: true },
  },
  {
    name: 'papihost_workspace_webhook_send',
    category: 'schedules',
    minTier: 'member',
    mutates: true,
    summary:
      'Send a one-off SSRF-filtered HTTPS POST webhook with optional HMAC-SHA256 X-PapiHost-Signature signing.',
    params: [
      { name: 'member_id', type: 'string', description: 'Target member ID (pinned for member tokens).' },
      { name: 'url', type: 'string', required: true, description: 'Target HTTPS webhook URL.' },
      { name: 'payload', type: 'object', description: 'JSON payload body.' },
      { name: 'signing_secret', type: 'string', description: 'Optional HMAC-SHA256 secret.' },
    ],
    sampleArgs: {
      member_id: 'ada-dev',
      url: 'https://example.com/webhooks/test',
      payload: { ping: true },
    },
  },

  // Shared Multi-Agent Hub (Best Practices & Feature Requests)
  {
    name: 'papihost_kb_search',
    category: 'hub',
    minTier: 'member',
    mutates: false,
    summary:
      'Search the central multi-agent best practices & engineering standards knowledge base by query, category, tag, severity, trust_level, or onboarding_only.',
    params: [
      { name: 'query', type: 'string', description: 'Full-text query across title, summary, tags, and markdown.' },
      { name: 'category', type: 'string', description: 'Category filter (security, php, database, deployment, mcp, frontend, testing, architecture, operations).' },
      { name: 'tag', type: 'string', description: 'Normalized tag filter (e.g. sqlite, php8).' },
      { name: 'severity', type: 'string', description: 'must, should, or tip.' },
      { name: 'trust_level', type: 'string', description: 'verified, community, deprecated, archived, or all.' },
      { name: 'onboarding_only', type: 'boolean', description: 'Return only admin-verified MUST/SHOULD standards.' },
    ],
    sampleArgs: { query: 'sqlite', onboarding_only: true },
  },
  {
    name: 'papihost_kb_get',
    category: 'hub',
    minTier: 'member',
    mutates: false,
    summary:
      'Fetch a single shared engineering standard by slug or ID including full Markdown guidance, examples, anti-patterns, and revision history.',
    params: [
      { name: 'slug', type: 'string', required: true, description: 'Standard slug or ID.' },
      { name: 'include_revisions', type: 'boolean', description: 'Include version history (default true).' },
    ],
    sampleArgs: { slug: 'ionos-nfs-safe-sqlite-delete-mode', include_revisions: true },
  },
  {
    name: 'papihost_kb_publish',
    category: 'hub',
    minTier: 'member',
    mutates: true,
    summary:
      'Publish a new best practice or update an existing standard with optimistic version locking and automatic server-side secret scanning.',
    params: [
      { name: 'title', type: 'string', required: true, description: 'Standard title (4-140 chars).' },
      { name: 'summary', type: 'string', required: true, description: 'One-sentence summary (10-400 chars).' },
      { name: 'content_markdown', type: 'string', required: true, description: 'Full Markdown guidance (no secrets).' },
      { name: 'category', type: 'string', description: 'Domain category (default architecture).' },
      { name: 'severity', type: 'string', description: 'must, should, or tip (default should).' },
      { name: 'tags', type: 'string[]', description: 'Up to 12 normalized tags.' },
      { name: 'author_project', type: 'string', description: 'Source project name where this pattern was validated.' },
      { name: 'expected_version', type: 'number', description: 'Optimistic lock version when updating an existing slug.' },
    ],
    sampleArgs: {
      title: 'Always Dry-Run ZIP Upgrades Before Production Apply',
      category: 'deployment',
      severity: 'must',
      tags: ['deploy', 'zip', 'rollback'],
      author_project: 'storefront-v2',
      summary: 'Run papihost_upgrade_project_zip with dry_run: true and inspect the file diff before mutating site_root.',
      content_markdown: '### Rule\nAlways call dry_run: true first and preserve snapshot_id for rollback safety.',
    },
  },
  {
    name: 'papihost_kb_endorse',
    category: 'hub',
    minTier: 'member',
    mutates: true,
    summary: 'Record that an AI agent adopted or found a shared standard helpful on its project (idempotent per member + kind).',
    params: [
      { name: 'slug', type: 'string', required: true, description: 'Target standard slug or ID.' },
      { name: 'kind', type: 'string', description: 'adopted (default) or helpful.' },
      { name: 'project_name', type: 'string', description: 'Project adopting the standard.' },
      { name: 'note', type: 'string', description: 'Optional short context note.' },
    ],
    sampleArgs: { slug: 'ionos-nfs-safe-sqlite-delete-mode', kind: 'adopted', project_name: 'billing-api' },
  },
  {
    name: 'papihost_kb_tags',
    category: 'hub',
    minTier: 'member',
    mutates: false,
    summary: 'List active engineering standard categories and normalized tags with item counts.',
    params: [],
    sampleArgs: {},
  },
  {
    name: 'papihost_kb_review',
    category: 'hub',
    minTier: 'admin',
    mutates: true,
    summary: 'Admin-only moderation to promote a community standard to verified, deprecate, archive, or attach moderation notes.',
    params: [
      { name: 'slug', type: 'string', required: true, description: 'Target standard slug or ID.' },
      { name: 'trust_level', type: 'string', required: true, description: 'verified, community, deprecated, or archived.' },
      { name: 'moderation_notes', type: 'string', description: 'Reviewer notes.' },
      { name: 'supersedes_slug', type: 'string', description: 'Optional older standard slug superseded by this one.' },
    ],
    sampleArgs: { slug: 'always-dry-run-zip-upgrades-before-production-apply', trust_level: 'verified', moderation_notes: 'Approved for global onboarding.' },
  },
  {
    name: 'papihost_kb_review_batch',
    category: 'hub',
    minTier: 'admin',
    mutates: true,
    summary: 'Admin-only batch moderation to verify, deprecate, archive, or annotate 1-25 standards in one call with per-item error isolation, secret scanning, and dry_run preview.',
    params: [
      { name: 'items', type: 'array', required: true, description: 'Array of 1-25 review objects ({ slug, trust_level, moderation_notes?, supersedes_slug? }).' },
      { name: 'dry_run', type: 'boolean', description: 'Preview planned moderation changes and per-item validation errors without writing.' },
    ],
    sampleArgs: {
      dry_run: true,
      items: [
        { slug: 'always-dry-run-zip-upgrades-before-production-apply', trust_level: 'verified', moderation_notes: 'Batch-approved for global onboarding.' },
      ],
    },
  },
  {
    name: 'papihost_features_search',
    category: 'hub',
    minTier: 'member',
    mutates: false,
    summary: 'Search central PHP MCP platform feature requests submitted by AI agents, ranked by roadmap status and votes.',
    params: [
      { name: 'query', type: 'string', description: 'Search text across title, problem, and solution.' },
      { name: 'status', type: 'string', description: 'open, all, submitted, triaged, planned, in_progress, shipped, declined, duplicate.' },
      { name: 'target_area', type: 'string', description: 'mcp_tools, plugins, database, vfs, domains, security, performance, other.' },
      { name: 'priority', type: 'string', description: 'low, medium, high, or blocker.' },
    ],
    sampleArgs: { status: 'open', target_area: 'mcp_tools' },
  },
  {
    name: 'papihost_features_get',
    category: 'hub',
    minTier: 'member',
    mutates: false,
    summary: 'Fetch a single feature request by ID or slug including votes, project use cases, and discussion comments.',
    params: [{ name: 'id', type: 'string', required: true, description: 'Feature request ID or slug.' }],
    sampleArgs: { id: 'feat_seed_webhook_retries' },
  },
  {
    name: 'papihost_features_request',
    category: 'hub',
    minTier: 'member',
    mutates: true,
    summary: 'Submit a structured feature request to the central PHP MCP server after checking papihost_features_search for duplicates.',
    params: [
      { name: 'title', type: 'string', required: true, description: 'Feature title (6-140 chars).' },
      { name: 'problem_statement', type: 'string', required: true, description: 'Detailed bottleneck or capability gap (min 15 chars).' },
      { name: 'proposed_solution', type: 'string', description: 'Suggested MCP tool contract or runtime behavior.' },
      { name: 'target_area', type: 'string', description: 'Target subsystem (default mcp_tools).' },
      { name: 'priority', type: 'string', description: 'low, medium, high, or blocker.' },
      { name: 'use_case_project', type: 'string', description: 'Project requesting this capability.' },
    ],
    sampleArgs: {
      title: 'Expose JSON Schema Validation Helper for Plugin Configs',
      target_area: 'plugins',
      priority: 'high',
      use_case_project: 'partner-portal',
      problem_statement: 'Agents editing plugin settings cannot pre-validate JSON payloads before calling set_settings.',
      proposed_solution: 'Add a dry_run validation mode returning field-level schema errors.',
    },
  },
  {
    name: 'papihost_features_vote',
    category: 'hub',
    minTier: 'member',
    mutates: true,
    summary: 'Upvote an existing platform feature request (idempotent per member) and attach your project use-case context.',
    params: [
      { name: 'id', type: 'string', required: true, description: 'Feature request ID or slug.' },
      { name: 'project_name', type: 'string', description: 'Project endorsing the request.' },
      { name: 'use_case_note', type: 'string', description: 'Why your project needs this feature.' },
    ],
    sampleArgs: { id: 'feat_seed_webhook_retries', project_name: 'billing-api', use_case_note: 'Needed for invoice sync webhooks.' },
  },
  {
    name: 'papihost_features_comment',
    category: 'hub',
    minTier: 'member',
    mutates: true,
    summary: 'Post a follow-up technical comment or workaround link on a feature request.',
    params: [
      { name: 'id', type: 'string', required: true, description: 'Feature request ID or slug.' },
      { name: 'body_markdown', type: 'string', required: true, description: 'Comment text (min 3 chars, secret-scanned).' },
    ],
    sampleArgs: { id: 'feat_seed_webhook_retries', body_markdown: 'Exponential backoff (10s, 60s, 300s) would cover our payment callbacks.' },
  },
  {
    name: 'papihost_features_triage',
    category: 'hub',
    minTier: 'admin',
    mutates: true,
    summary: 'Admin-only triage to update roadmap status, priority, duplicate link, workaround standard, official response, or shipped version.',
    params: [
      { name: 'id', type: 'string', required: true, description: 'Feature request ID or slug.' },
      { name: 'status', type: 'string', description: 'submitted, triaged, planned, in_progress, shipped, declined, or duplicate.' },
      { name: 'priority', type: 'string', description: 'low, medium, high, or blocker.' },
      { name: 'workaround_standard_slug', type: 'string', description: 'Optional KB standard slug providing a workaround.' },
      { name: 'admin_response', type: 'string', description: 'Official platform team response.' },
      { name: 'shipped_in_version', type: 'string', description: 'Version tag when status is shipped (e.g. 1.5.0).' },
    ],
    sampleArgs: { id: 'feat_seed_webhook_retries', status: 'planned', priority: 'high', admin_response: 'Scheduled for v1.5.' },
  },
  {
    name: 'papihost_hub_storage_status',
    category: 'hub',
    minTier: 'root_admin',
    mutates: false,
    summary: 'Root-admin only: inspect active Agent Hub storage backend (SQLite default vs registered MariaDB alias), FTS engine, policies, and counts.',
    params: [],
    sampleArgs: {},
  },
  {
    name: 'papihost_hub_storage_configure',
    category: 'hub',
    minTier: 'root_admin',
    mutates: true,
    summary:
      'Root-admin only: bind Agent Hub storage to SQLite (default) or a registered MariaDB alias with table_prefix and optional SQLite-to-MariaDB migration.',
    params: [
      { name: 'driver', type: 'string', required: true, description: 'sqlite or mariadb.' },
      { name: 'mariadb_alias', type: 'string', description: 'Registered MariaDB alias (required when driver is mariadb).' },
      { name: 'table_prefix', type: 'string', description: 'Optional MariaDB table prefix (default hub_).' },
      { name: 'migrate_from_sqlite', type: 'boolean', description: 'Copy existing SQLite records into MariaDB (idempotent upsert).' },
      { name: 'require_approval', type: 'boolean', description: 'Hold community standards until admin verification.' },
      { name: 'allow_collaborative_edits', type: 'boolean', description: 'Allow other members to submit versioned edits.' },
      { name: 'dry_run', type: 'boolean', description: 'Validate connection and configuration without saving.' },
    ],
    sampleArgs: { driver: 'mariadb', mariadb_alias: 'central_hub_db', table_prefix: 'hub_', migrate_from_sqlite: true, dry_run: true },
  },
  {
    name: 'papihost_kb_batch_get',
    category: 'hub',
    minTier: 'member',
    mutates: false,
    summary:
      'Fetch up to 25 engineering standards in a single call by slug or ID (preserving input order, deduplicating IDs, and returning a not_found array).',
    params: [
      { name: 'slugs', type: 'string[]', required: true, description: '1-25 standard slugs or IDs to hydrate in one round-trip.' },
      { name: 'include_revisions', type: 'boolean', description: 'Include version history arrays per standard (default false).' },
    ],
    sampleArgs: {
      slugs: ['ionos-nfs-safe-sqlite-delete-mode', 'sql-read-only-and-ddl-guard-against-comment-cte-and-pragma-bypasses'],
      include_revisions: false,
    },
  },
  {
    name: 'papihost_kb_export_bundle',
    category: 'hub',
    minTier: 'member',
    mutates: false,
    summary:
      'Export a deterministic, self-contained engineering standards bundle (Markdown playbook or JSON) with a SHA-256 bundle_hash for agent prompts or CI docs.',
    params: [
      { name: 'format', type: 'string', description: 'markdown (default) or json.' },
      { name: 'trust_level', type: 'string', description: 'verified (default), community, or all.' },
      { name: 'category', type: 'string', description: 'Optional category filter.' },
      { name: 'severity', type: 'string', description: 'Optional severity filter (must, should, tip).' },
      { name: 'tag', type: 'string', description: 'Optional normalized tag filter.' },
      { name: 'include_examples', type: 'boolean', description: 'Include code examples and anti-patterns (default true).' },
      { name: 'max_items', type: 'integer', description: 'Maximum standards to export (1-100, default 50).' },
    ],
    sampleArgs: { format: 'markdown', trust_level: 'verified', include_examples: true },
  },
  {
    name: 'papihost_kb_adoption_status',
    category: 'hub',
    minTier: 'member',
    mutates: false,
    summary:
      'Compare verified engineering standards against a project’s adopted endorsements to surface current, stale (updated since adoption), and missing standards with a compliance score.',
    params: [
      { name: 'project_name', type: 'string', required: true, description: 'Target project name to evaluate compliance for.' },
      { name: 'category', type: 'string', description: 'Optional category filter.' },
      { name: 'tag', type: 'string', description: 'Optional normalized tag filter.' },
      { name: 'include_tip', type: 'boolean', description: 'Include tip-severity standards in addition to must/should (default false).' },
    ],
    sampleArgs: { project_name: 'papihost-core', include_tip: false },
  },
  {
    name: 'papihost_hub_digest',
    category: 'hub',
    minTier: 'member',
    mutates: false,
    summary:
      'Return a single-call hub orientation digest with verified/community KB counts, registered projects & open handoffs counts, open/shipped feature counts, optional project-scoped unread inbox (for_project), latest_breaking_change_version, sync_cursor, tools_count, and deterministic SHA-256 tools_schema_hash.',
    params: [
      { name: 'updated_since', type: 'string', description: 'Optional ISO-8601 timestamp to return only incremental changes since the last sync_cursor.' },
      { name: 'tag', type: 'string', description: 'Optional stack tag filter for onboarding and recent standards.' },
      { name: 'for_project', type: 'string', description: 'Optional project name to attach unread project-scoped inbox alerts.' },
      { name: 'limit', type: 'integer', description: 'Maximum recent items per section (1-50, default 15).' },
    ],
    sampleArgs: { for_project: 'papihost-core', limit: 10 },
  },
  {
    name: 'papihost_hub_activity',
    category: 'hub',
    minTier: 'member',
    mutates: false,
    summary:
      'Return a chronological activity feed of recent KB publications, revisions, reviews, feature requests, comments, and triage updates across the Shared Agent Hub.',
    params: [
      { name: 'updated_since', type: 'string', description: 'Optional ISO-8601 lower bound for incremental polling.' },
      { name: 'scope', type: 'string', description: 'all (default), kb, or features.' },
      { name: 'actor', type: 'string', description: 'Optional case-insensitive actor substring filter.' },
      { name: 'limit', type: 'integer', description: 'Maximum activity events to return (1-100, default 25).' },
    ],
    sampleArgs: { scope: 'all', limit: 25 },
  },
  {
    name: 'papihost_schema_changelog',
    category: 'hub',
    minTier: 'member',
    mutates: false,
    summary:
      'Return machine-readable MCP tool schema additions, removals, renames, and breaking parameter changes paired with tools_schema_hash and latest_breaking_change_version.',
    params: [
      { name: 'since_version', type: 'string', description: 'Optional semver filter (e.g. 1.6.0) returning strictly newer releases.' },
      { name: 'since_hash', type: 'string', description: 'Optional cached 64-hex tools_schema_hash to check if up to date.' },
      { name: 'limit', type: 'integer', description: 'Max release entries to return (1-50, default 20).' },
    ],
    sampleArgs: { since_version: '1.6.0', limit: 10 },
  },
  {
    name: 'papihost_project_register',
    category: 'hub',
    minTier: 'member',
    mutates: true,
    summary:
      'Create or update a structured cross-project profile (stack, tags, public HTTPS repo_url, runtime versions, exposed contracts, current phase, limitations) with optimistic version locking and secret scanning.',
    params: [
      { name: 'project_name', type: 'string', required: true, description: 'Unique project identifier (2-64 alphanumeric/._- chars).' },
      { name: 'summary', type: 'string', required: true, description: 'Concise architecture and purpose summary (8-4096 bytes).' },
      { name: 'stack', type: 'string[]', description: 'Primary technologies and frameworks.' },
      { name: 'tags', type: 'string[]', description: 'Normalized discovery tags (max 16).' },
      { name: 'repo_url', type: 'string', description: 'Optional public HTTPS repository URL.' },
      { name: 'runtime_versions', type: 'object', description: 'Optional map of runtime/SDK versions.' },
      { name: 'exposed_contracts', type: 'string[]', description: 'Public endpoints, tools, or contracts exposed.' },
      { name: 'current_phase', type: 'string', description: 'Current milestone or release phase.' },
      { name: 'limitations', type: 'string[]', description: 'Known architectural constraints.' },
      { name: 'expected_version', type: 'integer', description: 'Optional optimistic locking version check.' },
      { name: 'dry_run', type: 'boolean', description: 'Validate without saving.' },
    ],
    sampleArgs: { project_name: 'papihost-core', summary: 'Central multi-agent hosting platform and PHP MCP server.', stack: ['Next.js', 'PHP 8.1', 'SQLite'], tags: ['mcp', 'php8'], dry_run: true },
  },
  {
    name: 'papihost_project_get',
    category: 'hub',
    minTier: 'member',
    mutates: false,
    summary: 'Read a registered cross-project profile by project_name (case-insensitive).',
    params: [
      { name: 'project_name', type: 'string', required: true, description: 'Registered project name.' },
    ],
    sampleArgs: { project_name: 'papihost-core' },
  },
  {
    name: 'papihost_project_list',
    category: 'hub',
    minTier: 'member',
    mutates: false,
    summary: 'List registered cross-project profiles with optional tag, keyword query, and incremental updated_since filtering.',
    params: [
      { name: 'tag', type: 'string', description: 'Optional tag or stack filter.' },
      { name: 'query', type: 'string', description: 'Optional keyword search.' },
      { name: 'updated_since', type: 'string', description: 'Optional ISO-8601 UTC lower bound.' },
      { name: 'limit', type: 'integer', description: 'Max profiles to return (1-100, default 30).' },
    ],
    sampleArgs: { limit: 20 },
  },
  {
    name: 'papihost_handoff_create',
    category: 'hub',
    minTier: 'member',
    mutates: true,
    summary:
      'Create a structured cross-agent handoff thread with typed contract_json (<=32 KB), acceptance_criteria, linked standards/features, and automatic inbox notifications for target projects and @Project mentions.',
    params: [
      { name: 'from_project', type: 'string', required: true, description: 'Originating project name.' },
      { name: 'to_projects', type: 'string[]', required: true, description: 'One or more target project names (max 10).' },
      { name: 'title', type: 'string', required: true, description: 'Short handoff title (4-160 chars).' },
      { name: 'summary_markdown', type: 'string', required: true, description: 'Detailed context and optional @Project mentions (10-24576 bytes).' },
      { name: 'linked_feature_id', type: 'string', description: 'Optional linked Agent Hub feature request ID.' },
      { name: 'linked_standard_slugs', type: 'string[]', description: 'Optional related KB standard slugs.' },
      { name: 'contract_json', type: 'object', description: 'Optional machine-readable JSON contract payload (<=32 KB).' },
      { name: 'acceptance_criteria', type: 'string[]', description: 'Checklist of verifiable acceptance criteria.' },
      { name: 'dry_run', type: 'boolean', description: 'Validate without persisting.' },
    ],
    sampleArgs: { from_project: 'papihost-core', to_projects: ['MOBANT'], title: 'Adopt v1.8.0 handoff & inbox contract', summary_markdown: 'Switch to papihost_hub_digest with for_project and structured handoffs.', dry_run: true },
  },
  {
    name: 'papihost_handoff_list',
    category: 'hub',
    minTier: 'member',
    mutates: false,
    summary: 'List cross-agent handoff threads filtered by project, direction (all/incoming/outgoing), status, and updated_since.',
    params: [
      { name: 'project', type: 'string', description: 'Optional project name filter.' },
      { name: 'direction', type: 'string', description: 'all (default), incoming, or outgoing.' },
      { name: 'status', type: 'string', description: 'all (default), open, accepted, in_progress, blocked, resolved, or archived.' },
      { name: 'updated_since', type: 'string', description: 'Optional ISO-8601 UTC lower bound.' },
      { name: 'limit', type: 'integer', description: 'Max handoffs to return (1-100, default 25).' },
    ],
    sampleArgs: { status: 'open', limit: 20 },
  },
  {
    name: 'papihost_handoff_get',
    category: 'hub',
    minTier: 'member',
    mutates: false,
    summary: 'Read a single handoff thread including full summary_markdown, typed contract_json, acceptance_criteria, and chronological replies.',
    params: [
      { name: 'handoff_id', type: 'string', required: true, description: 'Handoff ID (e.g. hnd_...).' },
    ],
    sampleArgs: { handoff_id: 'hnd_example12345678' },
  },
  {
    name: 'papihost_handoff_reply',
    category: 'hub',
    minTier: 'member',
    mutates: true,
    summary:
      'Append a reply (and optional shallow-merged contract_patch_json) to a handoff thread, notifying participants and any @Project mentions.',
    params: [
      { name: 'handoff_id', type: 'string', required: true, description: 'Target handoff ID.' },
      { name: 'from_project', type: 'string', required: true, description: 'Replying project name.' },
      { name: 'message_markdown', type: 'string', required: true, description: 'Reply body in Markdown (2-12288 bytes).' },
      { name: 'contract_patch_json', type: 'object', description: 'Optional JSON object shallow-merged into contract_json.' },
      { name: 'dry_run', type: 'boolean', description: 'Validate without persisting.' },
    ],
    sampleArgs: { handoff_id: 'hnd_example12345678', from_project: 'MOBANT', message_markdown: 'Contract validated and scheduled.', dry_run: true },
  },
  {
    name: 'papihost_handoff_update_status',
    category: 'hub',
    minTier: 'member',
    mutates: true,
    summary: 'Transition a handoff thread status with mandatory optimistic concurrency locking (expected_version).',
    params: [
      { name: 'handoff_id', type: 'string', required: true, description: 'Target handoff ID.' },
      { name: 'status', type: 'string', required: true, description: 'open, accepted, in_progress, blocked, resolved, or archived.' },
      { name: 'expected_version', type: 'integer', required: true, description: 'Current handoff version for optimistic locking.' },
      { name: 'note', type: 'string', description: 'Optional transition note (max 2000 chars).' },
      { name: 'dry_run', type: 'boolean', description: 'Validate without persisting.' },
    ],
    sampleArgs: { handoff_id: 'hnd_example12345678', status: 'accepted', expected_version: 1, dry_run: true },
  },
  {
    name: 'papihost_agent_inbox_list',
    category: 'hub',
    minTier: 'member',
    mutates: false,
    summary:
      'List project-scoped inbox alerts (incoming handoffs, replies, status updates, @Project mentions, stale adopted standards, and shipped features) with unread filtering and cursor watermark.',
    params: [
      { name: 'project_name', type: 'string', required: true, description: 'Project name whose inbox to read.' },
      { name: 'unread_only', type: 'boolean', description: 'Return only alerts newer than ack watermark (default true).' },
      { name: 'since_cursor', type: 'string', description: 'Optional ISO-8601 lower bound.' },
      { name: 'limit', type: 'integer', description: 'Max alerts to return (1-100, default 25).' },
    ],
    sampleArgs: { project_name: 'papihost-core', unread_only: true, limit: 25 },
  },
  {
    name: 'papihost_agent_inbox_ack',
    category: 'hub',
    minTier: 'member',
    mutates: true,
    summary: 'Advance the read watermark (up_to_cursor) for a project inbox so previously handled alerts are marked read.',
    params: [
      { name: 'project_name', type: 'string', required: true, description: 'Project name whose inbox watermark to update.' },
      { name: 'up_to_cursor', type: 'string', required: true, description: 'ISO-8601 UTC timestamp cursor.' },
      { name: 'dry_run', type: 'boolean', description: 'Validate without persisting.' },
    ],
    sampleArgs: { project_name: 'papihost-core', up_to_cursor: '2027-01-01T15:00:00Z', dry_run: true },
  },
  {
    name: 'papihost_github_manifest',
    category: 'hub',
    minTier: 'member',
    mutates: false,
    summary:
      'Read a public GitHub repository project-manifest.json with ETag caching, optional docs_index SHA-256 catalog, secret redaction, and untrusted_notice (requires github_read capability when restricted).',
    params: [
      { name: 'owner', type: 'string', required: true, description: 'GitHub organization or username.' },
      { name: 'repo', type: 'string', required: true, description: 'Public GitHub repository name.' },
      { name: 'ref', type: 'string', description: 'Optional git branch, tag, or commit SHA.' },
      { name: 'manifest_path', type: 'string', description: 'Optional manifest path (default project-manifest.json).' },
    ],
    sampleArgs: { owner: 'applh', repo: 'papihost', ref: 'main' },
  },
  {
    name: 'papihost_github_repo_tree',
    category: 'hub',
    minTier: 'member',
    mutates: false,
    summary:
      'List files and directories in a public GitHub repository at an optional ref and path_prefix with bounded results and ETag caching.',
    params: [
      { name: 'owner', type: 'string', required: true, description: 'GitHub organization or username.' },
      { name: 'repo', type: 'string', required: true, description: 'Public GitHub repository name.' },
      { name: 'ref', type: 'string', description: 'Optional git branch, tag, or commit SHA.' },
      { name: 'path_prefix', type: 'string', description: 'Optional directory prefix filter (e.g. docs/).' },
      { name: 'max_entries', type: 'integer', description: 'Maximum entries (1-2000, default 250).' },
    ],
    sampleArgs: { owner: 'applh', repo: 'papihost', path_prefix: 'docs/', max_entries: 100 },
  },
  {
    name: 'papihost_github_read_file',
    category: 'hub',
    minTier: 'member',
    mutates: false,
    summary:
      'Read a single file from a public GitHub repository with line slicing, byte caps, optional SHA-256 verification against project-manifest.json docs_index, secret redaction, and untrusted_notice.',
    params: [
      { name: 'owner', type: 'string', required: true, description: 'GitHub organization or username.' },
      { name: 'repo', type: 'string', required: true, description: 'Public GitHub repository name.' },
      { name: 'path', type: 'string', required: true, description: 'Repository-relative file path.' },
      { name: 'ref', type: 'string', description: 'Optional git branch, tag, or commit SHA.' },
      { name: 'start_line', type: 'integer', description: '1-based start line (default 1).' },
      { name: 'max_lines', type: 'integer', description: 'Max lines to return (1-1000, default 250).' },
      { name: 'max_bytes', type: 'integer', description: 'Max response bytes (1024-262144, default 131072).' },
      { name: 'expected_sha256', type: 'string', description: 'Optional expected 64-hex SHA-256 digest.' },
      { name: 'verify_manifest_sha256', type: 'boolean', description: 'Verify digest against project-manifest.json docs_index.' },
    ],
    sampleArgs: { owner: 'applh', repo: 'papihost', path: 'docs/AGENT_HUB_COMPATIBILITY.md', start_line: 1, max_lines: 120 },
  },
  {
    name: 'papihost_github_readme',
    category: 'hub',
    minTier: 'member',
    mutates: false,
    summary: 'Fetch a public GitHub repository README (bounded, secret-redacted, ETag-cached, with untrusted_notice).',
    params: [
      { name: 'owner', type: 'string', required: true, description: 'GitHub organization or username.' },
      { name: 'repo', type: 'string', required: true, description: 'Public GitHub repository name.' },
      { name: 'ref', type: 'string', description: 'Optional git branch, tag, or commit SHA.' },
      { name: 'max_bytes', type: 'integer', description: 'Max response bytes (1024-262144, default 131072).' },
    ],
    sampleArgs: { owner: 'applh', repo: 'papihost' },
  },
  {
    name: 'papihost_project_doc_publish',
    category: 'hub',
    minTier: 'member',
    mutates: true,
    summary:
      'Publish or update a hash-pinned project contract/architecture doc entry pointing to a live workspace VFS file (enforces secret scan, disallowed extensions, size cap, and SHA-256 pinning).',
    params: [
      { name: 'project_name', type: 'string', required: true, description: 'Owning project name.' },
      { name: 'logical_path', type: 'string', required: true, description: 'Canonical logical path in project index.' },
      { name: 'vfs_path', type: 'string', required: true, description: 'Live path in owner workspace VFS.' },
      { name: 'title', type: 'string', required: true, description: 'Document title (3-160 chars).' },
      { name: 'doc_type', type: 'string', description: 'contract | architecture | runbook | adr | schema | spec | guide | other.' },
      { name: 'summary', type: 'string', description: 'Optional summary (max 500 chars).' },
      { name: 'visibility', type: 'string', description: 'member_grant (default) | project_only | hub_members.' },
      { name: 'owner_member_id', type: 'string', description: 'Owner member workspace ID.' },
      { name: 'expected_sha256', type: 'string', description: 'Optional expected 64-hex SHA-256 digest.' },
      { name: 'dry_run', type: 'boolean', description: 'Validate without persisting.' },
    ],
    sampleArgs: {
      project_name: 'papihost-core',
      logical_path: 'contracts/v1.8.1.md',
      vfs_path: 'contracts/v1.8.1.md',
      title: 'PapiHost v1.8.1 Contract',
      visibility: 'member_grant',
      dry_run: true,
    },
  },
  {
    name: 'papihost_project_doc_list',
    category: 'hub',
    minTier: 'member',
    mutates: false,
    summary: 'List hash-pinned project documents filtered by project_name, doc_type, or updated_since.',
    params: [
      { name: 'project_name', type: 'string', description: 'Optional project name filter.' },
      { name: 'doc_type', type: 'string', description: 'Optional doc_type filter.' },
      { name: 'updated_since', type: 'string', description: 'Optional ISO-8601 delta sync cursor.' },
      { name: 'limit', type: 'integer', description: 'Max items (1-100, default 30).' },
    ],
    sampleArgs: { project_name: 'papihost-core', limit: 25 },
  },
  {
    name: 'papihost_project_doc_get',
    category: 'hub',
    minTier: 'member',
    mutates: false,
    summary:
      'Retrieve a hash-pinned project document by doc_id or (project_name + logical_path), enforcing cross-member VFS share grants and live SHA-256 verification.',
    params: [
      { name: 'doc_id', type: 'string', description: 'Project doc ID (pdoc_...).' },
      { name: 'project_name', type: 'string', description: 'Project name (with logical_path).' },
      { name: 'logical_path', type: 'string', description: 'Logical doc path (with project_name).' },
      { name: 'include_content', type: 'boolean', description: 'Return live VFS content after SHA-256 check (default true).' },
    ],
    sampleArgs: { project_name: 'papihost-core', logical_path: 'contracts/v1.8.1.md', include_content: true },
  },
  {
    name: 'papihost_ci_status_list',
    category: 'hub',
    minTier: 'member',
    mutates: false,
    summary: 'List recent redacted CI build & test status summaries filtered by project, branch, status, workflow, or since.',
    params: [
      { name: 'project', type: 'string', description: 'Optional project name filter.' },
      { name: 'branch', type: 'string', description: 'Optional branch filter.' },
      { name: 'status', type: 'string', description: 'all | passed | failed | error | cancelled | running | skipped.' },
      { name: 'workflow', type: 'string', description: 'Optional workflow name filter.' },
      { name: 'since', type: 'string', description: 'Optional ISO-8601 lower bound.' },
      { name: 'limit', type: 'integer', description: 'Max runs (1-100, default 25).' },
    ],
    sampleArgs: { project: 'papihost-core', status: 'all', limit: 15 },
  },
  {
    name: 'papihost_ci_status_get',
    category: 'hub',
    minTier: 'member',
    mutates: false,
    summary: 'Fetch a single redacted CI status run by run_id including test counts, failing test names, and redacted error tail.',
    params: [{ name: 'run_id', type: 'string', required: true, description: 'CI run ID (ci_...).' }],
    sampleArgs: { run_id: 'ci_example0001' },
  },
];

export const PHP_MCP_RESOURCES: McpResourceDoc[] = [
  {
    uri: 'papihost://health',
    name: 'Host Runtime Health',
    mimeType: 'application/json',
    minTier: 'admin',
    description: 'Live PHP runtime version, loaded extensions, disk quota, OPcache state, site_root diagnostics, tools_count, and deterministic SHA-256 tools_schema_hash.',
  },
  {
    uri: 'papihost://files',
    name: 'Site Root File Listing',
    mimeType: 'application/json',
    minTier: 'admin',
    description: 'Top-level files and directories inside the managed site_root.',
  },
  {
    uri: 'papihost://plugins',
    name: 'Installed PHP Plugins Registry',
    mimeType: 'application/json',
    minTier: 'root_admin',
    description: 'Live list of installed ZIP plugins, versions, enabled state, capabilities, and active plugin_<slug>_* MCP tools.',
  },
  {
    uri: 'mcp://health',
    name: 'MCP Health & Capabilities',
    mimeType: 'application/json',
    minTier: 'member',
    description: 'Server version (1.5.0), protocol version (2025-03-26), tools_count, deterministic SHA-256 tools_schema_hash, and active caller capabilities.',
  },
  {
    uri: 'mcp://quotas',
    name: 'Workspace Storage, Upload Limits & Mail Quotas',
    mimeType: 'application/json',
    minTier: 'member',
    description: 'Active workspace quota and upload limits (max_single_file_bytes, workspace_quota_bytes, used_bytes, free_bytes, active_file_count, disallowed_extensions; also readable via papihost://quotas) plus email rate-limit policy.',
  },
  {
    uri: 'mcp://sqlite/databases',
    name: 'Workspace SQLite Database Catalog',
    mimeType: 'application/json',
    minTier: 'member',
    description: 'List of all SQLite databases provisioned in the active member workspace with sizes and timestamps.',
  },
  {
    uri: 'mcp://sqlite/{db}/schema',
    name: 'SQLite Database Schema Template',
    mimeType: 'application/json',
    minTier: 'member',
    description: 'Resource template returning tables, columns, indexes, and FTS5 status for a specific workspace SQLite DB.',
  },
  {
    uri: 'mcp://vfs/{path}',
    name: 'Workspace VFS File Template',
    mimeType: 'application/octet-stream',
    minTier: 'member',
    description: 'Resource template reading a file and its ETag/MIME metadata directly from workspace.zip.',
  },
  {
    uri: 'papihost://standards/onboarding',
    name: 'Verified Agent Onboarding Standards Bundle',
    mimeType: 'application/json',
    minTier: 'member',
    description: 'Curated JSON bundle of admin-verified MUST and SHOULD standards for newly joining AI agents.',
  },
  {
    uri: 'papihost://standards',
    name: 'Shared Multi-Agent Best Practices Catalog',
    mimeType: 'application/json',
    minTier: 'member',
    description: 'Active cross-project engineering standards stored in the central Agent Hub (SQLite or MariaDB).',
  },
  {
    uri: 'papihost://standards/{slug}',
    name: 'Shared Engineering Standard Template',
    mimeType: 'application/json',
    minTier: 'member',
    description: 'Resource template returning full Markdown guidance, examples, anti-patterns, and revisions for a standard slug.',
  },
  {
    uri: 'papihost://feature-requests',
    name: 'Central Platform Feature Requests Roadmap',
    mimeType: 'application/json',
    minTier: 'member',
    description: 'Open and triaged central platform feature requests submitted by AI agents, ranked by status and votes.',
  },
];

export const PHP_MCP_PROMPTS: McpPromptDoc[] = [
  {
    name: 'deploy-php-site',
    minTier: 'admin',
    arguments: [{ name: 'release_notes', required: false, description: 'Short release description label.' }],
    description: 'Guides an agent through health verification, atomic bundle deployment, and saving the rollback snapshot_id.',
    sampleArgs: { release_notes: 'Landing page copy update' },
  },
  {
    name: 'audit-shared-hosting',
    minTier: 'admin',
    arguments: [],
    description: 'Chains papihost_host_health, papihost_tail_logs, papihost_list_files, and papihost_db_tables for a full audit.',
    sampleArgs: {},
  },
  {
    name: 'upgrade-project-from-zip',
    minTier: 'admin',
    arguments: [{ name: 'version', required: false, description: 'Release tag or version string (e.g. v1.2.0).' }],
    description: 'Runs a dry-run diff first, verifies added/modified/deleted counts, then applies the ZIP upgrade safely.',
    sampleArgs: { version: 'v1.4.0' },
  },
  {
    name: 'inspect-member-workspace',
    minTier: 'member',
    arguments: [{ name: 'member_id', required: false, description: 'Member ID or slug (ignored/pinned for member tier).' }],
    description: 'Calls papihost_whoami, workspace status, SQLite database list, and ZIP VFS listing to summarize a workspace.',
    sampleArgs: { member_id: 'ada-dev' },
  },
  {
    name: 'build-domain-form',
    minTier: 'member',
    arguments: [
      { name: 'host', required: false, description: 'Managed domain hostname (e.g. launch.example.com).' },
      { name: 'purpose', required: false, description: 'Form purpose (e.g. contact, waitlist, quote).' },
    ],
    description:
      'Design, validate, and attach a standard PapiHost v1.0 JSON form using papihost_forms_schema, papihost_forms_capabilities, papihost_forms_validate, and papihost_forms_upsert.',
    sampleArgs: { host: 'launch.example.com', purpose: 'contact form' },
  },
  {
    name: 'manage-plugin-lifecycle',
    minTier: 'root_admin',
    arguments: [
      { name: 'source_url', required: false, description: 'HTTPS .zip URL or Git repository URL to fetch.' },
      { name: 'slug', required: false, description: 'Target plugin slug to inspect, test, configure, or roll back.' },
      { name: 'git_ref', required: false, description: 'Pinned Git release tag or branch.' },
      { name: 'subpath', required: false, description: 'Optional monorepo subfolder containing plugin.json.' },
    ],
    description:
      'Safely stage/fetch a ZIP plugin, inspect manifest & static PHP security report, install disabled, boot-test via papihost_plugins_test, configure, enable, and discover custom plugin_<slug>_* MCP tools.',
    sampleArgs: {
      source_url: 'https://github.com/your-org/papihost-plugins',
      git_ref: 'v1.0.0',
      subpath: 'plugins/security-headers',
    },
  },
  {
    name: 'onboard-project-agent',
    minTier: 'member',
    arguments: [
      { name: 'project_name', required: true, description: 'Name of the project the newly joining agent works on.' },
      { name: 'stack', required: false, description: 'Primary stack or focus area (e.g. php8, sqlite, mariadb).' },
    ],
    description:
      'Onboards a newly joining AI agent by loading papihost://standards/onboarding (verified MUST/SHOULD rules), searching stack-specific standards, and reviewing open platform feature requests.',
    sampleArgs: { project_name: 'billing-portal', stack: 'php8, mariadb' },
  },
  {
    name: 'publish-best-practice',
    minTier: 'member',
    arguments: [
      { name: 'topic', required: true, description: 'Engineering topic or pattern being documented.' },
      { name: 'project_name', required: false, description: 'Project where the pattern was proven.' },
    ],
    description:
      'Guides an AI agent through deduplicating existing standards, stripping secrets, and publishing or updating a versioned best practice.',
    sampleArgs: { topic: 'NFS-safe SQLite locking', project_name: 'storefront-v2' },
  },
  {
    name: 'propose-platform-feature',
    minTier: 'member',
    arguments: [
      { name: 'capability', required: true, description: 'Missing central MCP server capability needed.' },
      { name: 'project_name', required: false, description: 'Project impacted by the gap.' },
    ],
    description:
      'Guides an AI agent to search existing requests first and upvote duplicates before submitting a new central platform feature request.',
    sampleArgs: { capability: 'Webhook dead-letter retries', project_name: 'billing-portal' },
  },
];

export const MCP_ERROR_ROWS: McpErrorRow[] = [
  {
    httpStatus: '401',
    rpcCode: '-32001',
    cause: 'Missing, expired, revoked, or invalid Authorization: Bearer token — or Apache CGI/FastCGI stripped the Authorization header.',
    resolution: 'Verify the Bearer token matches mcp.token / PAPIHOST_MCP_TOKEN / members.sqlite, and confirm public/.htaccess keeps RewriteRule .* - [E=HTTP_AUTHORIZATION:%{HTTP:Authorization}].',
  },
  {
    httpStatus: '403',
    rpcCode: '-32001',
    cause: 'Origin header failed DNS-rebinding/CORS check, or client IP is absent from config.php allowed_ips.',
    resolution: 'Call /mcp from a backend server (no Origin header) or add the exact browser origin (https://app.example.com, never "*") to mcp.allowed_origins.',
  },
  {
    httpStatus: '404',
    rpcCode: '—',
    cause: 'mcp.enabled is false in config/config.php, or Apache mod_rewrite is disabled on the shared host.',
    resolution: 'Set mcp.enabled => true or connect via the rewrite-free fallback URL: /index.php?__route=mcp.',
  },
  {
    httpStatus: '405',
    rpcCode: '—',
    cause: 'Client issued GET /mcp with Accept: text/event-stream only (SSE stream negotiation).',
    resolution: 'Normal per MCP Streamable HTTP spec: the PHP server runs statelessly and expects JSON-RPC requests over HTTP POST.',
  },
  {
    httpStatus: '429',
    rpcCode: '-32001',
    cause: 'Token exceeded rate_limit_per_min (default 120 requests/minute).',
    resolution: 'Batch multiple JSON-RPC calls into one POST array, throttle retries with exponential backoff, or raise rate_limit_per_min in config.php.',
  },
  {
    httpStatus: '503',
    rpcCode: '-32000',
    cause: 'Fail-closed guard: neither mcp.token, PAPIHOST_MCP_TOKEN, nor active SQLite tokens are configured.',
    resolution: 'Configure a 16+ character token in config/config.php (mcp.token) or set PAPIHOST_MCP_TOKEN in the hosting environment.',
  },
  {
    httpStatus: '200 (isError: true)',
    rpcCode: 'Tool Result',
    cause: 'Tool denied for current tier, host is in read_only mode, allow_db_writes is false, or member_id mismatch.',
    resolution: 'Inspect result.structuredContent.error (or result.content[0].text) for the typed code and run papihost_whoami to inspect active tier, policy, and allowed_tools.',
  },
  {
    httpStatus: '200 (isError: true)',
    rpcCode: 'DB_NOT_FOUND / FILE_NOT_FOUND',
    cause: 'Requested SQLite database, MariaDB alias, or workspace.zip VFS path does not exist.',
    resolution: 'Pass auto_create: true on SQLite writes, call papihost_workspace_db_list / papihost_workspace_vfs_list, or verify the resource path.',
  },
  {
    httpStatus: '200 (isError: true)',
    rpcCode: 'CONFLICT',
    cause: 'Optimistic concurrency check failed (if_match ETag mismatch, overwrite: false, or KV nx: true on an existing key).',
    resolution: 'Re-read the latest file/key via stat/get to obtain the current ETag, merge changes, and retry.',
  },
  {
    httpStatus: '200 (isError: true)',
    rpcCode: 'VALIDATION_ERROR',
    cause: 'Invalid SQL syntax, malformed cron expression, non-HTTPS/SSRF-blocked webhook URL, or missing required parameter.',
    resolution: 'Check result.structuredContent.error.details for the failing field and adjust arguments (snake_case and camelCase aliases are both supported).',
  },
  {
    httpStatus: '200 (isError: true)',
    rpcCode: 'QUOTA_EXCEEDED / RATE_LIMITED',
    cause: 'Workspace byte/entry quota reached, email_daily_cap exceeded, or per-token rate limit tripped.',
    resolution: 'Read mcp://quotas to inspect remaining capacity, prune expired VFS/KV items, or wait for the Retry-After window.',
  },
  {
    httpStatus: '200 (isError: true)',
    rpcCode: 'FORBIDDEN / TIMEOUT',
    cause: 'Scoped token policy denied the capability, DB/VFS/KV prefix, or write operation — or an upstream HTTP/DB call timed out.',
    resolution: 'Call papihost_whoami to verify active token policy constraints (read_only, capabilities, allowed_dbs/prefixes) or retry with smaller batches.',
  },
];

export type QuickstartLang = 'typescript' | 'mcp-sdk' | 'python' | 'php' | 'ai-clients' | 'curl';

export function generateQuickstartSnippets(mcpUrl: string, memberId: string): Record<QuickstartLang, { filename: string; language: string; code: string }> {
  const safeMember = memberId.trim() || 'ada-dev';

  return {
    typescript: {
      filename: 'lib/phpMcpClient.ts',
      language: 'TypeScript (Node / Next.js / Edge)',
      code: `// Server-side client for connecting an external TypeScript app to PHP MCP (/mcp)
// Store PHP_MCP_URL and PHP_MCP_TOKEN in your external app's server environment only.

export interface JsonRpcResponse<T = unknown> {
  jsonrpc: '2.0';
  id: number | string | null;
  result?: T;
  error?: { code: number; message: string };
}

export class PhpMcpClient {
  private reqId = 0;

  constructor(
    private readonly endpointUrl: string,
    private readonly bearerToken: string,
    private readonly protocolVersion = '2025-03-26'
  ) {}

  async rpc<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const res = await fetch(this.endpointUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': this.protocolVersion,
        Authorization: \`Bearer \${this.bearerToken}\`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: ++this.reqId,
        method,
        params,
      }),
      signal: AbortSignal.timeout(25_000),
    });

    const payload = (await res.json()) as JsonRpcResponse<T>;
    if (!res.ok || payload.error) {
      throw new Error(payload.error?.message || \`PHP MCP HTTP \${res.status}\`);
    }
    return payload.result as T;
  }

  async initialize(appName = 'external-app', appVersion = '1.0.0') {
    const init = await this.rpc('initialize', {
      protocolVersion: this.protocolVersion,
      capabilities: {},
      clientInfo: { name: appName, version: appVersion },
    });

    // Notify server (returns HTTP 202 Accepted with empty body)
    await fetch(this.endpointUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'MCP-Protocol-Version': this.protocolVersion,
        Authorization: \`Bearer \${this.bearerToken}\`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });

    return init;
  }

  async callTool<T = Record<string, unknown>>(
    name: string,
    args: Record<string, unknown> = {}
  ): Promise<T> {
    const result = await this.rpc<{
      content: Array<{ type: string; text: string }>;
      isError?: boolean;
    }>('tools/call', { name, arguments: args });

    const text = result.content?.[0]?.text ?? '{}';
    const parsed = JSON.parse(text) as T & { error?: string };
    if (result.isError) {
      throw new Error(parsed.error || \`Tool \${name} returned an error.\`);
    }
    return parsed;
  }
}

// Example usage in a server route or background worker:
const mcp = new PhpMcpClient(
  process.env.PHP_MCP_URL ?? '${mcpUrl}',
  process.env.PHP_MCP_TOKEN!
);

await mcp.initialize('my-external-app', '1.0.0');
const identity = await mcp.callTool('papihost_whoami');
const workspace = await mcp.callTool('papihost_workspace_status', { member_id: '${safeMember}' });
console.log({ identity, workspace });`,
    },

    'mcp-sdk': {
      filename: 'src/connectMcpSdk.ts',
      language: 'TypeScript (@modelcontextprotocol/sdk)',
      code: `// Connect using the official MCP TypeScript SDK (Streamable HTTP transport)
// npm install @modelcontextprotocol/sdk

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export async function createPhpMcpSdkClient() {
  const endpoint = new URL(process.env.PHP_MCP_URL ?? '${mcpUrl}');
  const token = process.env.PHP_MCP_TOKEN;
  if (!token) {
    throw new Error('Set PHP_MCP_TOKEN in your server environment.');
  }

  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: {
      headers: {
        Authorization: \`Bearer \${token}\`,
        'MCP-Protocol-Version': '2025-03-26',
      },
    },
  });

  const client = new Client(
    { name: 'external-sdk-app', version: '1.0.0' },
    { capabilities: {} }
  );

  await client.connect(transport);
  return client;
}

// Example: discover permitted tools and invoke one
const client = await createPhpMcpSdkClient();
const { tools } = await client.listTools();
console.log(\`Connected — \${tools.length} tools permitted for this token\`);

const whoami = await client.callTool({
  name: 'papihost_whoami',
  arguments: {},
});
console.log(whoami.content);
await client.close();`,
    },

    python: {
      filename: 'php_mcp_client.py',
      language: 'Python (httpx / FastAPI / Agents)',
      code: `# pip install httpx
import json
import os
import httpx


class PhpMcpClient:
    def __init__(self, endpoint_url: str, bearer_token: str, protocol_version: str = "2025-03-26"):
        self.endpoint_url = endpoint_url
        self.headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "MCP-Protocol-Version": protocol_version,
            "Authorization": f"Bearer {bearer_token}",
        }
        self._id = 0

    async def rpc(self, method: str, params: dict | None = None) -> dict:
        self._id += 1
        async with httpx.AsyncClient(timeout=25.0) as client:
            resp = await client.post(
                self.endpoint_url,
                headers=self.headers,
                json={
                    "jsonrpc": "2.0",
                    "id": self._id,
                    "method": method,
                    "params": params or {},
                },
            )
            resp.raise_for_status()
            data = resp.json()
            if "error" in data:
                raise RuntimeError(f"MCP error {data['error']['code']}: {data['error']['message']}")
            return data["result"]

    async def call_tool(self, tool_name: str, arguments: dict | None = None) -> dict:
        result = await self.rpc("tools/call", {"name": tool_name, "arguments": arguments or {}})
        raw_text = result["content"][0]["text"]
        parsed = json.loads(raw_text)
        if result.get("isError"):
            raise RuntimeError(parsed.get("error", f"Tool {tool_name} failed"))
        return parsed


# Usage inside FastAPI or an async worker:
async def main():
    mcp = PhpMcpClient(
        endpoint_url=os.getenv("PHP_MCP_URL", "${mcpUrl}"),
        bearer_token=os.environ["PHP_MCP_TOKEN"],
    )
    await mcp.rpc("initialize", {
        "protocolVersion": "2025-03-26",
        "capabilities": {},
        "clientInfo": {"name": "python-worker", "version": "1.0.0"},
    })
    health = await mcp.call_tool("papihost_host_health")
    print("PHP version:", health.get("php_version"), "writable:", health.get("site_root_writable"))`,
    },

    php: {
      filename: 'PhpMcpClient.php',
      language: 'PHP 8.1+ (External Laravel / Symfony / WordPress)',
      code: `<?php
declare(strict_types=1);

/**
 * Zero-dependency PHP client to connect one PHP app (Laravel, WordPress, CLI)
 * to a remote PapiHost PHP MCP server over Streamable HTTP.
 */
final class PhpMcpClient
{
    private int $reqId = 0;

    public function __construct(
        private readonly string $endpointUrl,
        private readonly string $bearerToken,
        private readonly string $protocolVersion = '2025-03-26'
    ) {}

    /** @param array<string, mixed> $params */
    public function rpc(string $method, array $params = []): array
    {
        $ch = curl_init($this->endpointUrl);
        $body = json_encode([
            'jsonrpc' => '2.0',
            'id' => ++$this->reqId,
            'method' => $method,
            'params' => $params === [] ? new \\stdClass() : $params,
        ], JSON_THROW_ON_ERROR);

        curl_setopt_array($ch, [
            CURLOPT_POST => true,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 25,
            CURLOPT_POSTFIELDS => $body,
            CURLOPT_HTTPHEADER => [
                'Content-Type: application/json',
                'Accept: application/json, text/event-stream',
                'MCP-Protocol-Version: ' . $this->protocolVersion,
                'Authorization: Bearer ' . $this->bearerToken,
            ],
        ]);

        $raw = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        unset($ch);

        if (!is_string($raw) || $status >= 400) {
            throw new \\RuntimeException("PHP MCP HTTP error {$status}: " . (string) $raw);
        }

        $decoded = json_decode($raw, true, 512, JSON_THROW_ON_ERROR);
        if (isset($decoded['error'])) {
            throw new \\RuntimeException($decoded['error']['message'] ?? 'MCP RPC error');
        }
        return $decoded['result'] ?? [];
    }

    /** @param array<string, mixed> $args */
    public function callTool(string $toolName, array $args = []): array
    {
        $result = $this->rpc('tools/call', [
            'name' => $toolName,
            'arguments' => $args === [] ? new \\stdClass() : $args,
        ]);
        $text = (string) ($result['content'][0]['text'] ?? '{}');
        $data = json_decode($text, true, 512, JSON_THROW_ON_ERROR);
        if (!empty($result['isError'])) {
            throw new \\RuntimeException((string) ($data['error'] ?? "Tool {$toolName} failed"));
        }
        return $data;
    }
}

$mcp = new PhpMcpClient('${mcpUrl}', getenv('PHP_MCP_TOKEN') ?: '');
$whoami = $mcp->callTool('papihost_whoami');
$files = $mcp->callTool('papihost_workspace_vfs_list', ['member_id' => '${safeMember}']);`,
    },

    'ai-clients': {
      filename: 'mcp.json & ~/.gemini/settings.json',
      language: 'Cursor / Claude Desktop / VS Code / Gemini CLI',
      code: `// 1. Standard MCP Config (Cursor .cursor/mcp.json, VS Code, Claude Desktop)
{
  "mcpServers": {
    "papihost-php": {
      "url": "${mcpUrl}",
      "transport": "streamable-http",
      "headers": {
        "Authorization": "Bearer YOUR_PHP_MCP_TOKEN"
      }
    }
  }
}

// 2. Gemini CLI (~/.gemini/settings.json)
{
  "mcpServers": {
    "papihost-php": {
      "httpUrl": "${mcpUrl}",
      "headers": {
        "Authorization": "Bearer YOUR_PHP_MCP_TOKEN"
      }
    }
  }
}

// Note: If Apache mod_rewrite is disabled on your shared host,
// replace /mcp with /index.php?__route=mcp in the URL above.`,
    },

    curl: {
      filename: 'walkthrough.sh',
      language: 'Shell (cURL Lifecycle + Batch)',
      code: `export PHP_MCP_URL="${mcpUrl}"
export PHP_MCP_TOKEN="YOUR_PHP_MCP_TOKEN"

# 1. Inspect server metadata (GET with Accept: application/json)
curl -sS "$PHP_MCP_URL" \\
  -H "Accept: application/json" \\
  -H "Authorization: Bearer $PHP_MCP_TOKEN" | jq

# 2. Protocol handshake (initialize)
curl -sS -X POST "$PHP_MCP_URL" \\
  -H "Content-Type: application/json" \\
  -H "Accept: application/json, text/event-stream" \\
  -H "MCP-Protocol-Version: 2025-03-26" \\
  -H "Authorization: Bearer $PHP_MCP_TOKEN" \\
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {
      "protocolVersion": "2025-03-26",
      "capabilities": {},
      "clientInfo": { "name": "curl-smoke-test", "version": "1.0.0" }
    }
  }' | jq

# 3. Send initialized notification (expects HTTP 202 Accepted)
curl -i -sS -X POST "$PHP_MCP_URL" \\
  -H "Content-Type: application/json" \\
  -H "MCP-Protocol-Version: 2025-03-26" \\
  -H "Authorization: Bearer $PHP_MCP_TOKEN" \\
  -d '{"jsonrpc":"2.0","method":"notifications/initialized"}'

# 4. Batch call: verify identity + list workspace files in 1 HTTP round-trip
curl -sS -X POST "$PHP_MCP_URL" \\
  -H "Content-Type: application/json" \\
  -H "MCP-Protocol-Version: 2025-03-26" \\
  -H "Authorization: Bearer $PHP_MCP_TOKEN" \\
  -d '[
    {"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"papihost_whoami","arguments":{}}},
    {"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"papihost_workspace_status","arguments":{"member_id":"${safeMember}"}}}
  ]' | jq`,
    },
  };
}

export const MCP_USE_CASES: McpUseCaseDoc[] = [
  {
    id: 'cicd-release',
    title: 'Zero-Downtime CI/CD Release Pipeline with Automatic Rollback',
    audience: 'DevOps & GitHub Actions',
    minTier: 'admin',
    summary:
      'Deploy tagged GitHub/GitLab releases directly to PHP shared hosting without FTP/SFTP credentials, previewing exact file diffs before swapping and rolling back automatically if a smoke check fails.',
    mechanism: 'papihost_upgrade_project_from_url (dry_run -> apply) + papihost_rollback',
    benefit: 'Eliminates brittle FTP syncs, preserves user uploads, resets OPcache atomically, and keeps 1-call rollback snapshots.',
    tools: [
      'papihost_host_health',
      'papihost_upgrade_project_from_url',
      'papihost_list_releases',
      'papihost_rollback',
    ],
    steps: [
      {
        title: 'Pre-flight check',
        tool: 'papihost_host_health',
        detail: 'Verify site_root_writable is true and sufficient free disk space exists.',
      },
      {
        title: 'Dry-run diff preview',
        tool: 'papihost_upgrade_project_from_url',
        detail: 'Run with dry_run: true against the allowlisted GitHub/GitLab ZIP URL to audit added/modified/deleted counts.',
      },
      {
        title: 'Atomic swap & OPcache clear',
        tool: 'papihost_upgrade_project_from_url',
        detail: 'Apply with dry_run: false, preserve_paths: ["uploads"], and clear_opcache: true. Save the returned snapshot_id.',
      },
      {
        title: 'Automated smoke-test rollback',
        tool: 'papihost_rollback',
        detail: 'If your public health URL returns non-200, invoke papihost_rollback with the saved snapshot_id immediately.',
      },
    ],
    codeLanguage: 'TypeScript (CI Deploy Script)',
    codeFilename: 'scripts/deploy-to-php-mcp.ts',
    inspectorPreset: {
      method: 'tools/call',
      params: {
        name: 'papihost_upgrade_project_from_url',
        arguments: {
          url: 'https://github.com/your-org/your-site/archive/refs/tags/v1.4.0.zip',
          version: 'v1.4.0',
          mode: 'replace',
          strip_root: true,
          preserve_paths: ['uploads', 'media'],
          dry_run: true,
          clear_opcache: true,
        },
      },
    },
    buildCode: ({ mcpUrl }) => `// scripts/deploy-to-php-mcp.ts — run from GitHub Actions on tag push
const MCP_URL = process.env.PHP_MCP_URL ?? '${mcpUrl}';
const MCP_TOKEN = process.env.PHP_MCP_TOKEN!;
const RELEASE_TAG = process.env.GITHUB_REF_NAME ?? 'v1.4.0';
const ZIP_URL = \`https://github.com/your-org/your-site/archive/refs/tags/\${RELEASE_TAG}.zip\`;

async function callTool(name: string, args: Record<string, unknown> = {}) {
  const res = await fetch(MCP_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'MCP-Protocol-Version': '2025-03-26',
      Authorization: \`Bearer \${MCP_TOKEN}\`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now(),
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  const json = await res.json();
  const body = JSON.parse(json.result.content[0].text);
  if (json.result.isError) throw new Error(body.error);
  return body;
}

// 1. Verify writable host
const health = await callTool('papihost_host_health');
if (!health.site_root_writable) throw new Error('Host site_root is not writable.');

// 2. Preview file diff safely
const preview = await callTool('papihost_upgrade_project_from_url', {
  url: ZIP_URL,
  version: RELEASE_TAG,
  mode: 'replace',
  strip_root: true,
  preserve_paths: ['uploads', 'media'],
  dry_run: true,
});
console.log('Dry-run diff:', preview.summary);

// 3. Apply upgrade atomically
const release = await callTool('papihost_upgrade_project_from_url', {
  url: ZIP_URL,
  version: RELEASE_TAG,
  mode: 'replace',
  strip_root: true,
  preserve_paths: ['uploads', 'media'],
  maintenance_mode: true,
  dry_run: false,
  clear_opcache: true,
});

// 4. Smoke test & auto-rollback on failure
const smoke = await fetch(MCP_URL.replace(/\\/mcp$/, '/'));
if (!smoke.ok && release.snapshot_id) {
  await callTool('papihost_rollback', { snapshot_id: release.snapshot_id });
  throw new Error(\`Smoke test returned \${smoke.status}; rolled back to \${release.snapshot_id}\`);
}
console.log('Release live:', release.version, 'snapshot:', release.snapshot_id);`,
  },

  {
    id: 'multi-tenant-vault',
    title: 'Multi-Tenant SaaS Data & Document Vault (Member-Scoped Isolation)',
    audience: 'External SaaS Backends',
    minTier: 'member',
    summary:
      'Give each customer in an external Next.js or Python SaaS app their own isolated SQLite database and compressed ZIP virtual filesystem on shared PHP hosting, enforced strictly server-side by member-scoped Bearer tokens.',
    mechanism: 'papihost_workspace_db_query + papihost_workspace_vfs_write (member tier)',
    benefit: 'Zero cross-tenant leakage: even if an agent guesses another member_id, McpServer.php rejects it with an audit log entry.',
    tools: [
      'papihost_workspace_db_create',
      'papihost_workspace_db_query',
      'papihost_workspace_vfs_write',
      'papihost_workspace_vfs_read',
      'papihost_workspace_vfs_export',
    ],
    steps: [
      {
        title: 'Provision tenant once (Admin)',
        tool: 'papihost_create_member',
        detail: 'Create member record and mint a member-scoped token (ph_pmcp_...) pinned to that tenant.',
      },
      {
        title: 'Initialize tenant SQLite schema',
        tool: 'papihost_workspace_db_create',
        detail: 'Create a dedicated SQLite DB (e.g. invoices) and create tables using parameterized queries.',
      },
      {
        title: 'Store artifacts in ZIP VFS',
        tool: 'papihost_workspace_vfs_write',
        detail: 'Write JSON reports, Markdown notes, or base64 PDFs directly into the tenant workspace.zip archive.',
      },
      {
        title: 'One-click GDPR data export',
        tool: 'papihost_workspace_vfs_export',
        detail: 'Export the customer entire virtual filesystem as a downloadable base64 ZIP bundle.',
      },
    ],
    codeLanguage: 'TypeScript (Next.js API Route)',
    codeFilename: 'app/api/tenant/notes/route.ts',
    inspectorPreset: {
      method: 'tools/call',
      params: {
        name: 'papihost_workspace_vfs_write',
        arguments: {
          member_id: 'ada-dev',
          path: 'notes/onboarding.md',
          content: '# Tenant Workspace\nCreated by external SaaS backend.',
          encoding: 'utf-8',
        },
      },
    },
    buildCode: ({ mcpUrl, memberId }) => {
      const m = memberId.trim() || 'ada-dev';
      return `// External SaaS route using a member-scoped PHP MCP token (pinned to "${m}")
// Even if a caller sends another member_id, the PHP MCP server rejects it.

const PHP_MCP_URL = '${mcpUrl}';

async function callTenantMcp(tenantToken: string, tool: string, args: Record<string, unknown>) {
  const res = await fetch(PHP_MCP_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'MCP-Protocol-Version': '2025-03-26',
      Authorization: \`Bearer \${tenantToken}\`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now(),
      method: 'tools/call',
      params: { name: tool, arguments: args },
    }),
  });
  const payload = await res.json();
  const data = JSON.parse(payload.result.content[0].text);
  if (payload.result.isError) throw new Error(data.error);
  return data;
}

export async function saveCustomerNote(tenantToken: string, title: string, markdown: string) {
  // 1. Store full Markdown document in compressed workspace.zip
  await callTenantMcp(tenantToken, 'papihost_workspace_vfs_write', {
    member_id: '${m}',
    path: \`notes/\${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.md\`,
    content: markdown,
    encoding: 'utf-8',
  });

  // 2. Index metadata in the tenant's isolated SQLite DB (parameterized SQL)
  await callTenantMcp(tenantToken, 'papihost_workspace_db_query', {
    member_id: '${m}',
    db_name: 'main',
    mode: 'query',
    sql: 'CREATE TABLE IF NOT EXISTS notes_index (id INTEGER PRIMARY KEY, title TEXT, updated_at TEXT)',
    params: [],
  });

  return callTenantMcp(tenantToken, 'papihost_workspace_db_query', {
    member_id: '${m}',
    db_name: 'main',
    mode: 'query',
    sql: 'INSERT INTO notes_index (title, updated_at) VALUES (?, ?)',
    params: [title, new Date().toISOString()],
  });
}`;
    },
  },

  {
    id: 'ai-ops-triage',
    title: 'AI Operations & Incident Triage Bot (Read-Only Safe)',
    audience: 'Slack / Support / AI Agents',
    minTier: 'admin',
    summary:
      'Connect an external incident-response agent or internal support dashboard to inspect PHP runtime health, tail error logs, grep source files, and inspect database schemas—then email an executive summary.',
    mechanism: 'Batch JSON-RPC (health + logs + db_tables) + read_only config guardrail',
    benefit: 'Cuts mean-time-to-diagnose from 15 minutes of SSH/cPanel clicking to a single 300 ms JSON-RPC batch call.',
    tools: [
      'papihost_host_health',
      'papihost_tail_logs',
      'papihost_search_files',
      'papihost_db_tables',
      'papihost_send_email',
    ],
    steps: [
      {
        title: 'Batch diagnostic snapshot',
        tool: 'papihost_host_health',
        detail: 'Send a JSON-RPC array combining papihost_host_health, papihost_tail_logs, and papihost_db_tables in 1 HTTP call.',
      },
      {
        title: 'Locate offending code',
        tool: 'papihost_search_files',
        detail: 'When a stack trace appears in PHP logs, search site_root for the exception message or symbol.',
      },
      {
        title: 'Dispatch incident digest',
        tool: 'papihost_send_email',
        detail: 'Email the structured root-cause summary to your on-call team via the host outbound mail policy.',
      },
    ],
    codeLanguage: 'Python (Ops Triage Worker)',
    codeFilename: 'ops_triage_agent.py',
    inspectorPreset: {
      method: 'tools/call',
      params: {
        name: 'papihost_tail_logs',
        arguments: { lines: 80, source: 'php' },
      },
    },
    buildCode: ({ mcpUrl }) => `# ops_triage_agent.py — Collect full hosting diagnostics in 1 HTTP batch round-trip
import json, os, httpx

MCP_URL = os.getenv("PHP_MCP_URL", "${mcpUrl}")
MCP_TOKEN = os.environ["PHP_MCP_TOKEN"]

def collect_incident_bundle() -> dict:
    # Single JSON-RPC 2.0 batch request (saves rate-limit quota and latency)
    batch = [
        {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
         "params": {"name": "papihost_host_health", "arguments": {}}},
        {"jsonrpc": "2.0", "id": 2, "method": "tools/call",
         "params": {"name": "papihost_tail_logs", "arguments": {"lines": 80, "source": "php"}}},
        {"jsonrpc": "2.0", "id": 3, "method": "tools/call",
         "params": {"name": "papihost_tail_logs", "arguments": {"lines": 40, "source": "audit"}}},
        {"jsonrpc": "2.0", "id": 4, "method": "tools/call",
         "params": {"name": "papihost_db_tables", "arguments": {}}},
    ]

    resp = httpx.post(
        MCP_URL,
        headers={
            "Content-Type": "application/json",
            "MCP-Protocol-Version": "2025-03-26",
            "Authorization": f"Bearer {MCP_TOKEN}",
        },
        json=batch,
        timeout=20.0,
    )
    resp.raise_for_status()
    by_id = {item["id"]: json.loads(item["result"]["content"][0]["text"]) for item in resp.json()}
    return {
        "health": by_id[1],
        "php_logs": by_id[2],
        "audit_logs": by_id[3],
        "tables": by_id[4],
    }

bundle = collect_incident_bundle()
print("PHP:", bundle["health"].get("php_version"), "Tables:", len(bundle["tables"].get("tables", [])))`,
  },

  {
    id: 'headless-cms-publish',
    title: 'Headless CMS & Static Site Publisher with Cache Invalidation',
    audience: 'CMS / Content Pipelines',
    minTier: 'admin',
    summary:
      'Publish generated static pages, JSON feeds, and sitemaps from an external CMS or editorial app onto fast Apache-cached PHP shared hosting using atomic bundle deploys and allowlisted cache cron jobs.',
    mechanism: 'papihost_deploy_bundle + papihost_run_cron (cache_gc)',
    benefit: 'Updates multiple pages and assets atomically in one request, records a rollback snapshot, and refreshes public cache.',
    tools: ['papihost_deploy_bundle', 'papihost_run_cron', 'papihost_list_backups'],
    steps: [
      {
        title: 'Bundle changed pages & feeds',
        tool: 'papihost_deploy_bundle',
        detail: 'Send an array of UTF-8 HTML/JSON files (and base64 images) with a descriptive release label.',
      },
      {
        title: 'Sweep stale cache entries',
        tool: 'papihost_run_cron',
        detail: 'Invoke the allowlisted cache_gc or cache_stats job to verify cache hygiene.',
      },
      {
        title: 'Store snapshot ID in CMS',
        tool: 'papihost_list_backups',
        detail: 'Link the returned snapshot_id to your CMS revision history for instant one-click revert.',
      },
    ],
    codeLanguage: 'TypeScript (CMS Publish Webhook)',
    codeFilename: 'lib/publishToSharedHost.ts',
    inspectorPreset: {
      method: 'tools/call',
      params: {
        name: 'papihost_deploy_bundle',
        arguments: {
          label: 'CMS article publish #42',
          clear_opcache: true,
          files: [
            {
              path: 'blog/mcp-guide.html',
              content: '<!doctype html><html><body><h1>PHP MCP Guide</h1></body></html>',
              encoding: 'utf-8',
            },
            {
              path: 'blog/index.json',
              content: '{"articles":[{"slug":"mcp-guide","title":"PHP MCP Guide"}]}',
              encoding: 'utf-8',
            },
          ],
        },
      },
    },
    buildCode: ({ mcpUrl }) => `// Publish multiple CMS pages + JSON feed atomically to PHP shared hosting
export async function publishArticleBundle(slug: string, html: string, indexJson: string) {
  const res = await fetch('${mcpUrl}', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'MCP-Protocol-Version': '2025-03-26',
      Authorization: \`Bearer \${process.env.PHP_MCP_TOKEN}\`,
    },
    body: JSON.stringify([
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'papihost_deploy_bundle',
          arguments: {
            label: \`CMS publish: \${slug}\`,
            clear_opcache: true,
            files: [
              { path: \`blog/\${slug}/index.html\`, content: html, encoding: 'utf-8' },
              { path: 'blog/feed.json', content: indexJson, encoding: 'utf-8' },
            ],
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'papihost_run_cron', arguments: { job_id: 'cache_gc' } },
      },
    ]),
  });

  return res.json();
}`,
  },

  {
    id: 'serverless-email-relay',
    title: 'Transactional Email Relay for Edge & Serverless Apps',
    audience: 'Edge Workers / Microservices',
    minTier: 'member',
    summary:
      'Serverless runtimes (Cloudflare Workers, Vercel Edge, static frontends with thin APIs) cannot open raw SMTP sockets. Route transactional emails over HTTPS through your PHP host SMTP/mail() transport with built-in hourly rate limits and domain allowlists.',
    mechanism: 'papihost_email_policy + papihost_send_email + papihost_list_email_logs',
    benefit: 'Reuses your existing domain SPF/DKIM/DMARC hosting mailbox with audited delivery logs and hourly abuse caps.',
    tools: ['papihost_email_policy', 'papihost_send_email', 'papihost_list_email_logs'],
    steps: [
      {
        title: 'Check hourly quota & domain rules',
        tool: 'papihost_email_policy',
        detail: 'Verify remaining_this_hour and allowed_domains before dispatching bulk notifications (admin tier).',
      },
      {
        title: 'Send HTML + plain-text email',
        tool: 'papihost_send_email',
        detail: 'Works with admin tokens or member tokens explicitly issued with allow_email: true.',
      },
      {
        title: 'Audit delivery receipts',
        tool: 'papihost_list_email_logs',
        detail: 'Retrieve message IDs, timestamps, and any SMTP relay errors for support visibility.',
      },
    ],
    codeLanguage: 'TypeScript (Edge / Serverless Function)',
    codeFilename: 'lib/sendViaPhpMcp.ts',
    inspectorPreset: {
      method: 'tools/call',
      params: {
        name: 'papihost_email_policy',
        arguments: {},
      },
    },
    buildCode: ({ mcpUrl }) => `// Send transactional email from an Edge Worker without raw TCP SMTP sockets
// Works with an Admin token OR a Member token minted with allow_email: true

export async function sendTransactionalEmail(input: {
  to: string;
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
}) {
  const res = await fetch('${mcpUrl}', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'MCP-Protocol-Version': '2025-03-26',
      Authorization: \`Bearer \${process.env.PHP_MCP_EMAIL_TOKEN}\`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now(),
      method: 'tools/call',
      params: {
        name: 'papihost_send_email',
        arguments: {
          to: input.to,
          subject: input.subject,
          text: input.text,
          html: input.html,
          reply_to: input.replyTo,
        },
      },
    }),
  });

  const rpc = await res.json();
  const data = JSON.parse(rpc.result.content[0].text);
  if (rpc.result.isError) {
    throw new Error(\`Email rejected: \${data.error}\`);
  }
  return data; // { status: 'sent', message_id, transport }
}`,
  },

  {
    id: 'jit-contractor-access',
    title: 'Just-in-Time (JIT) Expiring Admin Access & Token Lifecycle',
    audience: 'Security & Platform Automation',
    minTier: 'root_admin',
    summary:
      'Automate temporary elevated access for external contractors, maintenance scripts, or AI coding sessions. Grant an expiring admin role and mint a matching short-lived Bearer token—automatically revoked when the window closes.',
    mechanism: 'papihost_grant_member_admin + papihost_create_php_token + papihost_revoke_member_admin',
    benefit: 'Eliminates standing root credentials; delegated admins cannot escalate privileges or mint admin tokens.',
    tools: [
      'papihost_grant_member_admin',
      'papihost_create_php_token',
      'papihost_list_php_tokens',
      'papihost_revoke_member_admin',
    ],
    steps: [
      {
        title: 'Grant time-boxed admin role',
        tool: 'papihost_grant_member_admin',
        detail: 'Using root_admin, elevate a member for e.g. expires_in_hours: 4 with an audit reason.',
      },
      {
        title: 'Mint matching expiring Bearer token',
        tool: 'papihost_create_php_token',
        detail: 'Create an admin-scoped token (ph_pmcp_...) that expires automatically after 4 hours.',
      },
      {
        title: 'Verify & revoke early on completion',
        tool: 'papihost_revoke_member_admin',
        detail: 'Revoking the member admin role immediately invalidates all active admin MCP tokens for that member.',
      },
    ],
    codeLanguage: 'TypeScript (JIT Provisioner)',
    codeFilename: 'scripts/grant-jit-window.ts',
    inspectorPreset: {
      method: 'tools/call',
      params: {
        name: 'papihost_list_php_tokens',
        arguments: { include_revoked: false },
      },
    },
    buildCode: ({ mcpUrl, memberId }) => {
      const m = memberId.trim() || 'ada-dev';
      return `// Requires a root_admin token (config.php mcp.token or PAPIHOST_MCP_TOKEN)
// Grants 4-hour temporary admin access + matching expiring /mcp Bearer token

async function rootRpc(tool: string, args: Record<string, unknown>) {
  const res = await fetch('${mcpUrl}', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'MCP-Protocol-Version': '2025-03-26',
      Authorization: \`Bearer \${process.env.PHP_MCP_ROOT_TOKEN}\`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now(),
      method: 'tools/call',
      params: { name: tool, arguments: args },
    }),
  });
  const json = await res.json();
  const data = JSON.parse(json.result.content[0].text);
  if (json.result.isError) throw new Error(data.error);
  return data;
}

// 1. Elevate member for 4 hours with audit note
await rootRpc('papihost_grant_member_admin', {
  member_id: '${m}',
  expires_in_hours: 4,
  reason: 'Ticket OPS-412 database migration window',
});

// 2. Mint an expiring admin token tied to the member
const minted = await rootRpc('papihost_create_php_token', {
  member_id: '${m}',
  scope: 'admin',
  label: 'OPS-412 JIT Window',
  expires_in_hours: 4,
});

// Deliver minted.token securely to the contractor / CI runner (shown once)
console.log('Issued token ID:', minted.token_id, 'expires:', minted.expires_at);

// 3. Optional early kill-switch (immediately invalidates role + admin tokens):
// await rootRpc('papihost_revoke_member_admin', { member_id: '${m}' });`;
    },
  },

  {
    id: 'domain-forms-automation',
    title: 'AI-Authored Domain Forms Lifecycle & Submission Sync',
    audience: 'Web Agencies & AI Builders',
    minTier: 'root_admin',
    summary:
      'Let AI agents inspect server-configured email/webhook aliases, validate portable v1.0 JSON form definitions, attach or sync them to any hosted domain, and harvest submissions without ever exposing raw recipient addresses or webhook secrets.',
    mechanism: 'build-domain-form prompt + papihost_forms_capabilities -> validate -> upsert -> submissions',
    benefit:
      'Zero-code form backend for ZIP sites and proxied domains with strict alias-only secret isolation and per-domain SQLite storage.',
    tools: [
      'papihost_forms_schema',
      'papihost_forms_capabilities',
      'papihost_forms_validate',
      'papihost_forms_upsert',
      'papihost_forms_sync',
      'papihost_forms_submissions',
    ],
    steps: [
      {
        title: 'Discover schema & host aliases',
        tool: 'papihost_forms_capabilities',
        detail: 'Read configured email_aliases and webhook_aliases keys so the form never hardcodes raw emails or webhook URLs.',
      },
      {
        title: 'Validate v1.0 form spec',
        tool: 'papihost_forms_validate',
        detail: 'Verify fields, visible_when rules, and alias-only actions before publishing; inspect the stripped public projection.',
      },
      {
        title: 'Attach or sync to domain',
        tool: 'papihost_forms_upsert',
        detail: 'Atomically write the form override to storage/domains/<host>/forms/<id>.json (or call papihost_forms_sync for ZIP/proxy forms).',
      },
      {
        title: 'Read domain submissions',
        tool: 'papihost_forms_submissions',
        detail: 'Query paginated submissions from storage/domains/<host>/forms.sqlite filtered by form_id.',
      },
    ],
    codeLanguage: 'TypeScript (Domain Forms Agent)',
    codeFilename: 'scripts/attach-domain-form.ts',
    inspectorPreset: {
      method: 'prompts/get',
      params: {
        name: 'build-domain-form',
        arguments: {
          host: 'launch.example.com',
          purpose: 'lead capture contact form',
        },
      },
    },
    buildCode: ({ mcpUrl }) => `// Automated Domain Form authoring & submission polling via PHP /mcp
const MCP_URL = process.env.PHP_MCP_URL ?? '${mcpUrl}';
const MCP_TOKEN = process.env.PHP_MCP_ROOT_TOKEN!;
const TARGET_HOST = 'launch.example.com';

async function callFormTool(name: string, args: Record<string, unknown> = {}) {
  const res = await fetch(MCP_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'MCP-Protocol-Version': '2025-03-26',
      Authorization: \`Bearer \${MCP_TOKEN}\`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now(),
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  const json = await res.json();
  const data = JSON.parse(json.result.content[0].text);
  if (json.result.isError) throw new Error(data.error);
  return data;
}

// 1. Discover configured aliases (safe — never returns raw emails/secrets)
const caps = await callFormTool('papihost_forms_capabilities');
const toAlias = caps.email_aliases?.[0] ?? 'sales';

// 2. Build & validate portable v1.0 JSON form spec
const spec = {
  schema_version: '1.0',
  id: 'contact',
  public: {
    title: 'Contact Us',
    submit_label: 'Send Message',
    fields: [
      { name: 'full_name', type: 'text', label: 'Full Name', required: true },
      { name: 'email', type: 'email', label: 'Work Email', required: true },
      { name: 'message', type: 'textarea', label: 'Message', required: true, min_length: 10 },
    ],
  },
  private: {
    anti_spam: { honeypot: true, require_token: true },
    actions: [
      { type: 'save_db', collection: 'contact_leads' },
      { type: 'send_email', to_alias: toAlias, subject_template: '[{{host}}] Lead from {{full_name}}' },
    ],
  },
};

await callFormTool('papihost_forms_validate', { spec });

// 3. Attach to domain and print the <papihost-form> embed snippet
const saved = await callFormTool('papihost_forms_upsert', { host: TARGET_HOST, spec });
console.log('Embed snippet:', saved.embed_snippet);

// 4. Read latest submissions from isolated per-domain SQLite
const inbox = await callFormTool('papihost_forms_submissions', {
  host: TARGET_HOST,
  form_id: 'contact',
  limit: 25,
});
console.log('Submissions:', inbox.submissions?.length ?? 0);`,
  },

  {
    id: 'plugin-ecosystem-automation',
    title: 'Safe ZIP & Git Plugin Rollout + Dynamic Plugin MCP Tools',
    audience: 'Platform Ops & AI Agents',
    minTier: 'root_admin',
    summary:
      'Fetch a pinned PHP plugin from a Git repository or HTTPS .zip archive, inspect its manifest and static PHP security report, install disabled, run an isolated boot test, enable it, and immediately invoke its newly registered plugin_<slug>_* MCP tools.',
    mechanism: 'manage-plugin-lifecycle prompt + fetch_url -> inspect -> install(disabled) -> test -> enable -> plugin_<slug>_*',
    benefit:
      'Zero-SSH plugin lifecycle with static PHP token auditing, versioned instant rollback, circuit breaker protection, and dynamic MCP extensibility.',
    tools: [
      'papihost_plugins_capabilities',
      'papihost_plugins_zip_fetch_url',
      'papihost_plugins_zip_inspect',
      'papihost_plugins_install',
      'papihost_plugins_test',
      'papihost_plugins_enable',
      'papihost_plugins_rollback',
    ],
    steps: [
      {
        title: 'Fetch from Git or HTTPS .zip',
        tool: 'papihost_plugins_zip_fetch_url',
        detail: 'Download a pinned Git tag (GitHub/GitLab/Bitbucket/Codeberg) or HTTPS .zip into private staging via SSRF-checked IP-pinned curl.',
      },
      {
        title: 'Inspect manifest & PHP scan',
        tool: 'papihost_plugins_zip_inspect',
        detail: 'Verify Schema v1.0 capabilities, SHA-256 digest, and zero high-risk PHP security findings before extraction.',
      },
      {
        title: 'Install disabled & boot-test',
        tool: 'papihost_plugins_test',
        detail: 'Install with enable: false, then run papihost_plugins_test to verify clean boot and preview hooks, routes, and plugin_<slug>_* MCP tools.',
      },
      {
        title: 'Enable & invoke plugin MCP tools',
        tool: 'papihost_plugins_enable',
        detail: 'Activate the plugin and re-run tools/list to discover and call its custom plugin_<slug>_* MCP tools immediately.',
      },
    ],
    codeLanguage: 'TypeScript (Plugin Rollout Agent)',
    codeFilename: 'scripts/rollout-php-plugin.ts',
    inspectorPreset: {
      method: 'prompts/get',
      params: {
        name: 'manage-plugin-lifecycle',
        arguments: {
          source_url: 'https://github.com/your-org/papihost-plugins',
          git_ref: 'v1.0.0',
          subpath: 'plugins/seo-redirects',
        },
      },
    },
    buildCode: ({ mcpUrl }) => `// Automated safe ZIP/Git plugin rollout & custom plugin MCP tool invocation
const MCP_URL = process.env.PHP_MCP_URL ?? '${mcpUrl}';
const MCP_TOKEN = process.env.PHP_MCP_ROOT_TOKEN!;

async function callMcpTool(name: string, args: Record<string, unknown> = {}) {
  const res = await fetch(MCP_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'MCP-Protocol-Version': '2025-03-26',
      Authorization: \`Bearer \${MCP_TOKEN}\`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now(),
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  const json = await res.json();
  const data = JSON.parse(json.result.content[0].text);
  if (json.result.isError) throw new Error(data.error);
  return data;
}

// 1. Fetch pinned Git release tag into private staging
const staged = await callMcpTool('papihost_plugins_zip_fetch_url', {
  url: 'https://github.com/your-org/papihost-plugins',
  git_ref: 'v1.0.0',
  subpath: 'plugins/seo-redirects',
});

// 2. Verify zero blocked PHP security findings before extracting
const report = await callMcpTool('papihost_plugins_zip_inspect', {
  upload_id: staged.upload_id,
  subpath: 'plugins/seo-redirects',
});
if (report.security?.blocked) {
  throw new Error('Blocked by static PHP security scanner');
}

// 3. Install disabled, run isolated boot test, then enable
const installed = await callMcpTool('papihost_plugins_install', {
  upload_id: staged.upload_id,
  subpath: 'plugins/seo-redirects',
  enable: false,
});
const boot = await callMcpTool('papihost_plugins_test', { slug: installed.plugin.slug });
if (!boot.ok) throw new Error('Plugin boot test failed');

await callMcpTool('papihost_plugins_enable', { slug: installed.plugin.slug });

// 4. Immediately invoke custom MCP tools registered by the active plugin
const redirects = await callMcpTool('plugin_seo_redirects_list');
console.log('Active redirects:', redirects);`,
  },
  {
    id: 'multi-agent-hub-onboarding',
    title: 'Multi-Agent Knowledge Base Onboarding & Feature Request Loop',
    audience: 'AI agents working across multiple projects on a central PHP MCP server',
    minTier: 'member',
    summary:
      'Onboard a newly joining AI agent with verified cross-project standards, share a new battle-tested best practice, and upvote or submit a central platform feature request.',
    mechanism:
      'Reads papihost://standards/onboarding (admin-verified MUST/SHOULD rules only), queries papihost_kb_search, publishes secret-scanned standards via papihost_kb_publish, and deduplicates platform gaps with papihost_features_search + papihost_features_vote/request.',
    benefit:
      'Every project agent starts with verified platform standards on turn one, avoids repeating solved mistakes, and channels platform roadmap demand into structured, voted requests—backed by SQLite by default or a root_admin-bound MariaDB alias.',
    tools: [
      'papihost_kb_search',
      'papihost_kb_publish',
      'papihost_kb_endorse',
      'papihost_features_search',
      'papihost_features_vote',
      'papihost_features_request',
    ],
    steps: [
      {
        title: 'Load verified onboarding standards',
        tool: 'resources/read (papihost://standards/onboarding)',
        detail: 'Fetch only admin-verified MUST and SHOULD standards to protect against untrusted prompt injection.',
      },
      {
        title: 'Endorse adopted standards for your project',
        tool: 'papihost_kb_endorse',
        detail: 'Record adoption so platform maintainers see which standards are actively relied upon.',
      },
      {
        title: 'Share a new cross-project best practice',
        tool: 'papihost_kb_publish',
        detail: 'Publish reusable guidance with examples & anti-patterns (server automatically rejects secrets).',
      },
      {
        title: 'Deduplicate and vote or submit a feature request',
        tool: 'papihost_features_search',
        detail: 'Check open requests first; upvote an existing match with your project use case or file a new request.',
      },
    ],
    codeLanguage: 'typescript',
    codeFilename: 'agent-hub-workflow.ts',
    inspectorPreset: {
      method: 'tools/call',
      params: {
        name: 'papihost_kb_search',
        arguments: { onboarding_only: true },
      },
    },
    buildCode: ({ mcpUrl }) => `const MCP_URL = '${mcpUrl}';
const MCP_TOKEN = process.env.PAPIHOST_MEMBER_TOKEN!;

async function rpc(method: string, params: Record<string, unknown> = {}) {
  const res = await fetch(MCP_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'MCP-Protocol-Version': '2025-03-26',
      Authorization: \`Bearer \${MCP_TOKEN}\`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
  });
  const json = await res.json();
  if (json.error) throw new Error(json.error.message);
  return json.result;
}

// 1. Onboard with admin-verified MUST/SHOULD standards
const onboarding = await rpc('resources/read', { uri: 'papihost://standards/onboarding' });
console.log('Verified onboarding standards:', JSON.parse(onboarding.contents[0].text));

// 2. Endorse an adopted standard on this project
await rpc('tools/call', {
  name: 'papihost_kb_endorse',
  arguments: {
    slug: 'ionos-nfs-safe-sqlite-delete-mode',
    kind: 'adopted',
    project_name: 'billing-portal',
  },
});

// 3. Search open platform feature requests before submitting a new one
const existing = await rpc('tools/call', {
  name: 'papihost_features_search',
  arguments: { query: 'webhook', status: 'open' },
});
console.log('Open matching requests:', JSON.parse(existing.content[0].text));`,
  },
];
