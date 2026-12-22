import { runAgentSelfUpgrade, type AgentUpgradeStep } from './agentUpgrade';
import { listPublicHosts, recordActivity } from './hosts';
import { callPhpAgent } from './phpClient';
import { listPhpSrcFiles, readPhpSrcFile } from './phpSrc';
import type { McpTokenScope } from './security';

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export const MCP_PROTOCOL_VERSION = '2025-03-26';

export const MCP_TOOLS = [
  {
    name: 'papihost_list_hosts',
    description:
      'List all PHP shared hosting targets registered in PapiHost, including their IDs, endpoints, environments, and read-only guard state.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_host_health',
    description:
      'Inspect PHP runtime health on a target shared host: PHP version, extensions, disk free space, memory/upload limits, and opcache status.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: {
          type: 'string',
          description: 'Registered PapiHost host ID. Optional if only one host is configured.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_list_files',
    description: 'List files and directories inside the configured site_root on a PHP shared host.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        path: { type: 'string', description: 'Relative directory path (empty for site root).' },
        recursive: { type: 'boolean', description: 'List subdirectories recursively.' },
        max_depth: { type: 'integer', minimum: 0, maximum: 5, description: 'Maximum recursion depth.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_read_file',
    description: 'Read a file inside site_root on a PHP shared host (returns UTF-8 text or base64 for binary files).',
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        path: { type: 'string', description: 'Relative path to the file.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_write_file',
    description:
      'Atomically create or update a file on a PHP shared host with automatic pre-write backup snapshot.',
    inputSchema: {
      type: 'object',
      required: ['path', 'content'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        path: { type: 'string', description: 'Relative path inside site_root.' },
        content: { type: 'string', description: 'File contents (UTF-8 or base64).' },
        encoding: { type: 'string', enum: ['utf-8', 'base64'], description: 'Content encoding.' },
        backup: { type: 'boolean', description: 'Create backup before overwriting (default true).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_delete_file',
    description: 'Delete a file or directory inside site_root on a PHP shared host (backs up files first).',
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        path: { type: 'string', description: 'Relative path to remove.' },
        recursive: { type: 'boolean', description: 'Required to delete non-empty directories.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_search_files',
    description: 'Search filenames and text files inside site_root on a PHP shared host.',
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        query: { type: 'string', description: 'Case-insensitive substring to search for.' },
        path: { type: 'string', description: 'Optional subdirectory scope.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_deploy_bundle',
    description:
      'Atomically deploy multiple files in a single signed request with unified backup snapshot and OPcache invalidation.',
    inputSchema: {
      type: 'object',
      required: ['files'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        label: { type: 'string', description: 'Human-readable release label.' },
        clear_opcache: { type: 'boolean', description: 'Reset PHP OPcache after deploy (default true).' },
        files: {
          type: 'array',
          minItems: 1,
          maxItems: 200,
          items: {
            type: 'object',
            required: ['path', 'content'],
            properties: {
              path: { type: 'string' },
              content: { type: 'string' },
              encoding: { type: 'string', enum: ['utf-8', 'base64'] },
            },
          },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_stage_zip_chunk',
    description:
      'Stage a base64 chunk of a large release ZIP archive (up to 50 MB across up to 200 chunks) outside public/ before running papihost_upgrade_project_zip.',
    inputSchema: {
      type: 'object',
      required: ['chunk_index', 'total_chunks', 'chunk_base64'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        upload_id: {
          type: 'string',
          description: 'Upload ID returned by chunk 0 (omit on chunk_index 0 to create a new staged upload).',
        },
        chunk_index: { type: 'integer', minimum: 0, description: 'Zero-based sequential chunk index.' },
        total_chunks: { type: 'integer', minimum: 1, maximum: 200, description: 'Total number of chunks.' },
        chunk_base64: { type: 'string', description: 'Base64-encoded bytes for this chunk.' },
        sha256: {
          type: 'string',
          description: 'Optional expected SHA-256 hex digest verified once the final chunk completes.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_upgrade_project_zip',
    description:
      'Upload a ZIP archive (inline zip_base64 or staged upload_id) to upgrade the entire project codebase in site_root to a new version. Supports full replacement (pruning obsolete files) or merge mode, automatic single-root-folder stripping, preserved paths, dry-run diff preview, automatic full rollback snapshot, and OPcache reset.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        zip_base64: {
          type: 'string',
          description: 'Base64-encoded release ZIP archive (provide either zip_base64 or upload_id).',
        },
        upload_id: {
          type: 'string',
          description: 'Completed upload_id staged via papihost_stage_zip_chunk (alternative to zip_base64).',
        },
        version: { type: 'string', description: 'Optional release version tag (e.g. v2.0.0).' },
        label: { type: 'string', description: 'Human-readable release description.' },
        mode: {
          type: 'string',
          enum: ['replace', 'merge'],
          description:
            'replace (default): full upgrade that removes obsolete files outside preserve_paths; merge: extract/overwrite files without deleting existing files.',
        },
        strip_root: {
          type: 'boolean',
          description: 'Strip a single common top-level wrapper folder inside the ZIP (default true).',
        },
        preserve_paths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Relative paths or folders inside site_root to keep untouched (e.g. ["uploads", ".well-known"]).',
        },
        dry_run: {
          type: 'boolean',
          description: 'Preview files to create, update, delete, and preserve without writing to disk (default false).',
        },
        maintenance_mode: {
          type: 'boolean',
          description: 'Write a temporary .maintenance flag in site_root while replacing files (default false).',
        },
        health_check_url: {
          type: 'string',
          description: 'Optional public HTTPS URL to smoke-test after upgrading.',
        },
        health_check_expected_status: {
          type: 'integer',
          minimum: 200,
          maximum: 399,
          description: 'Expected HTTP status code for health_check_url (default 200).',
        },
        auto_rollback: {
          type: 'boolean',
          description: 'Automatically roll back to the pre-upgrade snapshot if health_check_url fails (default true).',
        },
        clear_opcache: { type: 'boolean', description: 'Reset PHP OPcache after upgrade (default true).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_upgrade_project_from_url',
    description:
      'Download a release ZIP directly from an allowlisted HTTPS URL (e.g. GitHub Releases or GitLab) on the PHP host and upgrade the entire project in site_root with optional SHA-256 verification, dry-run diff, maintenance mode, and smoke-check auto-rollback.',
    inputSchema: {
      type: 'object',
      required: ['url'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        url: {
          type: 'string',
          description: 'HTTPS release ZIP archive URL hosted on an allowlisted domain (e.g. github.com, gitlab.com).',
        },
        sha256: {
          type: 'string',
          description: 'Optional 64-character hex SHA-256 digest to verify the downloaded ZIP archive.',
        },
        version: { type: 'string', description: 'Optional release version tag (e.g. v2.1.0).' },
        label: { type: 'string', description: 'Human-readable release description.' },
        mode: {
          type: 'string',
          enum: ['replace', 'merge'],
          description: 'replace (default) removes obsolete files outside preserve_paths; merge keeps unrelated files.',
        },
        strip_root: {
          type: 'boolean',
          description: 'Strip a single common top-level wrapper folder inside the ZIP (default true).',
        },
        preserve_paths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Relative paths inside site_root to keep untouched (e.g. ["uploads", ".well-known"]).',
        },
        dry_run: {
          type: 'boolean',
          description: 'Download, verify, and preview diff without modifying disk (returns upload_id for commit).',
        },
        maintenance_mode: {
          type: 'boolean',
          description: 'Write a temporary .maintenance flag during file replacement (default false).',
        },
        health_check_url: {
          type: 'string',
          description: 'Optional public HTTPS URL to smoke-test after upgrading.',
        },
        health_check_expected_status: {
          type: 'integer',
          minimum: 200,
          maximum: 399,
          description: 'Expected HTTP status code for health_check_url (default 200).',
        },
        auto_rollback: {
          type: 'boolean',
          description: 'Automatically roll back to the pre-upgrade snapshot if health_check_url fails (default true).',
        },
        clear_opcache: { type: 'boolean', description: 'Reset PHP OPcache after upgrade (default true).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_list_releases',
    description:
      'List recent full-project ZIP upgrades, PHP agent upgrades, and rollbacks on a host along with the active deployed release.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum entries to return (default 30).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_upgrade_agent',
    description:
      'Push the latest bundled php-src agent code from PapiHost to a registered shared host while strictly preserving config/config.php and storage/. Supports dry_run diffing, automatic 2-step Deployer.php bootstrap for legacy hosts, and creates rollback snapshots.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        dry_run: {
          type: 'boolean',
          description: 'Compare SHA-256 hashes against the remote PHP agent without modifying files (default false).',
        },
        clear_opcache: { type: 'boolean', description: 'Reset PHP OPcache after upgrading agent files (default true).' },
        step: {
          type: 'string',
          enum: ['auto', 'bootstrap', 'full'],
          description: 'Upgrade mode: "bootstrap" updates only src/Deployer.php (Step 1), "full" sends all runtime files (Step 2), and "auto" runs Step 1 then Step 2 automatically when upgrading a legacy host.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_list_backups',
    description: 'List available backup snapshots created before file edits or bundle deployments.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_rollback_backup',
    description: 'Restore files on a PHP shared host from a previous backup snapshot ID.',
    inputSchema: {
      type: 'object',
      required: ['snapshot_id'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        snapshot_id: { type: 'string', description: 'Snapshot identifier returned by list_backups or deploy_bundle.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_query_database',
    description:
      'Inspect tables or run a parameterized PDO SQL query against the host SQLite or MySQL database.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        mode: {
          type: 'string',
          enum: ['tables', 'describe', 'query'],
          description: 'Operation mode: list tables, describe a table, or run parameterized SQL.',
        },
        table: { type: 'string', description: 'Table name when mode is describe.' },
        sql: { type: 'string', description: 'Parameterized SQL statement when mode is query.' },
        params: {
          type: 'array',
          items: { type: ['string', 'number', 'boolean', 'null'] },
          description: 'Positional bind parameters for the prepared statement.',
        },
        max_rows: { type: 'integer', minimum: 1, maximum: 500 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_tail_logs',
    description: 'Read the most recent lines from the PHP error log or PapiHost agent audit log.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        source: { type: 'string', enum: ['php', 'audit'], description: 'Log source (default php).' },
        lines: { type: 'integer', minimum: 1, maximum: 300, description: 'Number of trailing lines.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_get_php_src',
    description:
      'Retrieve the php-src shared hosting agent files bundled with PapiHost so an agent can inspect or generate deployment packages.',
    inputSchema: {
      type: 'object',
      properties: {
        file: {
          type: 'string',
          description: 'Optional relative path inside php-src (omit to list all php-src files).',
        },
      },
      additionalProperties: false,
    },
  },

  // --- Email MCP Tools ---
  {
    name: 'papihost_send_email',
    description:
      'Send an outbound email from a PHP shared host using configured SMTP relay or PHP mail(), guarded by hourly rate limits and optional recipient domain allowlists.',
    inputSchema: {
      type: 'object',
      required: ['to', 'subject'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID (optional if only one host or scoped token).' },
        to: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 25 },
          ],
          description: 'Recipient email address or array of addresses.',
        },
        cc: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' }, maxItems: 15 },
          ],
          description: 'Optional CC email address(es).',
        },
        bcc: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' }, maxItems: 15 },
          ],
          description: 'Optional BCC email address(es).',
        },
        subject: { type: 'string', description: 'Email subject line (max 200 chars).' },
        text: { type: 'string', description: 'Plain-text email body.' },
        html: { type: 'string', description: 'Optional HTML email body.' },
        reply_to: { type: 'string', description: 'Optional Reply-To email address.' },
        from_name: { type: 'string', description: 'Optional sender display name.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_list_email_logs',
    description:
      'Inspect outbound email policy (transport, hourly quota, allowed domains) and recent email delivery logs on a PHP host.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Max recent log entries (default 50).' },
      },
      additionalProperties: false,
    },
  },

  // --- Members Management MCP Tools ---
  {
    name: 'papihost_list_members',
    description:
      'List members registered on a PHP shared host along with their status, storage quotas, and live virtual workspace usage.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        search: { type: 'string', description: 'Optional search filter across member ID, name, and email.' },
        status: { type: 'string', enum: ['active', 'suspended'], description: 'Optional member status filter.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_get_member',
    description:
      'Retrieve a member profile, storage quota, and virtual workspace status (named SQLite databases and ZIP VFS summary).',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Member ID (auto-bound when using a member-scoped token).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_create_member',
    description:
      'Create a new member in the host SQLite registry and automatically provision their isolated virtual workspace (default main.sqlite + workspace.zip).',
    inputSchema: {
      type: 'object',
      required: ['email', 'name'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        id: { type: 'string', description: 'Optional custom lowercase member slug (2-48 chars).' },
        email: { type: 'string', description: 'Unique member email address.' },
        name: { type: 'string', description: 'Member display name.' },
        role: { type: 'string', enum: ['member', 'admin'], description: 'Member role (default member).' },
        status: { type: 'string', enum: ['active', 'suspended'], description: 'Initial status (default active).' },
        quota_mb: { type: 'number', minimum: 1, maximum: 250, description: 'Workspace storage quota in MB (default 25).' },
        metadata: { type: 'object', description: 'Optional JSON metadata object.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_update_member',
    description: 'Update a member profile, role, active/suspended status, quota, or metadata.',
    inputSchema: {
      type: 'object',
      required: ['member_id'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Member ID to update.' },
        name: { type: 'string' },
        email: { type: 'string' },
        role: { type: 'string', enum: ['member', 'admin'] },
        status: { type: 'string', enum: ['active', 'suspended'] },
        quota_mb: { type: 'number', minimum: 1, maximum: 250 },
        metadata: { type: 'object' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_delete_member',
    description: 'Delete a member from the registry and optionally purge their isolated SQLite and ZIP workspace files.',
    inputSchema: {
      type: 'object',
      required: ['member_id'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Member ID to remove.' },
        purge_workspace: {
          type: 'boolean',
          description: 'Remove isolated SQLite DBs and workspace.zip (default true).',
        },
      },
      additionalProperties: false,
    },
  },

  // --- Member Virtual Workspace: SQLite Databases ---
  {
    name: 'papihost_workspace_status',
    description:
      'Get storage quota usage, named SQLite database list, and ZIP VFS summary for a member virtual workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID (auto-bound for member-scoped tokens).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_db_list',
    description: 'List all named SQLite databases inside a member virtual workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_db_create',
    description: 'Create a new named SQLite database inside a member virtual workspace (subject to quota and DB limits).',
    inputSchema: {
      type: 'object',
      required: ['db_name'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        db_name: { type: 'string', description: 'Database name (lowercase letters, digits, underscores, hyphens).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_db_drop',
    description: 'Permanently delete a named SQLite database from a member virtual workspace.',
    inputSchema: {
      type: 'object',
      required: ['db_name'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        db_name: { type: 'string', description: 'Database name to drop.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_db_query',
    description:
      'List tables, describe a table schema, or execute a single parameterized SQLite query inside a member named database (defaults to "main").',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        db_name: { type: 'string', description: 'Named SQLite database (default "main").' },
        mode: {
          type: 'string',
          enum: ['tables', 'describe', 'query'],
          description: 'Operation mode: list tables, describe a table, or run parameterized SQL.',
        },
        table: { type: 'string', description: 'Table name when mode is describe.' },
        sql: { type: 'string', description: 'Single parameterized SQL statement when mode is query.' },
        params: {
          type: 'array',
          items: { type: ['string', 'number', 'boolean', 'null'] },
          description: 'Positional bind parameters for the prepared statement.',
        },
        max_rows: { type: 'integer', minimum: 1, maximum: 500 },
      },
      additionalProperties: false,
    },
  },

  // --- Member Virtual Workspace: ZIP Archive Virtual Filesystem (VFS) ---
  {
    name: 'papihost_workspace_vfs_list',
    description:
      'List files inside a member virtual workspace ZIP archive (workspace.zip), with optional folder prefix and filename search.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        prefix: { type: 'string', description: 'Optional virtual directory prefix.' },
        search: { type: 'string', description: 'Optional case-insensitive path substring filter.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_vfs_read',
    description: 'Read a file from a member ZIP archive virtual filesystem (UTF-8 text or base64 for binary).',
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        path: { type: 'string', description: 'Virtual relative file path inside workspace.zip.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_vfs_write',
    description:
      'Create or overwrite a file inside a member ZIP archive virtual filesystem (enforcing storage quotas and path confinement).',
    inputSchema: {
      type: 'object',
      required: ['path', 'content'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        path: { type: 'string', description: 'Virtual file path inside workspace.zip.' },
        content: { type: 'string', description: 'File contents (UTF-8 or base64).' },
        encoding: { type: 'string', enum: ['utf-8', 'base64'], description: 'Content encoding (default utf-8).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_vfs_delete',
    description: 'Delete a file or virtual directory prefix inside a member workspace.zip archive.',
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        path: { type: 'string', description: 'Virtual file or folder path to delete.' },
        recursive: { type: 'boolean', description: 'Set true to delete all entries under a folder prefix.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_vfs_export',
    description: 'Export a member entire virtual filesystem as a base64-encoded ZIP archive.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_vfs_import',
    description:
      'Import a base64-encoded ZIP archive into a member virtual filesystem (mode: replace or merge), validating paths, symlinks, and quotas.',
    inputSchema: {
      type: 'object',
      required: ['zip_base64'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        zip_base64: { type: 'string', description: 'Base64-encoded ZIP archive.' },
        mode: { type: 'string', enum: ['replace', 'merge'], description: 'Import mode (default replace).' },
      },
      additionalProperties: false,
    },
  },
] as const;

const MEMBER_SCOPED_WORKSPACE_TOOLS = new Set<string>([
  'papihost_get_member',
  'papihost_workspace_status',
  'papihost_workspace_db_list',
  'papihost_workspace_db_create',
  'papihost_workspace_db_drop',
  'papihost_workspace_db_query',
  'papihost_workspace_vfs_list',
  'papihost_workspace_vfs_read',
  'papihost_workspace_vfs_write',
  'papihost_workspace_vfs_delete',
  'papihost_workspace_vfs_export',
  'papihost_workspace_vfs_import',
]);

export function getPermittedToolsForScope(scope: McpTokenScope) {
  if (scope.kind === 'admin') {
    return MCP_TOOLS;
  }
  return MCP_TOOLS.filter((tool) => {
    if (MEMBER_SCOPED_WORKSPACE_TOOLS.has(tool.name)) return true;
    if (tool.name === 'papihost_send_email' && scope.allowEmail) return true;
    return false;
  });
}

export const MCP_PROMPTS = [
  {
    name: 'deploy-php-site',
    description: 'Safely inspect a shared host and deploy a multi-file PHP release with rollback verification.',
    arguments: [
      { name: 'host_id', description: 'Target PapiHost host ID', required: false },
      { name: 'release_notes', description: 'Short summary of changes to deploy', required: true },
    ],
  },
  {
    name: 'audit-shared-hosting',
    description: 'Check PHP version, extensions, disk usage, directory layout, and recent error logs on a host.',
    arguments: [{ name: 'host_id', description: 'Target PapiHost host ID', required: false }],
  },
  {
    name: 'diagnose-php-errors',
    description: 'Tail PHP error logs, locate referenced scripts, and propose a targeted fix.',
    arguments: [{ name: 'host_id', description: 'Target PapiHost host ID', required: false }],
  },
  {
    name: 'provision-member-workspace',
    description:
      'Create a member, initialize starter SQLite tables and ZIP VFS files in their virtual workspace, and send an onboarding email.',
    arguments: [
      { name: 'host_id', description: 'Target PapiHost host ID', required: false },
      { name: 'member_email', description: 'Email address of the new member', required: true },
      { name: 'member_name', description: 'Display name of the new member', required: true },
    ],
  },
  {
    name: 'inspect-member-workspace',
    description: 'Inspect a member virtual workspace quotas, named SQLite tables, and ZIP VFS files.',
    arguments: [
      { name: 'host_id', description: 'Target PapiHost host ID', required: false },
      { name: 'member_id', description: 'Member ID to inspect', required: true },
    ],
  },
  {
    name: 'upgrade-project-from-zip',
    description:
      'Safely upgrade an entire PHP project in site_root to a new version from a release ZIP archive with dry-run diffing and rollback safety.',
    arguments: [
      { name: 'host_id', description: 'Target PapiHost host ID', required: false },
      { name: 'version', description: 'Target release version (e.g. v2.0.0)', required: true },
      { name: 'preserve_paths', description: 'Comma-separated paths to preserve (e.g. uploads,media)', required: false },
    ],
  },
] as const;

function resolveHostId(
  provided: unknown,
  scope: McpTokenScope
): { hostId?: string; error?: string } {
  if (scope.kind === 'member') {
    if (typeof provided === 'string' && provided.trim().length > 0 && provided.trim() !== scope.hostId) {
      return {
        error: `Access denied: this MCP token is scoped exclusively to host "${scope.hostId}".`,
      };
    }
    return { hostId: scope.hostId };
  }

  if (typeof provided === 'string' && provided.trim().length > 0) {
    return { hostId: provided.trim() };
  }
  const hosts = listPublicHosts();
  if (hosts.length === 1) {
    return { hostId: hosts[0].id };
  }
  if (hosts.length === 0) {
    return {
      error:
        'No PHP shared hosting targets are configured in PapiHost yet. Register a host in the Hosts tab or include hosts in PAPIHOST_CONFIG.',
    };
  }
  return {
    error: `Multiple hosts are registered (${hosts.map((h) => h.id).join(', ')}). Specify host_id explicitly.`,
  };
}

function resolveMemberId(
  provided: unknown,
  scope: McpTokenScope
): { memberId?: string; error?: string } {
  if (scope.kind === 'member') {
    if (
      typeof provided === 'string' &&
      provided.trim().length > 0 &&
      provided.trim().toLowerCase() !== scope.memberId
    ) {
      return {
        error: `Access denied: this MCP token is scoped exclusively to member "${scope.memberId}".`,
      };
    }
    return { memberId: scope.memberId };
  }

  if (typeof provided === 'string' && provided.trim().length > 0) {
    return { memberId: provided.trim().toLowerCase() };
  }
  return { error: 'Missing required "member_id" argument.' };
}

function toolResult(data: unknown, isError = false) {
  return {
    content: [
      {
        type: 'text',
        text: typeof data === 'string' ? data : JSON.stringify(data, null, 2),
      },
    ],
    isError,
  };
}

function isToolPermitted(name: string, scope: McpTokenScope): boolean {
  if (scope.kind === 'admin') return true;
  if (MEMBER_SCOPED_WORKSPACE_TOOLS.has(name)) return true;
  if (name === 'papihost_send_email' && scope.allowEmail) return true;
  return false;
}

async function executeTool(
  name: string,
  args: Record<string, unknown>,
  actor: string,
  scope: McpTokenScope
): Promise<{ content: Array<{ type: string; text: string }>; isError?: boolean }> {
  if (!isToolPermitted(name, scope)) {
    return toolResult(
      {
        error: `Access denied: tool "${name}" is not permitted for this member-scoped MCP token.`,
      },
      true
    );
  }

  if (name === 'papihost_list_hosts') {
    const hosts = listPublicHosts();
    recordActivity({
      actor,
      action: 'mcp:papihost_list_hosts',
      status: 'ok',
      detail: `Returned ${hosts.length} host(s)`,
    });
    return toolResult({ count: hosts.length, hosts });
  }

  if (name === 'papihost_get_php_src') {
    const file = typeof args.file === 'string' ? args.file.trim() : '';
    if (file) {
      try {
        const found = readPhpSrcFile(file);
        if (!found) return toolResult({ error: `File not found in php-src: ${file}` }, true);
        return toolResult(found);
      } catch (err) {
        return toolResult({ error: err instanceof Error ? err.message : 'Invalid path.' }, true);
      }
    }
    const all = listPhpSrcFiles().map((f) => ({
      path: f.path,
      size: f.size,
      sha256: f.sha256,
    }));
    return toolResult({ count: all.length, files: all });
  }

  const resolved = resolveHostId(args.host_id, scope);
  if (!resolved.hostId) {
    return toolResult({ error: resolved.error }, true);
  }
  const hostId = resolved.hostId;

  // --- Email tools ---
  if (name === 'papihost_send_email') {
    const res = await callPhpAgent(
      hostId,
      'email.send',
      {
        to: args.to,
        cc: args.cc,
        bcc: args.bcc,
        subject: typeof args.subject === 'string' ? args.subject : '',
        text: typeof args.text === 'string' ? args.text : '',
        html: typeof args.html === 'string' ? args.html : '',
        reply_to: typeof args.reply_to === 'string' ? args.reply_to : '',
        from_name: typeof args.from_name === 'string' ? args.from_name : '',
        actor,
      },
      actor
    );
    return toolResult(res.ok ? res.data : { error: res.error, httpStatus: res.httpStatus }, !res.ok);
  }

  if (name === 'papihost_list_email_logs') {
    const res = await callPhpAgent(
      hostId,
      'email.logs',
      { limit: typeof args.limit === 'number' ? args.limit : 50 },
      actor
    );
    return toolResult(res.ok ? res.data : { error: res.error, httpStatus: res.httpStatus }, !res.ok);
  }

  // --- Members management tools ---
  if (name === 'papihost_list_members') {
    const res = await callPhpAgent(
      hostId,
      'members.list',
      {
        search: typeof args.search === 'string' ? args.search : '',
        status: typeof args.status === 'string' ? args.status : '',
      },
      actor
    );
    return toolResult(res.ok ? res.data : { error: res.error, httpStatus: res.httpStatus }, !res.ok);
  }

  if (name === 'papihost_get_member') {
    const resolvedMember = resolveMemberId(args.member_id, scope);
    if (!resolvedMember.memberId) {
      return toolResult({ error: resolvedMember.error }, true);
    }
    const res = await callPhpAgent(
      hostId,
      'members.get',
      { member_id: resolvedMember.memberId },
      actor
    );
    return toolResult(res.ok ? res.data : { error: res.error, httpStatus: res.httpStatus }, !res.ok);
  }

  if (name === 'papihost_create_member') {
    const res = await callPhpAgent(
      hostId,
      'members.create',
      {
        id: typeof args.id === 'string' ? args.id : undefined,
        email: typeof args.email === 'string' ? args.email : '',
        name: typeof args.name === 'string' ? args.name : '',
        role: typeof args.role === 'string' ? args.role : 'member',
        status: typeof args.status === 'string' ? args.status : 'active',
        quota_mb: typeof args.quota_mb === 'number' ? args.quota_mb : undefined,
        metadata: args.metadata && typeof args.metadata === 'object' ? args.metadata : undefined,
      },
      actor
    );
    return toolResult(res.ok ? res.data : { error: res.error, httpStatus: res.httpStatus }, !res.ok);
  }

  if (name === 'papihost_update_member') {
    const resolvedMember = resolveMemberId(args.member_id, scope);
    if (!resolvedMember.memberId) {
      return toolResult({ error: resolvedMember.error }, true);
    }
    const payload: Record<string, unknown> = { member_id: resolvedMember.memberId };
    if (typeof args.name === 'string') payload.name = args.name;
    if (typeof args.email === 'string') payload.email = args.email;
    if (typeof args.role === 'string') payload.role = args.role;
    if (typeof args.status === 'string') payload.status = args.status;
    if (typeof args.quota_mb === 'number') payload.quota_mb = args.quota_mb;
    if (args.metadata && typeof args.metadata === 'object') payload.metadata = args.metadata;
    const res = await callPhpAgent(hostId, 'members.update', payload, actor);
    return toolResult(res.ok ? res.data : { error: res.error, httpStatus: res.httpStatus }, !res.ok);
  }

  if (name === 'papihost_delete_member') {
    const resolvedMember = resolveMemberId(args.member_id, scope);
    if (!resolvedMember.memberId) {
      return toolResult({ error: resolvedMember.error }, true);
    }
    const res = await callPhpAgent(
      hostId,
      'members.delete',
      {
        member_id: resolvedMember.memberId,
        purge_workspace: args.purge_workspace !== false,
      },
      actor
    );
    return toolResult(res.ok ? res.data : { error: res.error, httpStatus: res.httpStatus }, !res.ok);
  }

  // --- Member Virtual Workspace tools (SQLite + ZIP VFS) ---
  if (name.startsWith('papihost_workspace_')) {
    const resolvedMember = resolveMemberId(args.member_id, scope);
    if (!resolvedMember.memberId) {
      return toolResult({ error: resolvedMember.error }, true);
    }
    const memberId = resolvedMember.memberId;

    const workspaceMap: Record<string, { action: string; payload: Record<string, unknown> }> = {
      papihost_workspace_status: {
        action: 'workspace.status',
        payload: { member_id: memberId },
      },
      papihost_workspace_db_list: {
        action: 'workspace.db.list',
        payload: { member_id: memberId },
      },
      papihost_workspace_db_create: {
        action: 'workspace.db.create',
        payload: {
          member_id: memberId,
          db_name: typeof args.db_name === 'string' ? args.db_name : '',
        },
      },
      papihost_workspace_db_drop: {
        action: 'workspace.db.drop',
        payload: {
          member_id: memberId,
          db_name: typeof args.db_name === 'string' ? args.db_name : '',
        },
      },
      papihost_workspace_db_query: {
        action: 'workspace.db.query',
        payload: {
          member_id: memberId,
          db_name: typeof args.db_name === 'string' && args.db_name.trim() ? args.db_name.trim() : 'main',
          mode: typeof args.mode === 'string' ? args.mode : 'tables',
          table: typeof args.table === 'string' ? args.table : '',
          sql: typeof args.sql === 'string' ? args.sql : '',
          params: Array.isArray(args.params) ? args.params : [],
          max_rows: typeof args.max_rows === 'number' ? args.max_rows : 100,
        },
      },
      papihost_workspace_vfs_list: {
        action: 'workspace.vfs.list',
        payload: {
          member_id: memberId,
          prefix: typeof args.prefix === 'string' ? args.prefix : '',
          search: typeof args.search === 'string' ? args.search : '',
        },
      },
      papihost_workspace_vfs_read: {
        action: 'workspace.vfs.read',
        payload: {
          member_id: memberId,
          path: typeof args.path === 'string' ? args.path : '',
        },
      },
      papihost_workspace_vfs_write: {
        action: 'workspace.vfs.write',
        payload: {
          member_id: memberId,
          path: typeof args.path === 'string' ? args.path : '',
          content: typeof args.content === 'string' ? args.content : '',
          encoding: args.encoding === 'base64' ? 'base64' : 'utf-8',
        },
      },
      papihost_workspace_vfs_delete: {
        action: 'workspace.vfs.delete',
        payload: {
          member_id: memberId,
          path: typeof args.path === 'string' ? args.path : '',
          recursive: Boolean(args.recursive),
        },
      },
      papihost_workspace_vfs_export: {
        action: 'workspace.vfs.export',
        payload: { member_id: memberId },
      },
      papihost_workspace_vfs_import: {
        action: 'workspace.vfs.import',
        payload: {
          member_id: memberId,
          zip_base64: typeof args.zip_base64 === 'string' ? args.zip_base64 : '',
          mode: args.mode === 'merge' ? 'merge' : 'replace',
        },
      },
    };

    const wsMapped = workspaceMap[name];
    if (!wsMapped) {
      return toolResult({ error: `Unknown workspace MCP tool: ${name}` }, true);
    }
    const res = await callPhpAgent(hostId, wsMapped.action, wsMapped.payload, actor);
    return toolResult(res.ok ? res.data : { error: res.error, httpStatus: res.httpStatus }, !res.ok);
  }

  // --- Standard host-level tools ---
  const actionMap: Record<string, { action: string; payload: Record<string, unknown> }> = {
    papihost_host_health: { action: 'health', payload: {} },
    papihost_list_files: {
      action: 'files.list',
      payload: {
        path: typeof args.path === 'string' ? args.path : '',
        recursive: Boolean(args.recursive),
        max_depth: typeof args.max_depth === 'number' ? args.max_depth : 2,
      },
    },
    papihost_read_file: {
      action: 'files.read',
      payload: { path: typeof args.path === 'string' ? args.path : '' },
    },
    papihost_write_file: {
      action: 'files.write',
      payload: {
        path: typeof args.path === 'string' ? args.path : '',
        content: typeof args.content === 'string' ? args.content : '',
        encoding: args.encoding === 'base64' ? 'base64' : 'utf-8',
        backup: args.backup !== false,
      },
    },
    papihost_delete_file: {
      action: 'files.delete',
      payload: {
        path: typeof args.path === 'string' ? args.path : '',
        recursive: Boolean(args.recursive),
      },
    },
    papihost_search_files: {
      action: 'files.search',
      payload: {
        query: typeof args.query === 'string' ? args.query : '',
        path: typeof args.path === 'string' ? args.path : '',
      },
    },
    papihost_deploy_bundle: {
      action: 'deploy.bundle',
      payload: {
        label: typeof args.label === 'string' ? args.label : 'MCP Agent Deploy',
        clear_opcache: args.clear_opcache !== false,
        files: Array.isArray(args.files) ? args.files : [],
      },
    },
    papihost_stage_zip_chunk: {
      action: 'deploy.zip.stage',
      payload: {
        upload_id: typeof args.upload_id === 'string' ? args.upload_id : '',
        chunk_index: typeof args.chunk_index === 'number' ? args.chunk_index : -1,
        total_chunks: typeof args.total_chunks === 'number' ? args.total_chunks : 0,
        chunk_base64: typeof args.chunk_base64 === 'string' ? args.chunk_base64 : '',
        sha256: typeof args.sha256 === 'string' ? args.sha256 : '',
      },
    },
    papihost_upgrade_project_zip: {
      action: 'deploy.zip',
      payload: {
        zip_base64: typeof args.zip_base64 === 'string' ? args.zip_base64 : '',
        upload_id: typeof args.upload_id === 'string' ? args.upload_id : '',
        version: typeof args.version === 'string' ? args.version : '',
        label: typeof args.label === 'string' ? args.label : '',
        mode: args.mode === 'merge' ? 'merge' : 'replace',
        strip_root: args.strip_root !== false,
        preserve_paths: Array.isArray(args.preserve_paths) ? args.preserve_paths : [],
        dry_run: Boolean(args.dry_run),
        maintenance_mode: Boolean(args.maintenance_mode),
        health_check_url: typeof args.health_check_url === 'string' ? args.health_check_url : '',
        health_check_expected_status:
          typeof args.health_check_expected_status === 'number'
            ? args.health_check_expected_status
            : 200,
        auto_rollback: args.auto_rollback !== false,
        clear_opcache: args.clear_opcache !== false,
      },
    },
    papihost_upgrade_project_from_url: {
      action: 'deploy.zip.url',
      payload: {
        url: typeof args.url === 'string' ? args.url : '',
        sha256: typeof args.sha256 === 'string' ? args.sha256 : '',
        version: typeof args.version === 'string' ? args.version : '',
        label: typeof args.label === 'string' ? args.label : '',
        mode: args.mode === 'merge' ? 'merge' : 'replace',
        strip_root: args.strip_root !== false,
        preserve_paths: Array.isArray(args.preserve_paths) ? args.preserve_paths : [],
        dry_run: Boolean(args.dry_run),
        maintenance_mode: Boolean(args.maintenance_mode),
        health_check_url: typeof args.health_check_url === 'string' ? args.health_check_url : '',
        health_check_expected_status:
          typeof args.health_check_expected_status === 'number'
            ? args.health_check_expected_status
            : 200,
        auto_rollback: args.auto_rollback !== false,
        clear_opcache: args.clear_opcache !== false,
      },
    },
    papihost_list_releases: {
      action: 'deploy.releases',
      payload: {
        limit: typeof args.limit === 'number' ? args.limit : 30,
      },
    },
    papihost_list_backups: { action: 'backups.list', payload: {} },
    papihost_rollback_backup: {
      action: 'backups.rollback',
      payload: { snapshot_id: typeof args.snapshot_id === 'string' ? args.snapshot_id : '' },
    },
    papihost_tail_logs: {
      action: 'logs.tail',
      payload: {
        source: args.source === 'audit' ? 'audit' : 'php',
        lines: typeof args.lines === 'number' ? args.lines : 80,
      },
    },
  };

  if (name === 'papihost_upgrade_agent') {
    const rawStep = typeof args.step === 'string' ? args.step : 'auto';
    const step: AgentUpgradeStep =
      rawStep === 'bootstrap' || rawStep === 'full' ? rawStep : 'auto';
    const res = await runAgentSelfUpgrade(
      hostId,
      {
        dryRun: Boolean(args.dry_run),
        clearOpcache: args.clear_opcache !== false,
        step,
      },
      actor
    );
    return toolResult(
      res.ok ? res.data : { error: res.error, httpStatus: res.httpStatus, data: res.data },
      !res.ok
    );
  }

  if (name === 'papihost_query_database') {
    const mode = typeof args.mode === 'string' ? args.mode : 'tables';
    const action = mode === 'describe' ? 'db.describe' : mode === 'query' ? 'db.query' : 'db.tables';
    const payload =
      mode === 'describe'
        ? { table: typeof args.table === 'string' ? args.table : '' }
        : mode === 'query'
          ? {
              sql: typeof args.sql === 'string' ? args.sql : '',
              params: Array.isArray(args.params) ? args.params : [],
              max_rows: typeof args.max_rows === 'number' ? args.max_rows : 100,
            }
          : {};
    const res = await callPhpAgent(hostId, action, payload, actor);
    return toolResult(res.ok ? res.data : { error: res.error, httpStatus: res.httpStatus }, !res.ok);
  }

  const mapped = actionMap[name];
  if (!mapped) {
    return toolResult({ error: `Unknown MCP tool: ${name}` }, true);
  }

  const res = await callPhpAgent(hostId, mapped.action, mapped.payload, actor);
  return toolResult(res.ok ? res.data : { error: res.error, httpStatus: res.httpStatus }, !res.ok);
}

export async function handleMcpJsonRpc(
  req: JsonRpcRequest,
  actor: string,
  scope: McpTokenScope = { kind: 'admin' }
): Promise<JsonRpcResponse | null> {
  const id = req.id !== undefined ? req.id : null;

  if (req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request.' },
    };
  }

  // Notifications have no id and require no response
  if (req.method === 'notifications/initialized' || req.method.startsWith('notifications/')) {
    return null;
  }

  const params = req.params && typeof req.params === 'object' ? req.params : {};

  switch (req.method) {
    case 'initialize': {
      const instructions =
        scope.kind === 'member'
          ? `Authenticated as member "${scope.memberId}" on host "${scope.hostId}". You may inspect and mutate your isolated SQLite databases and ZIP virtual filesystem${scope.allowEmail ? ', and send permitted outbound emails' : ''}.`
          : 'Use papihost_list_hosts to discover registered PHP shared hosting servers, then inspect health, manage files, deploy atomic bundles, query PDO databases, send emails, manage members, or operate member SQLite & ZIP virtual workspaces.';

      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
            prompts: { listChanged: false },
          },
          serverInfo: {
            name: 'papihost-mcp',
            version: '1.1.0',
          },
          instructions,
        },
      };
    }

    case 'ping':
      return { jsonrpc: '2.0', id, result: {} };

    case 'tools/list':
      return {
        jsonrpc: '2.0',
        id,
        result: { tools: getPermittedToolsForScope(scope) },
      };

    case 'tools/call': {
      const toolName = typeof params.name === 'string' ? params.name : '';
      const toolArgs =
        params.arguments && typeof params.arguments === 'object'
          ? (params.arguments as Record<string, unknown>)
          : {};
      if (!toolName) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'Missing required tool name.' },
        };
      }
      const result = await executeTool(toolName, toolArgs, actor, scope);
      return { jsonrpc: '2.0', id, result };
    }

    case 'resources/list': {
      if (scope.kind === 'member') {
        return { jsonrpc: '2.0', id, result: { resources: [] } };
      }
      const phpFiles = listPhpSrcFiles();
      const resources = [
        {
          uri: 'papihost://hosts',
          name: 'Registered PHP Shared Hosts',
          description: 'Current list of PHP shared hosting endpoints managed by PapiHost.',
          mimeType: 'application/json',
        },
        ...phpFiles.map((f) => ({
          uri: `papihost://php-src/${f.path}`,
          name: `php-src/${f.path}`,
          description: `Installable PHP agent source file (${f.size} bytes)`,
          mimeType: f.path.endsWith('.md') ? 'text/markdown' : 'text/plain',
        })),
      ];
      return { jsonrpc: '2.0', id, result: { resources } };
    }

    case 'resources/read': {
      if (scope.kind === 'member') {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32001, message: 'Host-level resources are restricted for member-scoped tokens.' },
        };
      }
      const uri = typeof params.uri === 'string' ? params.uri : '';
      if (uri === 'papihost://hosts') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [
              {
                uri,
                mimeType: 'application/json',
                text: JSON.stringify(listPublicHosts(), null, 2),
              },
            ],
          },
        };
      }
      if (uri.startsWith('papihost://php-src/')) {
        const rel = uri.slice('papihost://php-src/'.length);
        try {
          const found = readPhpSrcFile(rel);
          if (!found) {
            return { jsonrpc: '2.0', id, error: { code: -32002, message: 'Resource not found.' } };
          }
          return {
            jsonrpc: '2.0',
            id,
            result: {
              contents: [
                {
                  uri,
                  mimeType: rel.endsWith('.md') ? 'text/markdown' : 'text/plain',
                  text: found.content,
                },
              ],
            },
          };
        } catch (err) {
          return {
            jsonrpc: '2.0',
            id,
            error: {
              code: -32602,
              message: err instanceof Error ? err.message : 'Invalid resource URI.',
            },
          };
        }
      }
      return { jsonrpc: '2.0', id, error: { code: -32002, message: `Unknown resource URI: ${uri}` } };
    }

    case 'prompts/list': {
      const prompts =
        scope.kind === 'member'
          ? MCP_PROMPTS.filter((p) => p.name === 'inspect-member-workspace')
          : MCP_PROMPTS;
      return { jsonrpc: '2.0', id, result: { prompts } };
    }

    case 'prompts/get': {
      const promptName = typeof params.name === 'string' ? params.name : '';
      const promptArgs =
        params.arguments && typeof params.arguments === 'object'
          ? (params.arguments as Record<string, string>)
          : {};
      const hostHint = promptArgs.host_id ? ` on host "${promptArgs.host_id}"` : '';

      if (promptName === 'deploy-php-site' && scope.kind === 'admin') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            description: 'Safe atomic deployment workflow for PHP shared hosting.',
            messages: [
              {
                role: 'user',
                content: {
                  type: 'text',
                  text: `Verify host health${hostHint} using papihost_host_health, confirm writable site_root, then deploy changes atomically via papihost_deploy_bundle with label "${promptArgs.release_notes || 'Agent release'}". Record the returned snapshot_id for rollback safety.`,
                },
              },
            ],
          },
        };
      }

      if (promptName === 'audit-shared-hosting' && scope.kind === 'admin') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            description: 'Read-only shared hosting environment audit.',
            messages: [
              {
                role: 'user',
                content: {
                  type: 'text',
                  text: `Run papihost_host_health, papihost_list_files (depth 2), and papihost_tail_logs${hostHint}. Summarize PHP version, disk capacity, missing extensions, and any recent warnings.`,
                },
              },
            ],
          },
        };
      }

      if (promptName === 'diagnose-php-errors' && scope.kind === 'admin') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            description: 'Error log inspection and code remediation workflow.',
            messages: [
              {
                role: 'user',
                content: {
                  type: 'text',
                  text: `Call papihost_tail_logs (lines: 100)${hostHint}, read each referenced PHP script with papihost_read_file, identify the root cause, and prepare a minimal patch via papihost_write_file.`,
                },
              },
            ],
          },
        };
      }

      if (promptName === 'provision-member-workspace' && scope.kind === 'admin') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            description: 'Onboard a member with an initialized SQLite + ZIP virtual workspace and welcome email.',
            messages: [
              {
                role: 'user',
                content: {
                  type: 'text',
                  text: `Create a member${hostHint} via papihost_create_member (name: "${promptArgs.member_name || 'New Member'}", email: "${promptArgs.member_email || 'member@example.com'}"). Create a starter README.md inside their ZIP VFS using papihost_workspace_vfs_write, initialize a notes table in their main SQLite DB using papihost_workspace_db_query, and send them a welcome email with papihost_send_email.`,
                },
              },
            ],
          },
        };
      }

      if (promptName === 'inspect-member-workspace') {
        const targetMember =
          scope.kind === 'member' ? scope.memberId : promptArgs.member_id || '<member_id>';
        return {
          jsonrpc: '2.0',
          id,
          result: {
            description: 'Audit a member virtual workspace quota, SQLite databases, and ZIP VFS files.',
            messages: [
              {
                role: 'user',
                content: {
                  type: 'text',
                  text: `Call papihost_workspace_status, papihost_workspace_db_list, and papihost_workspace_vfs_list for member "${targetMember}"${hostHint}. Summarize storage quota utilization, named SQLite databases, and virtual files stored in workspace.zip.`,
                },
              },
            ],
          },
        };
      }

      if (promptName === 'upgrade-project-from-zip' && scope.kind === 'admin') {
        const version = promptArgs.version || 'vNext';
        const preserve = promptArgs.preserve_paths || 'uploads';
        return {
          jsonrpc: '2.0',
          id,
          result: {
            description: 'Full-project ZIP version upgrade with dry-run preview and rollback safety.',
            messages: [
              {
                role: 'user',
                content: {
                  type: 'text',
                  text: `Verify host health${hostHint} via papihost_host_health (confirm zip extension is loaded and host is writable). Stage large archives in chunks via papihost_stage_zip_chunk or pass zip_base64 directly to papihost_upgrade_project_zip with dry_run: true, mode: "replace", version: "${version}", and preserve_paths: ["${preserve}"]. Review the diff (to_create, to_update, to_delete, skipped_protected), then run papihost_upgrade_project_zip with dry_run: false. Save the returned snapshot_id so you can run papihost_rollback_backup immediately if post-upgrade checks fail.`,
                },
              },
            ],
          },
        };
      }

      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: `Unknown or unauthorized prompt: ${promptName}` },
      };
    }

    default:
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${req.method}` },
      };
  }
}
