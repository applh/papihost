import { EXAMPLE_PLUGINS } from '../examplePlugins';
import {
  commentOnHubFeature,
  configureHubStorage,
  createHubFeature,
  endorseHubStandard,
  exportHubStandardsBundle,
  getHubActivity,
  getHubDigest,
  getHubFeature,
  getHubOnboardingBundle,
  getHubProjectAdoptionStatus,
  getHubStandard,
  getHubStandardsBatch,
  getHubStorageStatus,
  listHubStandardTags,
  publishHubStandard,
  reviewHubStandard,
  reviewHubStandardsBatch,
  searchHubFeatures,
  searchHubStandards,
  triageHubFeature,
  voteHubFeature,
  type HubActorContext,
} from './agentHubStore';
import {
  ackHubAgentInbox,
  createHubHandoff,
  getHubCiStatus,
  getHubDigestCollabSummary,
  getHubHandoff,
  getHubProjectDoc,
  getHubProjectProfile,
  listHubAgentInbox,
  listHubCiStatuses,
  listHubHandoffs,
  listHubProjectDocs,
  listHubProjectProfiles,
  publishHubProjectDoc,
  registerHubProjectProfile,
  replyHubHandoff,
  updateHubHandoffStatus,
} from './agentHubCollabStore';
import {
  getGitHubManifest,
  getGitHubReadme,
  listGitHubTree,
  readGitHubFile,
} from './githubRepoReader';
import { runAgentSelfUpgrade, type AgentUpgradeStep } from './agentUpgrade';
import { listPublicHosts, recordActivity } from './hosts';
import {
  classifyError,
  computeToolsSchemaHash,
  DEFAULT_WORKSPACE_MAX_SINGLE_FILE_BYTES,
  DEFAULT_WORKSPACE_QUOTA_BYTES,
  enforceMcpTokenPolicy,
  getMcpSchemaChangelog,
  inferToolAnnotations,
  inferToolOutputSchema,
  MCP_LATEST_BREAKING_CHANGE_VERSION,
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  normalizeMcpArgs,
  toolError,
  toolSuccess,
  validateToolArguments,
  WORKSPACE_DISALLOWED_UPLOAD_EXTENSIONS,
  type McpTokenPolicy,
  type McpToolResultEnvelope,
} from './mcpProtocol';
import { callPhpAgent } from './phpClient';
import { listPhpSrcFiles, readPhpSrcFile } from './phpSrc';
import { buildDefaultRegistryFeed } from './pluginSigning';
import type { McpTokenScope } from './security';

export { MCP_LATEST_BREAKING_CHANGE_VERSION, MCP_PROTOCOL_VERSION, MCP_SERVER_VERSION };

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

export const MCP_TOOLS = [
  {
    name: 'papihost_whoami',
    description:
      'Inspect the authenticated MCP token identity, scope (admin or member workspace), active scoped token policy, server version, and permitted tool count.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_server_status',
    description: `Inspect PapiHost MCP Server v${MCP_SERVER_VERSION} capabilities, protocol version, registered hosts count (for admin), and optional remote PHP host health snapshot.`,
    inputSchema: {
      type: 'object',
      properties: {
        host_id: {
          type: 'string',
          description: 'Optional host ID to probe remote PHP runtime health alongside control plane status.',
        },
      },
      additionalProperties: false,
    },
  },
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
        idempotency_key: {
          type: 'string',
          description: 'Optional idempotency key to prevent duplicate sends on retries.',
        },
        sandbox: {
          type: 'boolean',
          description: 'Record the email in the delivery ledger without transmitting over SMTP/mail().',
        },
        dry_run: {
          type: 'boolean',
          description: 'Validate recipients, headers, and attachments without delivering.',
        },
        vfs_attachments: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional member VFS file paths to attach as multipart/mixed.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_email_status',
    description:
      'Look up the delivery status and metadata of a previously sent email by message_id or idempotency_key.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        message_id: { type: 'string', description: 'Delivery message ID returned by papihost_send_email.' },
        idempotency_key: { type: 'string', description: 'Idempotency key used when sending the email.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_schedules_tick',
    description:
      'Trigger a host-wide due scheduled webhook tick (processes due recurring workspace webhooks with atomic lease claims).',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'Maximum due schedules to dispatch in this tick (default 10).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_heartbeat_stats',
    description:
      'Inspect public /_heartbeat execution timestamps, success rate, cooldown state, and inter-run periodicity statistics on a PHP host.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          description: 'Maximum recent heartbeat runs to return (default 50).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_notfound_stats',
    description:
      'Inspect compacted 404 monitor metrics separated into SEO broken links, attack probes, and browser noise (plus top broken referers and burst probe alerts) on a PHP host.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        category: {
          type: 'string',
          enum: ['', 'seo', 'probe', 'noise', 'unknown'],
          description: 'Optional category filter.',
        },
        host: {
          type: 'string',
          description: 'Optional hostname filter.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 500,
          description: 'Maximum tracked 404 paths to return (default 100).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_notfound_compact',
    description:
      'Immediately drain and compact the size-capped 404 NDJSON spool into bounded notfound_stats.json on a PHP host (also runs automatically during /_heartbeat).',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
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
        auto_create: { type: 'boolean', description: 'Auto-create database if missing (default false).' },
        read_only: { type: 'boolean', description: 'Enforce SQLite query_only read-only execution.' },
        dry_run: { type: 'boolean', description: 'Execute inside a rolled-back transaction preview.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_db_query_readonly',
    description:
      'Execute a strictly read-only SQLite query (PRAGMA query_only = ON) inside a member named database.',
    inputSchema: {
      type: 'object',
      required: ['sql'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        db_name: { type: 'string', description: 'Named SQLite database (default "main").' },
        sql: { type: 'string', description: 'Read-only SQL statement (SELECT, PRAGMA, EXPLAIN, WITH).' },
        params: {
          type: 'array',
          items: { type: ['string', 'number', 'boolean', 'null'] },
          description: 'Positional bind parameters.',
        },
        max_rows: { type: 'integer', minimum: 1, maximum: 500 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_db_batch',
    description:
      'Execute up to 250 parameterized SQLite statements atomically in a single transaction with optional dry_run rollback.',
    inputSchema: {
      type: 'object',
      required: ['statements'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        db_name: { type: 'string', description: 'Named SQLite database (default "main").' },
        statements: {
          type: 'array',
          minItems: 1,
          maxItems: 250,
          items: {
            type: 'object',
            required: ['sql'],
            properties: {
              sql: { type: 'string' },
              params: { type: 'array', items: { type: ['string', 'number', 'boolean', 'null'] } },
            },
          },
          description: 'Ordered array of parameterized SQL statements to execute atomically.',
        },
        auto_create: { type: 'boolean', description: 'Auto-create database if missing (default false).' },
        dry_run: { type: 'boolean', description: 'Run inside a transaction and roll back all writes.' },
        max_rows: { type: 'integer', minimum: 1, maximum: 500 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_db_info',
    description:
      'Inspect SQLite database diagnostics: file size, page count, journal mode, schema version, FTS5 availability, tables, indexes, and row estimates.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        db_name: { type: 'string', description: 'Named SQLite database (default "main").' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_db_backup_to_vfs',
    description:
      'Create a consistent snapshot backup of a member SQLite database directly into their ZIP VFS archive.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        db_name: { type: 'string', description: 'Named SQLite database (default "main").' },
        dest_path: {
          type: 'string',
          description: 'Optional destination VFS path (defaults to backups/<db>-<timestamp>.sqlite).',
        },
      },
      additionalProperties: false,
    },
  },

  // --- Member Virtual Workspace: ZIP Archive Virtual Filesystem (VFS) ---
  {
    name: 'papihost_workspace_vfs_list',
    description:
      'List files inside a member virtual workspace ZIP archive (workspace.zip), or a cross-member granted prefix via owner_member_id.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        owner_member_id: {
          type: 'string',
          description: 'Optional owning member ID when listing via an active cross-member VFS prefix grant.',
        },
        prefix: { type: 'string', description: 'Optional virtual directory prefix.' },
        search: { type: 'string', description: 'Optional case-insensitive path substring filter.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_vfs_changes',
    description:
      'Return an incremental cursor-paginated VFS change feed (SHA-256, size, mime_type, mtime, expires_at, and soft-delete tombstones) since since_cursor or updated_since.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        owner_member_id: {
          type: 'string',
          description: 'Optional owning member ID when syncing a cross-member granted prefix.',
        },
        since_cursor: {
          type: 'string',
          description: 'Opaque monotonic change cursor from the previous sync page (e.g. "seq:42").',
        },
        updated_since: {
          type: 'string',
          description: 'Optional ISO-8601 UTC timestamp floor for changes.',
        },
        prefix: { type: 'string', description: 'Optional VFS directory prefix filter.' },
        include_deleted: {
          type: 'boolean',
          description: 'Include soft-delete tombstones in the change feed (default true).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          description: 'Page size between 1 and 200 (default 100).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_vfs_read',
    description:
      'Read a file from a member ZIP archive virtual filesystem (UTF-8 text or base64 for binary), or a cross-member granted prefix via owner_member_id.',
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        owner_member_id: {
          type: 'string',
          description: 'Optional owning member ID when reading via an active cross-member VFS prefix grant.',
        },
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
        if_match: {
          type: 'string',
          description: 'Optional expected SHA-256 ETag for optimistic concurrency (CONFLICT on mismatch).',
        },
        overwrite: {
          type: 'boolean',
          description: 'Set false to fail with CONFLICT if the target path already exists (default true).',
        },
        ttl_seconds: {
          type: 'integer',
          minimum: 1,
          description: 'Optional expiration TTL in seconds tracked in the VFS sidecar index.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_vfs_write_batch',
    description:
      'Atomically create or update up to 100 files inside a member ZIP archive virtual filesystem in a single ZipArchive flush, with dry_run preflight, quota & path-confinement validation, overwrite guards, per-file if_match ETags, and TTL expiration.',
    inputSchema: {
      type: 'object',
      required: ['files'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        files: {
          type: 'array',
          minItems: 1,
          maxItems: 100,
          description: 'Array of { path, content, encoding?, if_match?, overwrite?, ttl_seconds? } entries to write atomically.',
          items: {
            type: 'object',
            required: ['path', 'content'],
            properties: {
              path: { type: 'string', description: 'Virtual file path inside workspace.zip.' },
              content: { type: 'string', description: 'File contents (UTF-8 or base64).' },
              encoding: {
                type: 'string',
                enum: ['utf-8', 'base64'],
                description: 'Content encoding (default utf-8).',
              },
              if_match: {
                type: 'string',
                description: 'Optional per-file expected SHA-256 ETag (CONFLICT aborts entire batch).',
              },
              overwrite: {
                type: 'boolean',
                description: 'Optional per-file overwrite override (default inherits batch overwrite).',
              },
              ttl_seconds: {
                type: 'integer',
                minimum: 1,
                description: 'Optional per-file expiration TTL in seconds (1-31536000).',
              },
            },
            additionalProperties: false,
          },
        },
        overwrite: {
          type: 'boolean',
          description: 'Default overwrite behavior for all entries in the batch (default true).',
        },
        ttl_seconds: {
          type: 'integer',
          minimum: 1,
          description: 'Default expiration TTL in seconds for batch entries without a per-file ttl_seconds.',
        },
        dry_run: {
          type: 'boolean',
          description: 'Validate all paths, encodings, quotas, overwrite guards, and if_match ETags without mutating workspace.zip.',
        },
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
  {
    name: 'papihost_workspace_vfs_stat',
    description:
      'Inspect metadata for a single file inside a member ZIP VFS (size, SHA-256 ETag, MIME type, modified timestamp, and TTL expiry).',
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        owner_member_id: {
          type: 'string',
          description: 'Optional owning member ID when statting via an active cross-member VFS prefix grant.',
        },
        path: { type: 'string', description: 'Virtual file path inside workspace.zip.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_vfs_stat_batch',
    description:
      'Return O(1) metadata (exists, size, SHA-256 ETag, MIME type, mtime, expires_at) for 1 to 50 VFS paths in a single lock/open round-trip.',
    inputSchema: {
      type: 'object',
      required: ['paths'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        owner_member_id: {
          type: 'string',
          description: 'Optional owning member ID when statting via an active cross-member VFS prefix grant.',
        },
        paths: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          items: { type: 'string' },
          description: 'List of 1 to 50 virtual file paths to inspect.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_vfs_move',
    description:
      'Atomically rename or move a file inside a member ZIP VFS with optional overwrite guard and metadata preservation.',
    inputSchema: {
      type: 'object',
      required: ['from_path', 'to_path'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        from_path: { type: 'string', description: 'Existing virtual file path.' },
        to_path: { type: 'string', description: 'Destination virtual file path.' },
        overwrite: { type: 'boolean', description: 'Allow overwriting an existing destination file (default false).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_vfs_copy',
    description:
      'Atomically copy a file server-side inside workspace.zip with quota enforcement, active-extension checks, optional ttl_seconds, if_match ETag guard, overwrite, and dry_run.',
    inputSchema: {
      type: 'object',
      required: ['source_path', 'dest_path'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        source_path: { type: 'string', description: 'Existing source virtual path inside workspace.zip.' },
        dest_path: { type: 'string', description: 'Target virtual path inside workspace.zip.' },
        overwrite: { type: 'boolean', description: 'Allow replacing an existing file at dest_path (default true).' },
        if_match: { type: 'string', description: 'Optional SHA-256 ETag precondition checked against existing dest_path.' },
        ttl_seconds: { type: 'integer', minimum: 1, description: 'Optional expiration TTL in seconds (1-31536000).' },
        dry_run: { type: 'boolean', description: 'Validate paths, quota headroom, overwrite, and if_match without modifying workspace.zip.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_vfs_search',
    description:
      'Search inside text files in a member ZIP VFS by substring with optional prefix filter and max match cap.',
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        query: { type: 'string', description: 'Case-insensitive text substring to search for.' },
        prefix: { type: 'string', description: 'Optional directory prefix filter.' },
        max_matches: { type: 'integer', minimum: 1, maximum: 200, description: 'Maximum matches to return (default 50).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_vfs_presign_download',
    description:
      'Mint a short-lived HMAC-SHA256 presigned download URL for a file inside a member ZIP VFS with optional safe inline preview headers (PNG/JPEG/WEBP/PDF only).',
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        owner_member_id: {
          type: 'string',
          description: 'Optional owning member ID when presigning via an active cross-member VFS prefix grant.',
        },
        path: { type: 'string', description: 'Virtual file path inside workspace.zip.' },
        expires_in_seconds: { type: 'integer', minimum: 30, maximum: 86400, description: 'Signature validity in seconds (default 900).' },
        ttl_seconds: { type: 'integer', minimum: 10, maximum: 86400, description: 'Alias for expires_in_seconds.' },
        disposition: {
          type: 'string',
          enum: ['attachment', 'inline'],
          description: 'Safe inline preview headers are allowlisted strictly for PNG, JPEG, WEBP, and PDF.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_vfs_presign_download_batch',
    description:
      'Generate 1 to 50 short-lived HMAC-SHA256 presigned download URLs in a single round-trip with per-entry status isolation and optional safe inline preview headers.',
    inputSchema: {
      type: 'object',
      required: ['entries'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        owner_member_id: {
          type: 'string',
          description: 'Optional owning member ID when presigning via an active cross-member VFS prefix grant.',
        },
        entries: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          description: 'Array of 1 to 50 { path, expires_in_seconds?, disposition? } objects (bare path strings also accepted).',
          items: {
            type: 'object',
            required: ['path'],
            properties: {
              path: { type: 'string' },
              expires_in_seconds: { type: 'integer', minimum: 30, maximum: 86400 },
              disposition: { type: 'string', enum: ['attachment', 'inline'] },
            },
          },
        },
        expires_in_seconds: { type: 'integer', minimum: 30, maximum: 86400, description: 'Default signature TTL in seconds (default 900).' },
        disposition: { type: 'string', enum: ['attachment', 'inline'], description: 'Default disposition (inline only for PNG/JPEG/WEBP/PDF).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_vfs_presign_upload',
    description:
      'Mint a short-lived HMAC-SHA256 presigned streaming binary upload URL (PUT/POST /workspace/{member_id}/upload) with magic-byte validation, active-content blocking, mid-stream quota enforcement, and optional SHA-256 verification.',
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        path: { type: 'string', description: 'Target virtual file path inside workspace.zip.' },
        expires_in_seconds: { type: 'integer', minimum: 30, maximum: 86400, description: 'Signature validity in seconds (default 900).' },
        ttl_seconds: { type: 'integer', minimum: 30, maximum: 86400, description: 'Alias for expires_in_seconds.' },
        max_bytes: { type: 'integer', minimum: 1, description: 'Optional maximum allowed upload size in bytes.' },
        expected_sha256: { type: 'string', description: 'Optional 64-character lowercase hex SHA-256 digest.' },
        overwrite: { type: 'boolean', description: 'Allow replacing an existing file at path (default true).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_vfs_presign_upload_batch',
    description:
      'Generate 1 to 50 short-lived HMAC-SHA256 presigned streaming binary upload URLs in a single round-trip with per-entry extension/quota validation.',
    inputSchema: {
      type: 'object',
      required: ['entries'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        entries: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          description: 'Array of 1 to 50 { path, expires_in_seconds?, max_bytes?, expected_sha256?, overwrite? } objects (bare path strings also accepted).',
          items: {
            type: 'object',
            required: ['path'],
            properties: {
              path: { type: 'string' },
              expires_in_seconds: { type: 'integer', minimum: 30, maximum: 86400 },
              max_bytes: { type: 'integer', minimum: 1 },
              expected_sha256: { type: 'string' },
              overwrite: { type: 'boolean' },
            },
          },
        },
        expires_in_seconds: { type: 'integer', minimum: 30, maximum: 86400, description: 'Default signature TTL in seconds (default 900).' },
        max_bytes: { type: 'integer', minimum: 1, description: 'Default maximum upload size in bytes per entry.' },
        overwrite: { type: 'boolean', description: 'Default overwrite behavior (default true).' },
      },
      additionalProperties: false,
    },
  },

  // --- Member Virtual Workspace: Revocable Share Links & Cross-Member Read Grants (v1.7.0) ---
  {
    name: 'papihost_workspace_share_create',
    description:
      'Create a revocable HMAC-SHA256 external share link (with optional max_downloads and safe inline preview) or a scoped read-only cross-member VFS prefix grant.',
    inputSchema: {
      type: 'object',
      required: ['path_or_prefix'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Owning member ID (auto-pinned for member tokens).' },
        path_or_prefix: {
          type: 'string',
          description: 'Single VFS file path (for external link shares) or directory/file prefix (for cross-member grants).',
        },
        target_member_id: {
          type: 'string',
          description: 'Optional active member ID to grant read-only prefix access; omit to mint an external revocable HMAC link.',
        },
        expires_in_seconds: {
          type: 'integer',
          minimum: 30,
          maximum: 2592000,
          description: 'Share lifetime in seconds (30 to 2592000; default 3600 for links, 86400 for member grants).',
        },
        max_downloads: {
          type: 'integer',
          minimum: 1,
          maximum: 100000,
          description: 'Optional atomic download cap (1 to 100000) for external link shares.',
        },
        disposition: {
          type: 'string',
          enum: ['attachment', 'inline'],
          description: 'Download disposition for external link shares (inline allowlisted strictly for PNG, JPEG, WEBP, PDF).',
        },
        label: { type: 'string', description: 'Optional human-readable label (max 120 chars).' },
        dry_run: { type: 'boolean', description: 'Validate target and preview share metadata without persisting.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_share_list',
    description:
      'List revocable external share links owned by this member and/or cross-member VFS read grants owned or received.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        scope: {
          type: 'string',
          enum: ['owned', 'received', 'all'],
          description: 'Filter by owned shares, received cross-member grants, or all (default all).',
        },
        status: {
          type: 'string',
          enum: ['active', 'all'],
          description: 'Show only active shares or include revoked/expired/exhausted history (default active).',
        },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Maximum records returned (default 100).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_share_revoke',
    description:
      'Immediately revoke an owned revocable share link or cross-member VFS prefix read grant by share_id.',
    inputSchema: {
      type: 'object',
      required: ['share_id'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Owning member ID.' },
        share_id: { type: 'string', description: 'Share identifier (shr_...) to revoke immediately.' },
        dry_run: { type: 'boolean', description: 'Preview share revocation without modifying state.' },
      },
      additionalProperties: false,
    },
  },

  // --- Member Virtual Workspace: Key-Value Store (KV) ---
  {
    name: 'papihost_workspace_kv_get',
    description: 'Read a key from a member isolated SQLite key-value store (respecting TTL expiration).',
    inputSchema: {
      type: 'object',
      required: ['key'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        key: { type: 'string', description: 'Key name.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_kv_set',
    description: 'Store a string or JSON value in a member key-value store with optional TTL expiration.',
    inputSchema: {
      type: 'object',
      required: ['key', 'value'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        key: { type: 'string', description: 'Key name.' },
        value: { description: 'Value to store (string, number, boolean, array, or object).' },
        ttl_seconds: { type: 'integer', minimum: 1, description: 'Optional TTL expiration in seconds.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_kv_incr',
    description: 'Atomically increment an integer counter in a member key-value store with optional fixed or sliding TTL.',
    inputSchema: {
      type: 'object',
      required: ['key'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        key: { type: 'string', description: 'Counter key name.' },
        by: { type: 'integer', description: 'Delta to add (default 1, may be negative).' },
        ttl_seconds: { type: 'integer', minimum: 1, description: 'Optional TTL expiration in seconds.' },
        ttl_mode: { type: 'string', enum: ['fixed', 'sliding'], description: 'TTL refresh policy (default fixed).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_kv_delete',
    description: 'Delete a key from a member isolated key-value store.',
    inputSchema: {
      type: 'object',
      required: ['key'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        key: { type: 'string', description: 'Key name to delete.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_kv_list',
    description: 'List active keys in a member key-value store with optional prefix filter and cursor pagination.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        prefix: { type: 'string', description: 'Optional key prefix filter.' },
        limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Maximum entries (default 100).' },
        cursor: { type: 'string', description: 'Optional pagination cursor.' },
      },
      additionalProperties: false,
    },
  },

  // --- Member Virtual Workspace: Scheduled Webhooks & Outbound Webhooks ---
  {
    name: 'papihost_workspace_schedule_create',
    description:
      'Register a recurring HTTPS webhook schedule for a member workspace with optional idempotency_key deduplication, HMAC-SHA256 signing_secret, max_retries dead-letter threshold, and dry_run.',
    inputSchema: {
      type: 'object',
      required: ['url'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        name: { type: 'string', description: 'Human-readable schedule name.' },
        cron: { type: 'string', description: '5-field UTC cron expression (e.g. "0 * * * *").' },
        interval_seconds: { type: 'integer', minimum: 60, description: 'Alternative fixed interval in seconds (>= 60).' },
        url: { type: 'string', description: 'Public HTTPS webhook target URL (SSRF-guarded).' },
        method: { type: 'string', enum: ['POST', 'PUT', 'PATCH', 'GET'], description: 'HTTP method (default POST).' },
        headers: { type: 'object', description: 'Optional custom HTTP headers.' },
        payload: { description: 'Optional JSON body payload.' },
        signing_secret: { type: 'string', description: 'Optional HMAC-SHA256 secret stored encrypted at rest.' },
        idempotency_key: {
          type: 'string',
          description: 'Optional unique key per member (1-128 chars) to deduplicate retried create calls.',
        },
        enabled: { type: 'boolean', description: 'Whether the schedule starts active (default true; false starts paused).' },
        max_retries: {
          type: 'integer',
          minimum: 0,
          maximum: 10,
          description: 'Consecutive failure threshold (0-10, default 3) before transitioning to dead_letter.',
        },
        dry_run: { type: 'boolean', description: 'Validate and preview deduplication without persisting.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_schedule_list',
    description:
      'List recurring webhook schedules configured inside a member workspace with optional status filter (all, active, paused, dead_letter) and status counts.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        status: {
          type: 'string',
          enum: ['all', 'active', 'paused', 'dead_letter'],
          description: 'Optional status filter (default "all").',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_schedule_delete',
    description: 'Delete a recurring webhook schedule from a member workspace.',
    inputSchema: {
      type: 'object',
      required: ['schedule_id'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        schedule_id: { type: 'string', description: 'Schedule ID to delete.' },
        dry_run: { type: 'boolean', description: 'Preview deletion without mutating.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_schedule_runs',
    description: 'List execution history and HTTP status codes for a member workspace webhook schedule.',
    inputSchema: {
      type: 'object',
      required: ['schedule_id'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        schedule_id: { type: 'string', description: 'Schedule ID to inspect.' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Max recent runs (default 25).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_schedule_run_now',
    description:
      'Immediately trigger a member workspace webhook schedule outside its normal cadence, with optional reset_dead_letter and dry_run.',
    inputSchema: {
      type: 'object',
      required: ['schedule_id'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        schedule_id: { type: 'string', description: 'Schedule ID to execute immediately.' },
        reset_dead_letter: {
          type: 'boolean',
          description: 'When true, resets attempts to 0 and clears dead_letter status before executing.',
        },
        dry_run: { type: 'boolean', description: 'Preview execution state without dispatching HTTP traffic.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_schedule_replay',
    description:
      'Reset a dead_letter (or paused) scheduled webhook back to active with attempts=0 while preserving schedule ID and run history, with optional run_immediately and dry_run.',
    inputSchema: {
      type: 'object',
      required: ['schedule_id'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        schedule_id: { type: 'string', description: 'Schedule ID to replay/reset.' },
        run_immediately: {
          type: 'boolean',
          description: 'When true, immediately executes the webhook after resetting dead_letter state.',
        },
        dry_run: { type: 'boolean', description: 'Preview the replay/reset without mutating state or dispatching.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_webhook_send',
    description:
      'Send a one-off SSRF-guarded outbound HTTPS webhook from a member workspace with optional HMAC-SHA256 signature.',
    inputSchema: {
      type: 'object',
      required: ['url'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: { type: 'string', description: 'Target member ID.' },
        url: { type: 'string', description: 'Public HTTPS webhook target URL.' },
        method: { type: 'string', enum: ['POST', 'PUT', 'GET'], description: 'HTTP method (default POST).' },
        headers: { type: 'object', description: 'Optional custom HTTP headers.' },
        payload: { description: 'Optional JSON payload.' },
        signing_secret: { type: 'string', description: 'Optional HMAC-SHA256 signing secret.' },
      },
      additionalProperties: false,
    },
  },

  // --- Multi-Domain Hosting MCP Tools (Admin Scope Only) ---
  {
    name: 'papihost_domains_list',
    description:
      'List dynamically managed multi-domain configurations served by a PHP shared host (single_html, proxy, zip_site, and plugin_site modes).',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        search: {
          type: 'string',
          description: 'Optional hostname, alias, docroot, source URL, plugin slug, or target URL filter.',
        },
        mode: {
          type: 'string',
          enum: ['single_html', 'proxy', 'zip_site', 'plugin_site', ''],
          description: 'Optional domain hosting mode filter.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_domains_get',
    description:
      'Fetch configuration details (and optional HTML body) for a managed domain on a PHP shared host.',
    inputSchema: {
      type: 'object',
      required: ['host'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        host: { type: 'string', description: 'Primary domain hostname (e.g. launch.example.com).' },
        include_html: {
          type: 'boolean',
          description: 'Include raw HTML content when in single_html mode.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_domains_upsert',
    description:
      'Create or update a managed domain in single_html, proxy, zip_site, or plugin_site mode, compile the OPcache registry, and purge stale cache.',
    inputSchema: {
      type: 'object',
      required: ['host', 'mode'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        host: { type: 'string', description: 'Primary domain hostname.' },
        mode: { type: 'string', enum: ['single_html', 'proxy', 'zip_site', 'plugin_site'] },
        enabled: { type: 'boolean' },
        aliases: { type: 'array', items: { type: 'string' } },
        canonical_redirect: {
          type: 'boolean',
          description: 'Redirect alias hostnames to primary host with 301.',
        },
        cache_public: { type: 'boolean' },
        cache_ttl_sec: { type: 'integer', minimum: 0, maximum: 2592000 },
        seo_allow_bots: { type: 'boolean' },
        html: {
          type: 'string',
          description: 'Optional Single-HTML body to publish immediately in single_html mode.',
        },
        proxy_target_url: {
          type: 'string',
          description: 'Validated https:// or http:// origin URL for proxy mode.',
        },
        proxy_path_mode: { type: 'string', enum: ['passthrough', 'root_only'] },
        proxy_rewrite_redirects: { type: 'boolean' },
        proxy_timeout_sec: { type: 'integer', minimum: 1, maximum: 25 },
        proxy_max_bytes: { type: 'integer', minimum: 1024, maximum: 10485760 },
        zip_spa_fallback: {
          type: 'boolean',
          description: 'Fallback extensionless 404 routes to <zip_docroot>/index.html in zip_site or plugin_site mode.',
        },
        plugin_slug: {
          type: 'string',
          description: 'Installed Site App plugin slug for plugin_site mode.',
        },
        plugin_version: {
          type: 'string',
          description: 'Optional pinned SemVer version of the Site App plugin.',
        },
        plugin_mount_prefix: {
          type: 'string',
          description: 'Clean API route mount prefix on the domain (default "/api").',
        },
        plugin_dynamic_fallback: {
          type: 'boolean',
          description: 'Invoke plugin front_site.not_found hook when static files do not match.',
        },
        plugin_cache_html: {
          type: 'boolean',
          description: 'Opt in to Tier-1 Apache caching for static HTML pages in plugin_site mode (default false).',
        },
        plugin_isolated_storage: {
          type: 'string',
          enum: ['per_domain', 'shared'],
          description: 'Storage isolation mode (default "per_domain").',
        },
        plugin_safe_mode_static_fallback: {
          type: 'boolean',
          description: 'Serve static site.zip assets if plugin safe mode or circuit breaker trips (default false -> 503).',
        },
        notes: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_domains_delete',
    description:
      'Delete a managed domain, remove its stored HTML and site.zip archive, purge its public cache, and recompile DomainRegistry.',
    inputSchema: {
      type: 'object',
      required: ['host'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        host: { type: 'string', description: 'Primary domain hostname to remove.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_domains_get_html',
    description: 'Read the stored Single-HTML document for a managed domain.',
    inputSchema: {
      type: 'object',
      required: ['host'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        host: { type: 'string', description: 'Primary domain hostname.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_domains_set_html',
    description:
      'Atomically update the Single-HTML document for a managed domain and purge cached files.',
    inputSchema: {
      type: 'object',
      required: ['host', 'html'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        host: { type: 'string', description: 'Primary domain hostname.' },
        html: { type: 'string', description: 'Complete HTML document contents.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_domains_purge_cache',
    description:
      'Purge cached public files for a specific managed domain (or all managed domains if host is omitted).',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        host: {
          type: 'string',
          description: 'Optional hostname; omit to purge all managed domains.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_domains_test_proxy',
    description:
      'Run a safe outbound diagnostic probe against an upstream proxy URL (validating DNS, IP safety, status, and latency).',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        proxy_target_url: { type: 'string', description: 'Upstream http/https URL to probe.' },
        host: { type: 'string', description: 'Optional existing proxy hostname to probe.' },
        timeout_sec: { type: 'integer', minimum: 1, maximum: 15, description: 'Timeout in seconds (1-15).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_domains_zip_stage',
    description:
      'Stage a sequential base64 chunk of a site ZIP archive outside public/ for inspection and publishing to a zip_site domain.',
    inputSchema: {
      type: 'object',
      required: ['chunk_index', 'total_chunks', 'chunk_base64'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        upload_id: {
          type: 'string',
          description: 'Staged upload ID (dzip_...); omit on chunk_index 0 to allocate a new ID.',
        },
        chunk_index: { type: 'integer', minimum: 0, description: 'Zero-based sequential chunk index.' },
        total_chunks: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          description: 'Total number of chunks (1-200).',
        },
        chunk_base64: { type: 'string', description: 'Base64-encoded chunk bytes.' },
        sha256: {
          type: 'string',
          description: 'Optional expected 64-char hex SHA-256 checksum verified on the final chunk.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_domains_zip_fetch_url',
    description:
      'Safely download a site ZIP archive from a GitHub repository URL (repo, /tree/<branch>[/<folder>], or release ZIP) or any public HTTPS .zip URL into private staging and inspect its folder tree.',
    inputSchema: {
      type: 'object',
      required: ['url'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        url: { type: 'string', description: 'Public HTTPS GitHub repository URL or direct .zip URL.' },
        branch: { type: 'string', description: 'Optional GitHub branch, tag, or commit ref override.' },
        sha256: {
          type: 'string',
          description: 'Optional expected 64-char hex SHA-256 digest of the downloaded archive.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_domains_zip_inspect',
    description:
      'Inspect folders, candidate index.html document roots, file counts, and static-only security warnings inside a staged upload_id or already-published zip_site domain.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        upload_id: { type: 'string', description: 'Completed staged upload ID (dzip_...).' },
        host: {
          type: 'string',
          description: 'Existing zip_site hostname to inspect its published site.zip archive.',
        },
        zip_docroot: {
          type: 'string',
          description: 'Optional relative folder inside the archive to inspect specifically.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_domains_zip_publish',
    description:
      'Validate a selected folder as zip_docroot, atomically publish a staged ZIP archive to storage/domains/<host>/site.zip, update SQLite, purge public cache, and recompile OPcache DomainRegistry.',
    inputSchema: {
      type: 'object',
      required: ['host', 'upload_id'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        host: { type: 'string', description: 'Primary domain hostname (e.g. site.example.com).' },
        upload_id: {
          type: 'string',
          description: 'Completed staged upload ID (dzip_...) returned by stage or fetch_url.',
        },
        zip_docroot: {
          type: 'string',
          description: 'Relative folder inside the ZIP to serve as document root (empty string for archive root).',
        },
        zip_spa_fallback: {
          type: 'boolean',
          description: 'Serve <zip_docroot>/index.html on extensionless 404 routes for SPAs.',
        },
        enabled: { type: 'boolean' },
        aliases: { type: 'array', items: { type: 'string' } },
        canonical_redirect: { type: 'boolean' },
        cache_public: { type: 'boolean' },
        cache_ttl_sec: { type: 'integer', minimum: 0, maximum: 2592000 },
        seo_allow_bots: { type: 'boolean' },
        notes: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_domains_zip_set_docroot',
    description:
      'Instantly switch the active zip_docroot folder (and/or zip_spa_fallback) on an existing zip_site domain without re-uploading site.zip, purging caches and recompiling DomainRegistry.',
    inputSchema: {
      type: 'object',
      required: ['host', 'zip_docroot'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        host: { type: 'string', description: 'Existing zip_site domain hostname.' },
        zip_docroot: {
          type: 'string',
          description: 'New relative folder inside site.zip to serve as document root (empty string for archive root).',
        },
        zip_spa_fallback: { type: 'boolean', description: 'Optional SPA fallback toggle update.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_domains_plugin_site_deploy',
    description:
      'Deploy a Site App plugin ZIP (upload_id, zip_base64, url, or git_url) directly to a managed domain in plugin_site mode with static-first 1-inode site.zip serving, clean /api/* mount, per-domain SQLite isolation, and pre-upgrade snapshots.',
    inputSchema: {
      type: 'object',
      required: ['host'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        host: { type: 'string', description: 'Primary domain hostname (e.g. app.example.com).' },
        upload_id: { type: 'string', description: 'Staged plugin upload ID (pzip_...).' },
        zip_base64: { type: 'string', description: 'Base64-encoded Site App plugin ZIP archive.' },
        url: { type: 'string', description: 'Direct HTTPS .zip URL.' },
        git_url: { type: 'string', description: 'HTTPS Git repository URL (GitHub/GitLab/Bitbucket/Codeberg).' },
        ref: { type: 'string', description: 'Optional Git branch or tag.' },
        subpath: { type: 'string', description: 'Optional subdirectory inside repository containing plugin.json.' },
        sha256: { type: 'string', description: 'Optional 64-char hex SHA-256 checksum.' },
        credential_id: { type: 'string', description: 'Optional server-side Git credential profile ID.' },
        signature: { type: 'string', description: 'Optional detached Ed25519 signature.' },
        signature_key_id: { type: 'string', description: 'Optional Ed25519 public key ID.' },
        mount_prefix: { type: 'string', description: 'Clean API route mount prefix (default from manifest or "/api").' },
        dynamic_fallback: { type: 'boolean', description: 'Enable opt-in front_site.not_found SSR fallback.' },
        cache_html: { type: 'boolean', description: 'Allow Tier-1 Apache caching for static HTML (default false).' },
        isolated_storage: { type: 'string', enum: ['per_domain', 'shared'], description: 'Storage isolation mode.' },
        safe_mode_static_fallback: { type: 'boolean', description: 'Serve static assets if safe mode triggers (default false).' },
        spa_fallback: { type: 'boolean', description: 'Serve index.html on extensionless 404 routes.' },
        enabled: { type: 'boolean' },
        aliases: { type: 'array', items: { type: 'string' } },
        canonical_redirect: { type: 'boolean' },
        cache_public: { type: 'boolean' },
        cache_ttl_sec: { type: 'integer', minimum: 0, maximum: 2592000 },
        seo_allow_bots: { type: 'boolean' },
        notes: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_domains_plugin_site_bind',
    description:
      'Bind a managed domain in plugin_site mode to an already-installed Site App plugin (and optional pinned SemVer version) with isolated per-domain storage and pre-upgrade SQLite snapshots.',
    inputSchema: {
      type: 'object',
      required: ['host', 'plugin_slug'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        host: { type: 'string', description: 'Primary domain hostname.' },
        plugin_slug: { type: 'string', description: 'Installed Site App plugin slug.' },
        plugin_version: { type: 'string', description: 'Optional pinned SemVer version (defaults to installed version).' },
        mount_prefix: { type: 'string', description: 'Clean API route mount prefix (default "/api").' },
        dynamic_fallback: { type: 'boolean', description: 'Enable opt-in front_site.not_found SSR fallback.' },
        cache_html: { type: 'boolean', description: 'Allow Tier-1 Apache caching for static HTML (default false).' },
        isolated_storage: { type: 'string', enum: ['per_domain', 'shared'] },
        safe_mode_static_fallback: { type: 'boolean' },
        spa_fallback: { type: 'boolean' },
        enabled: { type: 'boolean' },
        aliases: { type: 'array', items: { type: 'string' } },
        canonical_redirect: { type: 'boolean' },
        cache_public: { type: 'boolean' },
        cache_ttl_sec: { type: 'integer', minimum: 0, maximum: 2592000 },
        seo_allow_bots: { type: 'boolean' },
        notes: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_domains_plugin_site_rollback',
    description:
      'Atomically roll back a plugin_site domain to its previously pinned plugin version, purge public caches, and recompile DomainRegistry.',
    inputSchema: {
      type: 'object',
      required: ['host'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        host: { type: 'string', description: 'Managed plugin_site domain hostname.' },
      },
      additionalProperties: false,
    },
  },

  // --- Domain Forms MCP Tools (Admin Scope Only) ---
  {
    name: 'papihost_forms_schema',
    description:
      'Return the PapiHost Domain Form JSON Schema v1.0 metadata, supported field types, operators, action types, ZIP/proxy file path conventions, and a starter template.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_forms_capabilities',
    description:
      'Inspect configured email_aliases, webhook_aliases, rate-limit caps, and Form Builder mount path on a PHP host (never exposes raw recipient addresses or secrets).',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_forms_validate',
    description:
      'Validate a candidate PapiHost Domain Form JSON v1.0 specification and return normalized JSON, stripped public projection, or detailed schema errors.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        spec: {
          type: 'object',
          description: 'Form JSON object to validate (provide either spec or spec_json).',
        },
        spec_json: { type: 'string', description: 'Raw JSON string to validate.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_forms_list',
    description:
      'List all active forms for a managed domain across admin overrides, .papihost/forms/*.json inside site.zip, and synced proxy forms, including submission counts.',
    inputSchema: {
      type: 'object',
      required: ['host'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        host: { type: 'string', description: 'Managed domain hostname.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_forms_get',
    description:
      'Fetch a single domain form definition, its resolution source, public projection, and <papihost-form> HTML embed snippet.',
    inputSchema: {
      type: 'object',
      required: ['host', 'form_id'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        host: { type: 'string', description: 'Managed domain hostname.' },
        form_id: { type: 'string', description: 'Form slug identifier (e.g. contact).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_forms_upsert',
    description:
      'Validate and atomically attach or override a Domain Form JSON specification on a managed domain (zip_site, proxy, or single_html) and purge stale public cache.',
    inputSchema: {
      type: 'object',
      required: ['host'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        host: { type: 'string', description: 'Managed domain hostname.' },
        spec: { type: 'object', description: 'Validated Domain Form JSON v1.0 object.' },
        spec_json: { type: 'string', description: 'Alternative raw JSON string.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_forms_delete',
    description:
      'Delete a stored form override (and optionally synced proxy form cache) from a managed domain.',
    inputSchema: {
      type: 'object',
      required: ['host', 'form_id'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        host: { type: 'string', description: 'Managed domain hostname.' },
        form_id: { type: 'string', description: 'Form slug identifier to remove.' },
        include_synced: {
          type: 'boolean',
          description: 'Also remove synced proxy form cache (default false).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_forms_sync',
    description:
      'Discover and validate .papihost/forms/*.json from site.zip (for zip_site) or fetch safely via ProxySecurityGuard from the upstream origin (for proxy domains).',
    inputSchema: {
      type: 'object',
      required: ['host'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        host: { type: 'string', description: 'Managed domain hostname.' },
        form_ids: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Optional explicit form IDs to sync from a proxy origin if /.papihost/forms/index.json is absent.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_forms_submissions',
    description:
      "Read paginated form submissions stored in a domain's isolated per-domain SQLite database (storage/domains/<host>/forms.sqlite).",
    inputSchema: {
      type: 'object',
      required: ['host'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        host: { type: 'string', description: 'Managed domain hostname.' },
        form_id: { type: 'string', description: 'Optional form_id filter.' },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          description: 'Maximum submissions to return (1-200, default 50).',
        },
        offset: { type: 'integer', minimum: 0, description: 'Pagination offset (default 0).' },
      },
      additionalProperties: false,
    },
  },

  // --- ZIP Plugin Ecosystem MCP Tools (Admin Scope Only) ---
  {
    name: 'papihost_plugins_schema',
    description:
      'Return the PapiHost Plugin Manifest v1.0 schema metadata, supported capabilities, lifecycle hooks, and starter plugin.json template.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_plugins_capabilities',
    description:
      'Inspect plugin subsystem limits, safe_mode status, allowed remote ZIP hosts, and static PHP scanner enforcement on a PHP host.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_plugins_validate',
    description:
      'Validate a candidate plugin.json v1.0 manifest and optionally run the static PHP security scanner on plugin.php source code.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        manifest: { type: 'object', description: 'plugin.json object to validate.' },
        manifest_json: { type: 'string', description: 'Raw plugin.json string to validate.' },
        php_code: { type: 'string', description: 'Optional plugin.php source code to scan.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_plugins_list',
    description:
      'List installed ZIP plugins on a PHP host, including versions, enabled status, safe_mode state, and active plugin-registered MCP tools.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        status: { type: 'string', enum: ['all', 'enabled', 'disabled'], description: 'Status filter.' },
        search: { type: 'string', description: 'Optional slug, name, or description search.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_plugins_get',
    description:
      'Fetch full details (manifest, settings, scan report, and recent lifecycle audit events) for an installed plugin.',
    inputSchema: {
      type: 'object',
      required: ['slug'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        slug: { type: 'string', description: 'Installed plugin slug.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_plugins_zip_stage',
    description:
      'Stage a sequential base64 chunk of a plugin ZIP archive outside public/ (storage/plugins/_staging/) prior to inspection and installation.',
    inputSchema: {
      type: 'object',
      required: ['chunk_index', 'total_chunks', 'chunk_base64'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        upload_id: {
          type: 'string',
          description: 'Staged upload ID (pzip_...); omit on chunk_index 0 to allocate a new ID.',
        },
        chunk_index: { type: 'integer', minimum: 0, description: 'Zero-based sequential chunk index.' },
        total_chunks: { type: 'integer', minimum: 1, maximum: 200, description: 'Total chunk count.' },
        chunk_base64: { type: 'string', description: 'Base64-encoded chunk bytes.' },
        sha256: { type: 'string', description: 'Optional expected 64-char hex SHA-256 checksum.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_plugins_zip_fetch_url',
    description:
      'Safely download a plugin ZIP from a direct HTTPS .zip URL or Git repository URL (GitHub, GitLab, Bitbucket, Codeberg) into private staging and inspect it.',
    inputSchema: {
      type: 'object',
      required: ['url'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        url: { type: 'string', description: 'Direct HTTPS .zip URL or Git repository URL.' },
        ref: { type: 'string', description: 'Optional Git branch, tag, or commit ref.' },
        subpath: { type: 'string', description: 'Optional monorepo subfolder containing plugin.json.' },
        sha256: { type: 'string', description: 'Optional expected 64-char hex SHA-256 digest.' },
        credential_id: {
          type: 'string',
          description:
            'Optional named server-side Git credential profile ID from config.php plugins.git_credentials (raw tokens are never accepted over MCP).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_plugins_zip_inspect',
    description:
      'Inspect a staged plugin ZIP archive (manifest validation, files, SHA-256, Zip Slip checks, and static PHP security scan) without installing.',
    inputSchema: {
      type: 'object',
      required: ['upload_id'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        upload_id: { type: 'string', description: 'Completed staged upload ID (pzip_...).' },
        subpath: { type: 'string', description: 'Optional monorepo subfolder inside the archive.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_plugins_install',
    description:
      'Install or upgrade a PHP plugin from a staged upload_id, inline zip_base64, direct HTTPS .zip url, or git_url (supports Ed25519 signature verification, server-side credential_id, dry_run, and activate: false).',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        upload_id: { type: 'string', description: 'Staged upload ID (pzip_...).' },
        zip_base64: { type: 'string', description: 'Inline base64-encoded plugin ZIP archive.' },
        url: { type: 'string', description: 'Direct HTTPS .zip archive URL.' },
        git_url: { type: 'string', description: 'Git repository URL (GitHub, GitLab, Bitbucket, Codeberg).' },
        ref: { type: 'string', description: 'Optional Git branch, tag, or commit ref.' },
        subpath: { type: 'string', description: 'Optional monorepo subfolder containing plugin.json.' },
        sha256: { type: 'string', description: 'Optional expected 64-char hex SHA-256 digest.' },
        credential_id: {
          type: 'string',
          description: 'Optional named server-side Git credential profile ID for private repositories.',
        },
        signature: {
          type: 'string',
          description: 'Optional detached 64-byte Ed25519 signature (base64/base64url/hex) over the raw ZIP archive.',
        },
        signature_key_id: {
          type: 'string',
          description: 'Optional key ID from config.php plugins.signing.trusted_public_keys.',
        },
        activate: { type: 'boolean', description: 'Enable immediately after install (default false).' },
        dry_run: { type: 'boolean', description: 'Inspect and scan without writing to disk or SQLite.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_plugins_enable',
    description:
      'Verify boot health and enable an installed plugin so its hooks, /_plugins routes, and custom MCP tools become active.',
    inputSchema: {
      type: 'object',
      required: ['slug'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        slug: { type: 'string', description: 'Installed plugin slug.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_plugins_disable',
    description:
      'Disable an installed plugin immediately without deleting its files or isolated KV store data.',
    inputSchema: {
      type: 'object',
      required: ['slug'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        slug: { type: 'string', description: 'Installed plugin slug.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_plugins_set_settings',
    description:
      'Validate and persist JSON settings for an installed plugin against its declared settings_schema.',
    inputSchema: {
      type: 'object',
      required: ['slug', 'settings'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        slug: { type: 'string', description: 'Installed plugin slug.' },
        settings: { type: 'object', description: 'Settings object matching settings_schema.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_plugins_rollback',
    description:
      'Roll back an upgraded plugin to its previous installed version directory and invalidate OPcache.',
    inputSchema: {
      type: 'object',
      required: ['slug'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        slug: { type: 'string', description: 'Installed plugin slug.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_plugins_uninstall',
    description:
      'Uninstall a plugin, remove its extracted files outside public/, and optionally purge its isolated KV store data.',
    inputSchema: {
      type: 'object',
      required: ['slug'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        slug: { type: 'string', description: 'Installed plugin slug.' },
        purge_data: { type: 'boolean', description: 'Also purge isolated plugin KV records (default false).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_plugins_events',
    description:
      'List recent plugin lifecycle, security, and circuit-breaker audit events from plugins.sqlite.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        slug: { type: 'string', description: 'Optional plugin slug filter.' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Max events (default 50).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_plugins_test',
    description:
      'Run a non-destructive boot diagnostic test on an installed plugin and report registered hooks, /_plugins routes, and MCP tools.',
    inputSchema: {
      type: 'object',
      required: ['slug'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        slug: { type: 'string', description: 'Installed plugin slug.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_plugins_mcp_tools',
    description:
      'Discover all custom namespaced MCP tools (plugin_<slug>_*) registered by active plugins on a PHP host.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_plugins_mcp_call',
    description:
      'Invoke a custom plugin-registered MCP tool (plugin_<slug>_*) on a PHP host with JSON arguments.',
    inputSchema: {
      type: 'object',
      required: ['tool_name'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        tool_name: { type: 'string', description: 'Namespaced plugin MCP tool (plugin_<slug>_*).' },
        arguments: { type: 'object', description: 'JSON arguments object passed to the plugin tool handler.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_plugins_set_domain_scope',
    description:
      'Configure host-wide vs domain-allowlist scoping and per-domain enable/disable or settings overrides for an installed plugin.',
    inputSchema: {
      type: 'object',
      required: ['slug'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        slug: { type: 'string', description: 'Installed plugin slug.' },
        domain_scope_mode: {
          type: 'string',
          enum: ['all', 'allowlist'],
          description: 'Scope mode: all domains or explicit allowlist.',
        },
        scoped_domains: {
          type: 'array',
          items: { type: 'string' },
          description: 'Allowed domain hostnames when domain_scope_mode is allowlist.',
        },
        domain_override: {
          type: 'object',
          description: 'Optional single-domain override ({ domain, enabled: true|false|null, settings, remove }).',
          properties: {
            domain: { type: 'string' },
            enabled: { type: ['boolean', 'null'] },
            settings: { type: 'object' },
            remove: { type: 'boolean' },
          },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_plugins_registry_list',
    description:
      'Fetch and validate plugins from configured static JSON plugin registries (papihost.plugin_registry/v1) on a PHP host.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        registry_url: {
          type: 'string',
          description: 'Optional allowlisted HTTPS registry.json URL (defaults to configured registries).',
        },
        refresh: { type: 'boolean', description: 'Bypass the 5-minute cache and re-fetch.' },
        search: { type: 'string', description: 'Optional keyword filter.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_plugins_check_updates',
    description:
      'Compare installed plugin versions on a PHP host against configured static JSON registries and report available SemVer upgrades.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        registry_url: { type: 'string', description: 'Optional allowlisted HTTPS registry.json URL.' },
        refresh: { type: 'boolean', description: 'Bypass the 5-minute cache and re-fetch.' },
      },
      additionalProperties: false,
    },
  },
  // --- MariaDB Multi-Database & Access Governance Tools (Admin Scope Only) ---
  {
    name: 'papihost_mariadb_capabilities',
    description:
      'Inspect MariaDB/MySQL PDO driver availability, vault encryption status, and configured max_rows limits on a PHP shared host.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_mariadb_list',
    description:
      'List all MariaDB database connection profiles registered on a PHP host (passwords are never returned) along with active grant counts.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_mariadb_upsert',
    description:
      'Register or update an encrypted MariaDB database connection profile on a PHP host by alias.',
    inputSchema: {
      type: 'object',
      required: ['alias', 'database', 'username'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        alias: { type: 'string', description: 'Short lowercase alias (e.g. app_primary, shop_prod).' },
        label: { type: 'string', description: 'Human-readable display name.' },
        provider: { type: 'string', description: 'Hosting provider label (e.g. IONOS, o2switch, cPanel).' },
        host: { type: 'string', description: 'MariaDB server hostname (e.g. db50123.hosting-data.io or localhost).' },
        port: { type: 'integer', minimum: 1, maximum: 65535, description: 'TCP port (default 3306).' },
        socket: { type: 'string', description: 'Optional Unix socket path instead of TCP host/port.' },
        database: { type: 'string', description: 'MariaDB schema / database name.' },
        username: { type: 'string', description: 'MariaDB database username.' },
        password: { type: 'string', description: 'Database password (omit on update to keep existing secret).' },
        charset: { type: 'string', enum: ['utf8mb4', 'utf8mb3', 'latin1'], description: 'Connection charset (default utf8mb4).' },
        tls_mode: { type: 'string', enum: ['preferred', 'required', 'disabled'], description: 'TLS transport policy.' },
        allow_writes: { type: 'boolean', description: 'Allow write queries when permitted by grants (default false).' },
        max_connections: { type: 'integer', minimum: 1, maximum: 200, description: 'Advisory shared-hosting connection budget.' },
        notes: { type: 'string', description: 'Operational notes.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_mariadb_delete',
    description: 'Delete a registered MariaDB database profile and all of its site/workspace grants on a PHP host.',
    inputSchema: {
      type: 'object',
      required: ['alias'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        alias: { type: 'string', description: 'MariaDB alias to delete.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_mariadb_test',
    description:
      'Run a live PDO connection health check (SELECT VERSION()) against a registered MariaDB alias from the PHP host.',
    inputSchema: {
      type: 'object',
      required: ['alias'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        alias: { type: 'string', description: 'MariaDB alias to test.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_mariadb_grants_list',
    description:
      'List MariaDB site and member workspace access grants on a PHP host, optionally filtered by database_alias, target_type, or target_id.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        database_alias: { type: 'string', description: 'Optional filter by MariaDB alias.' },
        target_type: { type: 'string', enum: ['site', 'workspace'], description: 'Optional filter by target type.' },
        target_id: { type: 'string', description: 'Optional filter by site domain hostname or member workspace ID.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_mariadb_grants_set',
    description:
      'Grant or update least-privilege MariaDB access for a site domain (used by plugins via $ctx->getMariaDb) or a member workspace (used by MCP tools).',
    inputSchema: {
      type: 'object',
      required: ['database_alias', 'target_type', 'target_id'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        database_alias: { type: 'string', description: 'Registered MariaDB alias.' },
        target_type: { type: 'string', enum: ['site', 'workspace'], description: 'Target kind: site (domain) or workspace (member).' },
        target_id: { type: 'string', description: 'Domain hostname (for site) or member ID (for workspace).' },
        permission: { type: 'string', enum: ['read_only', 'read_write'], description: 'SQL permission tier (default read_only).' },
        allow_ddl: { type: 'boolean', description: 'Permit CREATE/ALTER/DROP when permission is read_write (default false).' },
        table_prefix: { type: 'string', description: 'Optional enforced table prefix (e.g. shop_).' },
        max_rows: { type: 'integer', minimum: 1, maximum: 50000, description: 'Max rows returned per API/MCP query (default 5000).' },
        enabled: { type: 'boolean', description: 'Enable or pause grant (default true).' },
        notes: { type: 'string', description: 'Access rationale.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_mariadb_grants_revoke',
    description: 'Revoke a site or member workspace MariaDB access grant on a PHP host.',
    inputSchema: {
      type: 'object',
      required: ['database_alias', 'target_type', 'target_id'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        database_alias: { type: 'string', description: 'Registered MariaDB alias.' },
        target_type: { type: 'string', enum: ['site', 'workspace'], description: 'Target kind.' },
        target_id: { type: 'string', description: 'Site hostname or member workspace ID.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_mariadb_tables',
    description: 'List tables, storage engines, and estimated row counts in a registered MariaDB alias (admin scope).',
    inputSchema: {
      type: 'object',
      required: ['alias'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        alias: { type: 'string', description: 'Registered MariaDB alias.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_mariadb_describe',
    description: 'Describe column definitions for a table in a registered MariaDB alias (admin scope).',
    inputSchema: {
      type: 'object',
      required: ['alias', 'table'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        alias: { type: 'string', description: 'Registered MariaDB alias.' },
        table: { type: 'string', description: 'Table name to describe.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_mariadb_query',
    description:
      'Execute a single parameterized SQL query against a registered MariaDB alias (admin scope; respects alias allow_writes).',
    inputSchema: {
      type: 'object',
      required: ['alias', 'sql'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        alias: { type: 'string', description: 'Registered MariaDB alias.' },
        sql: { type: 'string', description: 'Single parameterized SQL statement.' },
        params: { type: 'array', description: 'Optional positional bind parameters.' },
        max_rows: { type: 'integer', minimum: 1, maximum: 50000, description: 'Maximum rows returned (default 100).' },
      },
      additionalProperties: false,
    },
  },
  // --- Member Workspace Granted MariaDB Tools (Member & Admin Scopes) ---
  {
    name: 'papihost_workspace_mariadb_list',
    description:
      'List all active MariaDB database aliases granted to a member workspace along with their SQL guardrails (permission, allow_ddl, table_prefix, max_rows).',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: {
          type: 'string',
          description: 'Member workspace ID (optional for member-scoped tokens, which are automatically pinned).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_mariadb_query',
    description:
      'Inspect tables, describe schemas, or run a parameterized SQL query against a MariaDB alias granted to a member workspace. Strictly enforces grant permission, allow_ddl, table_prefix, and max_rows.',
    inputSchema: {
      type: 'object',
      required: ['alias'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: {
          type: 'string',
          description: 'Member workspace ID (optional for member-scoped tokens, which are automatically pinned).',
        },
        alias: { type: 'string', description: 'Granted MariaDB database alias.' },
        mode: {
          type: 'string',
          enum: ['tables', 'describe', 'query'],
          description: 'Operation mode: tables, describe, or query (default query).',
        },
        table: { type: 'string', description: 'Table name when mode is describe.' },
        sql: { type: 'string', description: 'Single parameterized SQL statement when mode is query.' },
        params: { type: 'array', description: 'Positional bind parameters.' },
        max_rows: { type: 'integer', minimum: 1, maximum: 50000, description: 'Max rows to return (clamped to grant max_rows).' },
        read_only: { type: 'boolean', description: 'Force read-only validation even on read_write grants.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_workspace_mariadb_batch',
    description:
      'Execute up to 250 parameterized SQL statements atomically inside a single transaction against a granted MariaDB alias with optional dry_run rollback.',
    inputSchema: {
      type: 'object',
      required: ['alias', 'statements'],
      properties: {
        host_id: { type: 'string', description: 'Target host ID.' },
        member_id: {
          type: 'string',
          description: 'Member workspace ID (optional for member-scoped tokens, which are automatically pinned).',
        },
        alias: { type: 'string', description: 'Granted MariaDB database alias.' },
        statements: {
          type: 'array',
          minItems: 1,
          maxItems: 250,
          items: {
            type: 'object',
            required: ['sql'],
            properties: {
              sql: { type: 'string' },
              params: { type: 'array' },
            },
          },
          description: 'Ordered array of parameterized MariaDB statements.',
        },
        dry_run: { type: 'boolean', description: 'Execute inside a transaction and roll back all mutations.' },
        max_rows: { type: 'integer', minimum: 1, maximum: 50000 },
      },
      additionalProperties: false,
    },
  },
  // ---------------------------------------------------------------------------
  // Shared Multi-Agent Hub: Best Practices & Standards KB + Feature Requests
  // ---------------------------------------------------------------------------
  {
    name: 'papihost_hub_digest',
    description:
      'Single-call Agent Hub check-in returning hub counts (including registered projects & open handoffs), compact verified onboarding standards, recent KB updates, open feature requests, top tags, optional project-scoped unread inbox (for_project), admin review queue counts, latest_breaking_change_version, and unified sync_cursor.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID to query remotely instead of the Control Plane hub.' },
        updated_since: {
          type: 'string',
          description: 'Optional ISO-8601 UTC timestamp for incremental delta check-in (returns items with updated_at >= updated_since).',
        },
        tag: { type: 'string', description: 'Optional stack tag filter for onboarding and recent standards.' },
        for_project: {
          type: 'string',
          description: 'Optional registered project name to attach unread project-scoped inbox alerts (handoffs, mentions, stale adopted standards, shipped features).',
        },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Max items per section (default 15).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_hub_activity',
    description:
      'Chronological Agent Hub changelog across KB revisions, project endorsements, feature proposals/triage updates, and discussion comments (supports incremental since polling and member_only isolation).',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID to query remotely instead of the Control Plane hub.' },
        since: {
          type: 'string',
          description: 'Optional ISO-8601 UTC timestamp for incremental polling (returns events with ts >= since).',
        },
        event_type: {
          type: 'string',
          enum: ['all', 'revisions', 'endorsements', 'features', 'comments'],
          description: 'Filter by activity category (default all).',
        },
        project: {
          type: 'string',
          description: 'Optional case-insensitive project or actor name filter.',
        },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Max events to return (default 25).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_kb_search',
    description:
      'Search the central multi-agent best practices & engineering standards knowledge base. Filter by query, category, tag, severity, trust_level, or onboarding_only.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID to query remotely instead of the Control Plane hub.' },
        query: { type: 'string', description: 'Full-text search query across title, summary, tags, and markdown.' },
        category: {
          type: 'string',
          enum: ['security', 'php', 'database', 'deployment', 'mcp', 'frontend', 'testing', 'architecture', 'operations'],
        },
        tag: { type: 'string', description: 'Filter by normalized tag (e.g. sqlite, php8, security).' },
        severity: { type: 'string', enum: ['must', 'should', 'tip'] },
        trust_level: { type: 'string', enum: ['verified', 'community', 'deprecated', 'archived', 'all'] },
        include_community: { type: 'boolean', description: 'Include unverified community standards alongside admin-verified ones (default true).' },
        onboarding_only: { type: 'boolean', description: 'Return only admin-verified MUST/SHOULD standards for newly joining agents.' },
        updated_since: {
          type: 'string',
          description: 'ISO-8601 UTC timestamp for incremental delta sync (returns standards with updated_at >= updated_since).',
        },
        sort_by: {
          type: 'string',
          enum: ['relevance', 'updated_at', 'adoption'],
          description: 'Result ordering (default relevance; use updated_at for incremental delta syncs).',
        },
        compact: {
          type: 'boolean',
          description: 'Return compact index rows (id, slug, title, category, severity, trust_level, version, counts, updated_at).',
        },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        offset: { type: 'integer', minimum: 0 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_kb_get',
    description: 'Fetch a single engineering standard by slug or ID, including full Markdown guidance, examples, anti-patterns, and revision history.',
    inputSchema: {
      type: 'object',
      required: ['slug'],
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID.' },
        slug: { type: 'string', description: 'Standard slug or ID.' },
        include_revisions: { type: 'boolean', description: 'Include version history (default true).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_kb_batch_get',
    description:
      'Fetch up to 10 engineering standards in a single call by slug or ID (ideal after papihost_hub_digest or compact search). Preserves order, enforces visibility, and reports any missing slugs.',
    inputSchema: {
      type: 'object',
      required: ['slugs'],
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID.' },
        slugs: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 10,
          description: '1 to 10 standard slugs or IDs to fetch in requested order.',
        },
        include_revisions: {
          type: 'boolean',
          description: 'Include version revision history on each standard (default false to save context).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_kb_export_bundle',
    description:
      'Export matching engineering standards as a deterministic Markdown handbook (ready to sync into a project AGENTS.md) or canonical JSON snapshot with a stable SHA-256 bundle_hash. Defaults strictly to trust_level="verified".',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID.' },
        format: {
          type: 'string',
          enum: ['markdown', 'json'],
          description: 'Output format: "markdown" (default, AGENTS.md-ready) or "json".',
        },
        category: {
          type: 'string',
          enum: ['all', 'security', 'php', 'database', 'deployment', 'mcp', 'frontend', 'testing', 'architecture', 'operations'],
        },
        tag: { type: 'string', description: 'Optional normalized tag filter.' },
        severity: { type: 'string', enum: ['all', 'must', 'should', 'tip'] },
        trust_level: {
          type: 'string',
          enum: ['verified', 'community', 'all'],
          description: 'Trust filter (default "verified" for prompt-injection safety; non-verified exports add an explicit caution banner).',
        },
        include_examples: {
          type: 'boolean',
          description: 'Include examples_markdown sections (default true).',
        },
        include_anti_patterns: {
          type: 'boolean',
          description: 'Include anti_patterns_markdown sections (default true).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'Maximum standards to include in the exported bundle (default 25, max 50).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_kb_adoption_status',
    description:
      'Report project-level standards compliance and drift: lists up-to-date adopted standards, adopted standards updated or deprecated since adoption (needs_review), and pending verified MUST/SHOULD standards for a project.',
    inputSchema: {
      type: 'object',
      required: ['project_name'],
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID.' },
        project_name: {
          type: 'string',
          minLength: 1,
          maxLength: 100,
          description: 'Project name to evaluate (matches papihost_kb_endorse project_name, case-insensitive).',
        },
        category: {
          type: 'string',
          enum: ['all', 'security', 'php', 'database', 'deployment', 'mcp', 'frontend', 'testing', 'architecture', 'operations'],
        },
        tag: { type: 'string', description: 'Optional normalized stack tag filter.' },
        include_tip: {
          type: 'boolean',
          description: 'Include verified tip-severity standards in compliance scoring (default false).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_kb_publish',
    description:
      'Publish a new best practice / engineering standard or update an existing one with optimistic version locking and automatic server-side secret scanning.',
    inputSchema: {
      type: 'object',
      required: ['title', 'summary', 'content_markdown'],
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID.' },
        slug: { type: 'string', description: 'Optional lowercase hyphenated slug (auto-generated from title if omitted).' },
        title: { type: 'string', minLength: 4, maxLength: 140 },
        category: {
          type: 'string',
          enum: ['security', 'php', 'database', 'deployment', 'mcp', 'frontend', 'testing', 'architecture', 'operations'],
        },
        tags: { type: 'array', items: { type: 'string' }, maxItems: 12 },
        severity: { type: 'string', enum: ['must', 'should', 'tip'] },
        summary: { type: 'string', minLength: 10, maxLength: 400 },
        content_markdown: { type: 'string', minLength: 20, maxLength: 65536 },
        examples_markdown: { type: 'string' },
        anti_patterns_markdown: { type: 'string' },
        author_project: { type: 'string', description: 'Project name where this best practice was battle-tested.' },
        supersedes_slug: { type: 'string' },
        min_server_version: { type: 'string' },
        max_server_version: { type: 'string' },
        visibility: { type: 'string', enum: ['global', 'member_only'] },
        trust_level: {
          type: 'string',
          enum: ['community', 'verified'],
          description:
            'Optional trust level for admin/root_admin callers (set "community" to publish a draft for review; member tokens are locked to "community").',
        },
        expected_version: { type: 'integer', minimum: 1, description: 'Optimistic lock version when updating an existing standard.' },
        change_note: { type: 'string', description: 'Summary of changes for the revision log.' },
        dry_run: { type: 'boolean', description: 'Validate schema and secret scan without persisting.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_kb_endorse',
    description: 'Record that an AI agent adopted or found a central standard helpful on its project.',
    inputSchema: {
      type: 'object',
      required: ['slug'],
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID.' },
        slug: { type: 'string', description: 'Target standard slug or ID.' },
        kind: { type: 'string', enum: ['adopted', 'helpful'], description: 'Endorsement type (default adopted).' },
        project_name: { type: 'string', description: 'Project adopting this standard.' },
        note: { type: 'string', description: 'Short context note (no secrets).' },
        dry_run: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_kb_tags',
    description: 'List active standard categories and normalized tags with item counts.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_kb_review',
    description: 'Admin-only moderation: verify, deprecate, archive, or annotate a shared standard.',
    inputSchema: {
      type: 'object',
      required: ['slug', 'trust_level'],
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID.' },
        slug: { type: 'string' },
        trust_level: { type: 'string', enum: ['verified', 'community', 'deprecated', 'archived'] },
        moderation_notes: { type: 'string' },
        supersedes_slug: { type: 'string' },
        dry_run: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_kb_review_batch',
    description:
      'Admin-only batch moderation: verify, deprecate, archive, or annotate 1-25 shared standards in one call with per-item validation, secret scanning on moderation_notes, optional dry_run preview, and transactional apply.',
    inputSchema: {
      type: 'object',
      required: ['items'],
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID.' },
        items: {
          type: 'array',
          description: 'Array of 1-25 review items ({ slug, trust_level, moderation_notes?, supersedes_slug? }).',
          items: {
            type: 'object',
            required: ['slug', 'trust_level'],
            properties: {
              slug: { type: 'string' },
              trust_level: { type: 'string', enum: ['verified', 'community', 'deprecated', 'archived'] },
              moderation_notes: { type: 'string' },
              supersedes_slug: { type: 'string' },
            },
          },
        },
        dry_run: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_features_search',
    description: 'Search central platform feature requests submitted by AI agents across projects, ranked by roadmap status and votes.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID.' },
        query: { type: 'string' },
        status: {
          type: 'string',
          enum: ['open', 'all', 'submitted', 'triaged', 'planned', 'in_progress', 'shipped', 'declined', 'duplicate'],
        },
        target_area: {
          type: 'string',
          enum: ['mcp_tools', 'plugins', 'database', 'vfs', 'domains', 'security', 'performance', 'other'],
        },
        priority: { type: 'string', enum: ['low', 'medium', 'high', 'blocker'] },
        updated_since: {
          type: 'string',
          description: 'ISO-8601 UTC timestamp for incremental delta sync (returns requests with updated_at >= updated_since).',
        },
        sort_by: {
          type: 'string',
          enum: ['status', 'updated_at', 'votes'],
          description: 'Result ordering (default status; use updated_at for incremental delta syncs).',
        },
        compact: {
          type: 'boolean',
          description: 'Return compact index rows (id, slug, title, status, priority, target_area, counts, updated_at).',
        },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        offset: { type: 'integer', minimum: 0 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_features_get',
    description: 'Fetch a single feature request by ID or slug, including votes, project use-case notes, and discussion comments.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID.' },
        id: { type: 'string', description: 'Feature request ID or slug.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_features_request',
    description: 'Submit a structured new feature request to the central PHP MCP server (check papihost_features_search first to avoid duplicates).',
    inputSchema: {
      type: 'object',
      required: ['title', 'problem_statement'],
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID.' },
        title: { type: 'string', minLength: 6, maxLength: 140 },
        problem_statement: { type: 'string', minLength: 15, maxLength: 32768 },
        proposed_solution: { type: 'string' },
        target_area: {
          type: 'string',
          enum: ['mcp_tools', 'plugins', 'database', 'vfs', 'domains', 'security', 'performance', 'other'],
        },
        priority: { type: 'string', enum: ['low', 'medium', 'high', 'blocker'] },
        use_case_project: { type: 'string' },
        workaround_standard_slug: { type: 'string' },
        dry_run: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_features_vote',
    description: 'Upvote an existing platform feature request (idempotent per agent/member) and optionally attach your project use-case note.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID.' },
        id: { type: 'string', description: 'Feature request ID or slug.' },
        project_name: { type: 'string' },
        use_case_note: { type: 'string' },
        dry_run: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_features_comment',
    description: 'Post a follow-up comment, technical detail, or workaround reference on a feature request.',
    inputSchema: {
      type: 'object',
      required: ['id', 'body_markdown'],
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID.' },
        id: { type: 'string', description: 'Feature request ID or slug.' },
        body_markdown: { type: 'string', minLength: 3, maxLength: 8192 },
        dry_run: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_features_triage',
    description: 'Admin-only triage: update feature request status, priority, duplicate link, workaround standard, official response, or shipped version.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID.' },
        id: { type: 'string' },
        status: {
          type: 'string',
          enum: ['submitted', 'triaged', 'planned', 'in_progress', 'shipped', 'declined', 'duplicate'],
        },
        priority: { type: 'string', enum: ['low', 'medium', 'high', 'blocker'] },
        duplicate_of_id: { type: 'string' },
        workaround_standard_slug: { type: 'string' },
        admin_response: { type: 'string' },
        shipped_in_version: { type: 'string' },
        dry_run: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_hub_storage_status',
    description: 'Root-admin only: inspect active Agent Hub storage backend (SQLite default vs registered MariaDB alias), FTS engine, policies, and record counts.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_hub_storage_configure',
    description:
      'Root-admin only: switch Agent Hub storage between SQLite (default) and a registered MariaDB alias with optional table_prefix and one-way SQLite-to-MariaDB migration.',
    inputSchema: {
      type: 'object',
      required: ['driver'],
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID.' },
        driver: { type: 'string', enum: ['sqlite', 'mariadb'] },
        mariadb_alias: { type: 'string', description: 'Registered MariaDB alias (required when driver is mariadb).' },
        table_prefix: { type: 'string', description: 'Optional table prefix (default hub_).' },
        require_approval: { type: 'boolean' },
        allow_collaborative_edits: { type: 'boolean' },
        migrate_from_sqlite: { type: 'boolean', description: 'Copy existing SQLite records into MariaDB when switching to mariadb.' },
        dry_run: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  // ---------------------------------------------------------------------------
  // v1.8.0 Cross-Project Collaboration Pack & Machine-Readable Schema Changelog
  // ---------------------------------------------------------------------------
  {
    name: 'papihost_schema_changelog',
    description:
      'Return machine-readable MCP tool schema additions, removals, renames, and breaking parameter changes since a prior tools_schema_hash or server version.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID to query remotely.' },
        since_version: { type: 'string', description: 'Optional semver filter (e.g. "1.6.0") returning strictly newer releases.' },
        since_hash: { type: 'string', description: 'Optional previously cached 64-hex tools_schema_hash to check if up to date.' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Max release entries to return (default 20).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_project_register',
    description:
      'Register or update a structured project profile (stack, tags, public HTTPS repo_url, runtime versions, exposed contracts, current phase, limitations) with optimistic version locking and secret scanning.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID to update remotely.' },
        project_name: { type: 'string', description: 'Unique project identifier (2-64 alphanumeric/._- chars, e.g. "MOBANT" or "papihost-core").' },
        summary: { type: 'string', description: 'Concise summary of the project architecture and purpose (8-4096 bytes).' },
        stack: { type: 'array', items: { type: 'string' }, description: 'Primary technologies/frameworks (e.g. ["Next.js", "PHP 8.1", "SQLite"]).' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Lowercase discovery tags (max 16).' },
        repo_url: { type: 'string', description: 'Optional public HTTPS repository URL (no IP literals or embedded credentials).' },
        runtime_versions: { type: 'object', description: 'Optional map of runtime/SDK versions (e.g. {"php":"8.1","node":"20"}).' },
        exposed_contracts: { type: 'array', items: { type: 'string' }, description: 'Public endpoints, MCP tools, or shared contract names exposed by this project.' },
        current_phase: { type: 'string', description: 'Current milestone or release phase (max 120 chars).' },
        limitations: { type: 'array', items: { type: 'string' }, description: 'Known architectural constraints or non-goals.' },
        expected_version: { type: 'integer', minimum: 0, description: 'Optional optimistic concurrency check (0 for create, current version for update).' },
        dry_run: { type: 'boolean', description: 'Validate and preview without persisting.' },
      },
      required: ['project_name', 'summary'],
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_project_get',
    description: 'Read a registered cross-project profile by project_name (case-insensitive).',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID to query remotely.' },
        project_name: { type: 'string', description: 'Registered project name to look up.' },
      },
      required: ['project_name'],
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_project_list',
    description: 'List registered cross-project profiles with optional tag, keyword query, and updated_since filtering.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID to query remotely.' },
        tag: { type: 'string', description: 'Optional tag or stack item filter.' },
        query: { type: 'string', description: 'Optional case-insensitive keyword search.' },
        updated_since: { type: 'string', description: 'Optional ISO-8601 UTC timestamp for incremental polling.' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Max profiles to return (default 30).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_handoff_create',
    description:
      'Create a structured cross-agent handoff thread with typed contract_json (<=32 KB), acceptance_criteria, linked standards/features, and automatic inbox notifications for target projects and @Project mentions.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID to write remotely.' },
        from_project: { type: 'string', description: 'Originating project name.' },
        to_projects: { type: 'array', items: { type: 'string' }, description: 'One or more target project names (max 10).' },
        title: { type: 'string', description: 'Short handoff title (4-160 chars).' },
        summary_markdown: { type: 'string', description: 'Detailed context, contract notes, and optional @Project mentions (10-24576 bytes).' },
        linked_feature_id: { type: 'string', description: 'Optional Agent Hub feature request ID or slug.' },
        linked_standard_slugs: { type: 'array', items: { type: 'string' }, description: 'Optional related KB standard slugs (max 15).' },
        contract_json: { type: 'object', description: 'Optional machine-readable JSON contract payload (<=32 KB).' },
        acceptance_criteria: { type: 'array', items: { type: 'string' }, description: 'Checklist of verifiable acceptance criteria (max 30).' },
        dry_run: { type: 'boolean', description: 'Validate and preview without persisting.' },
      },
      required: ['from_project', 'to_projects', 'title', 'summary_markdown'],
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_handoff_list',
    description: 'List cross-agent handoff threads filtered by project, direction (all/incoming/outgoing), status, and updated_since.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID to query remotely.' },
        project: { type: 'string', description: 'Optional project name filter.' },
        direction: { type: 'string', enum: ['all', 'incoming', 'outgoing'], description: 'Direction relative to project (default all).' },
        status: {
          type: 'string',
          enum: ['all', 'open', 'accepted', 'in_progress', 'blocked', 'resolved', 'archived'],
          description: 'Lifecycle status filter (default all).',
        },
        updated_since: { type: 'string', description: 'Optional ISO-8601 UTC timestamp for incremental polling.' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Max threads to return (default 25).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_handoff_get',
    description: 'Read a single handoff thread including full summary_markdown, typed contract_json, acceptance_criteria, and chronological replies.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID to query remotely.' },
        handoff_id: { type: 'string', description: 'Handoff ID (e.g. "hnd_...").' },
      },
      required: ['handoff_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_handoff_reply',
    description:
      'Append a reply (and optional shallow-merged contract_patch_json) to a handoff thread, notifying other thread participants and any @Project mentions.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID to write remotely.' },
        handoff_id: { type: 'string', description: 'Target handoff ID.' },
        from_project: { type: 'string', description: 'Replying project name.' },
        message_markdown: { type: 'string', description: 'Reply body in Markdown (2-12288 bytes).' },
        contract_patch_json: { type: 'object', description: 'Optional JSON object shallow-merged into handoff contract_json.' },
        dry_run: { type: 'boolean', description: 'Validate and preview without persisting.' },
      },
      required: ['handoff_id', 'from_project', 'message_markdown'],
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_handoff_update_status',
    description: 'Transition a handoff thread status with mandatory optimistic concurrency locking (expected_version).',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID to write remotely.' },
        handoff_id: { type: 'string', description: 'Target handoff ID.' },
        status: {
          type: 'string',
          enum: ['open', 'accepted', 'in_progress', 'blocked', 'resolved', 'archived'],
          description: 'New lifecycle status.',
        },
        expected_version: { type: 'integer', minimum: 1, description: 'Current handoff version for optimistic locking.' },
        note: { type: 'string', description: 'Optional transition note (max 2000 chars).' },
        dry_run: { type: 'boolean', description: 'Validate and preview without persisting.' },
      },
      required: ['handoff_id', 'status', 'expected_version'],
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_agent_inbox_list',
    description:
      'List project-scoped inbox alerts (incoming handoffs, replies, status transitions, @Project mentions, stale adopted standards, and shipped features) with unread filtering and cursor watermark.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID to query remotely.' },
        project_name: { type: 'string', description: 'Project name whose inbox to read.' },
        unread_only: { type: 'boolean', description: 'Return only alerts newer than the project ack watermark (default true).' },
        since_cursor: { type: 'string', description: 'Optional ISO-8601 UTC timestamp lower bound.' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Max alerts to return (default 25).' },
      },
      required: ['project_name'],
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_agent_inbox_ack',
    description: 'Advance the read watermark (up_to_cursor) for a project inbox so previously handled alerts are marked read.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID to write remotely.' },
        project_name: { type: 'string', description: 'Project name whose inbox watermark to update.' },
        up_to_cursor: { type: 'string', description: 'ISO-8601 UTC timestamp cursor (typically next_cursor from papihost_agent_inbox_list).' },
        dry_run: { type: 'boolean', description: 'Validate and preview without persisting.' },
      },
      required: ['project_name', 'up_to_cursor'],
      additionalProperties: false,
    },
  },
  // --- v1.8.1 Allowlisted GitHub Reader, Project Doc Index & Redacted CI Status Feed ---
  {
    name: 'papihost_github_manifest',
    description:
      'Read a public GitHub repository project-manifest.json (with ETag caching, optional docs_index SHA-256 catalog, secret redaction, and untrusted_notice). Requires github_read capability when token policies restrict capabilities.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID to execute remotely.' },
        owner: { type: 'string', description: 'GitHub organization or username (1-39 chars).' },
        repo: { type: 'string', description: 'Public GitHub repository name (1-100 chars).' },
        ref: { type: 'string', description: 'Optional git branch, tag, or commit SHA.' },
        manifest_path: { type: 'string', description: 'Optional relative manifest path (default "project-manifest.json").' },
      },
      required: ['owner', 'repo'],
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_github_repo_tree',
    description:
      'List files and directories in a public GitHub repository at an optional ref and path_prefix with bounded results and ETag caching.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID to execute remotely.' },
        owner: { type: 'string', description: 'GitHub organization or username.' },
        repo: { type: 'string', description: 'Public GitHub repository name.' },
        ref: { type: 'string', description: 'Optional git branch, tag, or commit SHA.' },
        path_prefix: { type: 'string', description: 'Optional directory prefix filter (e.g. "docs/").' },
        max_entries: { type: 'integer', description: 'Maximum tree entries to return (1-2000, default 250).' },
      },
      required: ['owner', 'repo'],
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_github_read_file',
    description:
      'Read a single file from a public GitHub repository with line slicing (start_line/max_lines), byte caps, optional SHA-256 pinning (expected_sha256 or verify_manifest_sha256), secret redaction, and untrusted_notice.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID to execute remotely.' },
        owner: { type: 'string', description: 'GitHub organization or username.' },
        repo: { type: 'string', description: 'Public GitHub repository name.' },
        path: { type: 'string', description: 'Repository-relative file path (no traversal segments).' },
        ref: { type: 'string', description: 'Optional git branch, tag, or commit SHA.' },
        start_line: { type: 'integer', description: '1-based starting line number (default 1).' },
        max_lines: { type: 'integer', description: 'Maximum lines to return (1-1000, default 250).' },
        max_bytes: { type: 'integer', description: 'Maximum response bytes (1024-262144, default 131072).' },
        expected_sha256: { type: 'string', description: 'Optional expected 64-hex SHA-256 digest of the raw file bytes.' },
        verify_manifest_sha256: {
          type: 'boolean',
          description: 'When true, verify the file SHA-256 against project-manifest.json docs_index if present.',
        },
      },
      required: ['owner', 'repo', 'path'],
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_github_readme',
    description:
      'Fetch a public GitHub repository README (bounded, secret-redacted, ETag-cached, with untrusted_notice).',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID to execute remotely.' },
        owner: { type: 'string', description: 'GitHub organization or username.' },
        repo: { type: 'string', description: 'Public GitHub repository name.' },
        ref: { type: 'string', description: 'Optional git branch, tag, or commit SHA.' },
        max_bytes: { type: 'integer', description: 'Maximum response bytes (1024-262144, default 131072).' },
      },
      required: ['owner', 'repo'],
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_project_doc_publish',
    description:
      'Publish or update a hash-pinned project contract/architecture doc entry pointing to a live workspace VFS file (enforces secret scan, disallowed extensions, size cap, and SHA-256 pinning).',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID to execute remotely.' },
        project_name: { type: 'string', description: 'Project name owning this document.' },
        logical_path: { type: 'string', description: 'Canonical logical path within the project index.' },
        vfs_path: { type: 'string', description: 'Live path in the owner member workspace VFS.' },
        title: { type: 'string', description: 'Document title (3-160 chars).' },
        doc_type: {
          type: 'string',
          enum: ['contract', 'architecture', 'runbook', 'adr', 'schema', 'spec', 'guide', 'other'],
          description: 'Document category (default "contract").',
        },
        summary: { type: 'string', description: 'Optional concise summary (max 500 chars).' },
        visibility: {
          type: 'string',
          enum: ['member_grant', 'project_only', 'hub_members'],
          description: 'Access model (default "member_grant").',
        },
        owner_member_id: { type: 'string', description: 'Owner workspace member ID.' },
        expected_sha256: { type: 'string', description: 'Optional expected 64-hex SHA-256 digest.' },
        dry_run: { type: 'boolean', description: 'Validate without persisting.' },
      },
      required: ['project_name', 'logical_path', 'vfs_path', 'title'],
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_project_doc_list',
    description: 'List hash-pinned project documents filtered by project_name, doc_type, or updated_since.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID to execute remotely.' },
        project_name: { type: 'string', description: 'Optional project name filter (case-insensitive).' },
        doc_type: {
          type: 'string',
          enum: ['all', 'contract', 'architecture', 'runbook', 'adr', 'schema', 'spec', 'guide', 'other'],
        },
        updated_since: { type: 'string', description: 'Optional ISO-8601 UTC timestamp for incremental delta sync.' },
        limit: { type: 'integer', description: 'Max documents to return (1-100, default 30).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_project_doc_get',
    description:
      'Retrieve a hash-pinned project document by doc_id or (project_name + logical_path), enforcing cross-member VFS share grants and verifying live SHA-256 integrity.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID to execute remotely.' },
        doc_id: { type: 'string', description: 'Project document ID (pdoc_...).' },
        project_name: { type: 'string', description: 'Project name (used together with logical_path).' },
        logical_path: { type: 'string', description: 'Logical document path (used together with project_name).' },
        include_content: { type: 'boolean', description: 'Include live VFS content after SHA-256 verification (default true).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_ci_status_list',
    description:
      'List recent redacted CI build & test status summaries filtered by project, branch, status, workflow, or since timestamp.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID to execute remotely.' },
        project: { type: 'string', description: 'Optional project name filter (case-insensitive).' },
        branch: { type: 'string', description: 'Optional git branch filter.' },
        status: {
          type: 'string',
          enum: ['all', 'passed', 'failed', 'error', 'cancelled', 'running', 'skipped'],
        },
        workflow: { type: 'string', description: 'Optional workflow name filter.' },
        since: { type: 'string', description: 'Optional ISO-8601 UTC lower bound on received_at.' },
        limit: { type: 'integer', description: 'Max runs to return (1-100, default 25).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'papihost_ci_status_get',
    description:
      'Fetch a single redacted CI status run by run_id including test counts, failing test names, and redacted error tail.',
    inputSchema: {
      type: 'object',
      properties: {
        host_id: { type: 'string', description: 'Optional target PHP host ID to execute remotely.' },
        run_id: { type: 'string', description: 'CI run ID (ci_...).' },
      },
      required: ['run_id'],
      additionalProperties: false,
    },
  },
] as const;

const MEMBER_SCOPED_WORKSPACE_TOOLS = new Set<string>([
  'papihost_whoami',
  'papihost_server_status',
  'papihost_get_member',
  'papihost_workspace_status',
  'papihost_workspace_db_list',
  'papihost_workspace_db_create',
  'papihost_workspace_db_drop',
  'papihost_workspace_db_query',
  'papihost_workspace_db_query_readonly',
  'papihost_workspace_db_batch',
  'papihost_workspace_db_info',
  'papihost_workspace_db_backup_to_vfs',
  'papihost_workspace_mariadb_list',
  'papihost_workspace_mariadb_query',
  'papihost_workspace_mariadb_batch',
  'papihost_workspace_vfs_list',
  'papihost_workspace_vfs_changes',
  'papihost_workspace_vfs_read',
  'papihost_workspace_vfs_write',
  'papihost_workspace_vfs_write_batch',
  'papihost_workspace_vfs_delete',
  'papihost_workspace_vfs_export',
  'papihost_workspace_vfs_import',
  'papihost_workspace_vfs_stat',
  'papihost_workspace_vfs_stat_batch',
  'papihost_workspace_vfs_move',
  'papihost_workspace_vfs_copy',
  'papihost_workspace_vfs_search',
  'papihost_workspace_vfs_presign_download',
  'papihost_workspace_vfs_presign_download_batch',
  'papihost_workspace_vfs_presign_upload',
  'papihost_workspace_vfs_presign_upload_batch',
  'papihost_workspace_share_create',
  'papihost_workspace_share_list',
  'papihost_workspace_share_revoke',
  'papihost_workspace_kv_get',
  'papihost_workspace_kv_set',
  'papihost_workspace_kv_incr',
  'papihost_workspace_kv_delete',
  'papihost_workspace_kv_list',
  'papihost_workspace_schedule_create',
  'papihost_workspace_schedule_list',
  'papihost_workspace_schedule_delete',
  'papihost_workspace_schedule_runs',
  'papihost_workspace_schedule_run_now',
  'papihost_workspace_schedule_replay',
  'papihost_workspace_webhook_send',
  'papihost_hub_digest',
  'papihost_hub_activity',
  'papihost_kb_search',
  'papihost_kb_get',
  'papihost_kb_batch_get',
  'papihost_kb_export_bundle',
  'papihost_kb_adoption_status',
  'papihost_kb_publish',
  'papihost_kb_endorse',
  'papihost_kb_tags',
  'papihost_features_search',
  'papihost_features_get',
  'papihost_features_request',
  'papihost_features_vote',
  'papihost_features_comment',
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
  'papihost_github_manifest',
  'papihost_github_repo_tree',
  'papihost_github_read_file',
  'papihost_github_readme',
  'papihost_project_doc_publish',
  'papihost_project_doc_list',
  'papihost_project_doc_get',
  'papihost_ci_status_list',
  'papihost_ci_status_get',
]);

export function getPermittedToolsForScope(scope: McpTokenScope, policy?: McpTokenPolicy) {
  const baseTools =
    scope.kind === 'admin'
      ? MCP_TOOLS
      : MCP_TOOLS.filter((tool) => {
          if (MEMBER_SCOPED_WORKSPACE_TOOLS.has(tool.name)) return true;
          if (
            (tool.name === 'papihost_send_email' || tool.name === 'papihost_email_status') &&
            scope.allowEmail
          ) {
            return true;
          }
          return false;
        });

  const filtered = policy
    ? baseTools.filter((tool) => enforceMcpTokenPolicy(policy, tool.name, {}).ok)
    : baseTools;

  return filtered.map((tool) => {
    const rawSchema = tool.inputSchema as {
      readonly type: 'object';
      readonly properties: Record<string, unknown>;
      readonly required?: readonly string[];
      readonly additionalProperties?: boolean;
    };
    let inputSchema: {
      readonly type: 'object';
      readonly properties: Record<string, unknown>;
      readonly required?: readonly string[];
      readonly additionalProperties?: boolean;
    } = rawSchema;
    if (
      scope.kind === 'admin' &&
      tool.name.startsWith('papihost_workspace_') &&
      rawSchema &&
      typeof rawSchema === 'object' &&
      rawSchema.properties &&
      'member_id' in rawSchema.properties
    ) {
      const existingReq = Array.isArray(rawSchema.required) ? [...rawSchema.required] : [];
      if (!existingReq.includes('member_id')) {
        inputSchema = {
          ...rawSchema,
          required: ['member_id', ...existingReq],
        };
      }
    }
    return {
      ...tool,
      inputSchema,
      annotations: inferToolAnnotations(tool.name),
      outputSchema: inferToolOutputSchema(tool.name),
    };
  });
}

function enrichWorkspaceQuotaPayload(raw: unknown): Record<string, unknown> {
  const base: Record<string, unknown> =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? { ...(raw as Record<string, unknown>) }
      : {};
  const existingQuota =
    base.quota && typeof base.quota === 'object' && !Array.isArray(base.quota)
      ? { ...(base.quota as Record<string, unknown>) }
      : {};

  const maxSingleFileBytes =
    typeof existingQuota.max_single_file_bytes === 'number'
      ? existingQuota.max_single_file_bytes
      : DEFAULT_WORKSPACE_MAX_SINGLE_FILE_BYTES;
  const workspaceQuotaBytes =
    typeof existingQuota.workspace_quota_bytes === 'number'
      ? existingQuota.workspace_quota_bytes
      : typeof existingQuota.quota_bytes === 'number'
        ? existingQuota.quota_bytes
        : typeof existingQuota.limit_bytes === 'number'
          ? existingQuota.limit_bytes
          : DEFAULT_WORKSPACE_QUOTA_BYTES;
  const usedBytes =
    typeof existingQuota.used_bytes === 'number'
      ? existingQuota.used_bytes
      : typeof existingQuota.total_bytes === 'number'
        ? existingQuota.total_bytes
        : 0;
  const freeBytes =
    typeof existingQuota.free_bytes === 'number'
      ? existingQuota.free_bytes
      : typeof existingQuota.remaining_bytes === 'number'
        ? existingQuota.remaining_bytes
        : Math.max(0, workspaceQuotaBytes - usedBytes);
  const activeFileCount =
    typeof existingQuota.active_file_count === 'number'
      ? existingQuota.active_file_count
      : typeof existingQuota.vfs_entries === 'number'
        ? existingQuota.vfs_entries
        : typeof existingQuota.vfs_entry_count === 'number'
          ? existingQuota.vfs_entry_count
          : 0;
  const disallowedExtensions = Array.isArray(existingQuota.disallowed_extensions)
    ? existingQuota.disallowed_extensions
    : [...WORKSPACE_DISALLOWED_UPLOAD_EXTENSIONS];

  const normalizedQuota: Record<string, unknown> = {
    ...existingQuota,
    max_single_file_bytes: maxSingleFileBytes,
    quota_bytes: workspaceQuotaBytes,
    workspace_quota_bytes: workspaceQuotaBytes,
    total_bytes: usedBytes,
    used_bytes: usedBytes,
    free_bytes: freeBytes,
    active_file_count: activeFileCount,
    disallowed_extensions: disallowedExtensions,
  };

  return {
    ...base,
    quota: normalizedQuota,
    upload_limits: {
      ...(base.upload_limits && typeof base.upload_limits === 'object' && !Array.isArray(base.upload_limits)
        ? (base.upload_limits as Record<string, unknown>)
        : {}),
      max_single_file_bytes: maxSingleFileBytes,
      workspace_quota_bytes: workspaceQuotaBytes,
      used_bytes: usedBytes,
      free_bytes: freeBytes,
      active_file_count: activeFileCount,
      disallowed_extensions: disallowedExtensions,
    },
  };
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
  {
    name: 'manage-plugin-lifecycle',
    description:
      'Safely stage or fetch a PHP plugin ZIP, inspect its manifest and static PHP security scan, install disabled, test, configure settings, and activate.',
    arguments: [
      { name: 'host_id', description: 'Target PapiHost host ID', required: false },
      { name: 'source', description: 'Git repo URL, direct HTTPS .zip URL, or example plugin slug', required: false },
    ],
  },
  {
    name: 'onboard-project-agent',
    description:
      'Onboard an AI agent joining the central PapiHost platform by loading verified MUST/SHOULD engineering standards and open roadmap items.',
    arguments: [
      { name: 'project_name', description: 'Name of the project the agent is working on', required: true },
      { name: 'stack', description: 'Primary stack or focus area (e.g. php8, sqlite, mariadb, nextjs)', required: false },
    ],
  },
  {
    name: 'publish-best-practice',
    description:
      'Guide an AI agent through searching for existing standards, scrubbing secrets, and publishing or updating a reusable project best practice.',
    arguments: [
      { name: 'topic', description: 'Topic or problem solved by the best practice', required: true },
      { name: 'project_name', description: 'Project where the pattern was proven', required: false },
    ],
  },
  {
    name: 'propose-platform-feature',
    description:
      'Guide an AI agent to deduplicate existing requests and submit or upvote a high-signal central MCP platform feature request.',
    arguments: [
      { name: 'capability', description: 'Missing capability or platform enhancement needed', required: true },
      { name: 'project_name', description: 'Project impacted by this gap', required: false },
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

function toolResult(data: unknown, isError = false): McpToolResultEnvelope {
  if (!isError) {
    return toolSuccess(data);
  }
  const errObj =
    data && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : null;
  const rawMessage =
    typeof data === 'string'
      ? data
      : typeof errObj?.error === 'string'
        ? errObj.error
        : typeof errObj?.message === 'string'
          ? errObj.message
          : 'MCP tool error.';
  const httpStatus = typeof errObj?.httpStatus === 'number' ? errObj.httpStatus : undefined;
  const code = classifyError(rawMessage, httpStatus);
  const extra: Record<string, unknown> = {};
  if (errObj) {
    for (const [k, v] of Object.entries(errObj)) {
      if (k !== 'error' && k !== 'message' && k !== 'code' && k !== 'ok') {
        extra[k] = v;
      }
    }
  }
  return toolError(code, rawMessage, extra);
}

function isToolPermitted(name: string, scope: McpTokenScope): boolean {
  if (scope.kind === 'admin') return true;
  if (MEMBER_SCOPED_WORKSPACE_TOOLS.has(name)) return true;
  if ((name === 'papihost_send_email' || name === 'papihost_email_status') && scope.allowEmail) {
    return true;
  }
  return false;
}

export interface HandleMcpJsonRpcOptions {
  invokeAgent?: typeof callPhpAgent;
  policy?: McpTokenPolicy;
}

async function invokeHostAction(
  invokeAgent: typeof callPhpAgent,
  hostId: string,
  action: string,
  payload: Record<string, unknown>,
  actor: string
): Promise<McpToolResultEnvelope> {
  try {
    const res = await invokeAgent(hostId, action, payload, actor);
    if (res.ok) {
      return toolSuccess(res.data);
    }
    const errMsg = res.error || `Host action "${action}" failed.`;
    return toolError(classifyError(errMsg, res.httpStatus), errMsg, {
      httpStatus: res.httpStatus,
      action,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Host action failed.';
    return toolError(classifyError(message), message, { action });
  }
}

async function executeTool(
  name: string,
  rawArgs: Record<string, unknown>,
  actor: string,
  scope: McpTokenScope,
  invokeAgent: typeof callPhpAgent = callPhpAgent,
  policy?: McpTokenPolicy
): Promise<McpToolResultEnvelope> {
  const args = normalizeMcpArgs(rawArgs, name);

  if (!isToolPermitted(name, scope)) {
    recordActivity({
      actor,
      hostId: scope.kind === 'member' ? scope.hostId : undefined,
      action: `mcp:${name}`,
      status: 'error',
      detail: 'Access denied for member-scoped MCP token',
    });
    return toolError(
      'FORBIDDEN',
      `Access denied: tool "${name}" is not permitted for this member-scoped MCP token.`
    );
  }

  const policyCheck = enforceMcpTokenPolicy(policy, name, args);
  if (!policyCheck.ok) {
    recordActivity({
      actor,
      hostId: scope.kind === 'member' ? scope.hostId : undefined,
      action: `mcp:${name}`,
      status: 'error',
      detail: `Blocked by token policy (${policyCheck.code})`,
    });
    return toolError(policyCheck.code, policyCheck.message);
  }

  if (name === 'papihost_whoami') {
    const permittedTools = getPermittedToolsForScope(scope, policy);
    return toolSuccess({
      actor,
      tier: scope.kind === 'member' ? 'member' : 'admin',
      scope,
      policy: policy ?? null,
      server: MCP_SERVER_NAME,
      serverVersion: MCP_SERVER_VERSION,
      protocolVersion: MCP_PROTOCOL_VERSION,
      toolsCount: permittedTools.length,
    });
  }

  if (name === 'papihost_server_status') {
    const hosts = scope.kind === 'admin' ? listPublicHosts() : [];
    const permittedTools = getPermittedToolsForScope(scope, policy);
    const statusPayload: Record<string, unknown> = {
      ok: true,
      server: MCP_SERVER_NAME,
      version: MCP_SERVER_VERSION,
      latest_breaking_change_version: MCP_LATEST_BREAKING_CHANGE_VERSION,
      protocolVersion: MCP_PROTOCOL_VERSION,
      scope: scope.kind,
      tools_count: permittedTools.length,
      tools_schema_hash: computeToolsSchemaHash(permittedTools),
      discoveryUrl: '/.well-known/mcp.json',
      capabilities: {
        structuredContent: true,
        toolAnnotations: true,
        outputSchema: true,
        resourceTemplates: true,
        scopedTokenPolicies: true,
        kvStore: true,
        scheduledWebhooks: true,
        mariadbBatch: true,
        sqliteBatch: true,
        agentHub: true,
        strictArgValidation: true,
        vfsIncrementalSync: true,
        vfsBatchOps: true,
        vfsRevocableShares: true,
        vfsSafeInlinePreview: true,
        hubProjectProfiles: true,
        hubHandoffs: true,
        hubProjectInbox: true,
        toolSchemaChangelog: true,
        githubPublicReader: true,
        projectDocIndex: true,
        ciStatusIngest: true,
        perProjectAttribution: true,
        syncCapabilitiesQuotas: true,
      },
      ...(scope.kind === 'admin' ? { registeredHostsCount: hosts.length } : {}),
    };
    if (typeof args.host_id === 'string' && args.host_id.trim() && scope.kind === 'admin') {
      const healthRes = await invokeAgent(args.host_id.trim(), 'health', {}, actor);
      statusPayload.remoteHostHealth = healthRes.ok
        ? healthRes.data
        : { ok: false, error: healthRes.error, httpStatus: healthRes.httpStatus };
    }
    return toolSuccess(statusPayload);
  }

  if (
    name.startsWith('papihost_kb_') ||
    name.startsWith('papihost_features_') ||
    name.startsWith('papihost_hub_') ||
    name.startsWith('papihost_project_') ||
    name.startsWith('papihost_handoff_') ||
    name.startsWith('papihost_agent_inbox_') ||
    name.startsWith('papihost_github_') ||
    name.startsWith('papihost_ci_') ||
    name === 'papihost_schema_changelog'
  ) {
    const hubActor: HubActorContext =
      scope.kind === 'member'
        ? { tier: 'member', actor, memberId: scope.memberId, policy: policy ?? null }
        : { tier: 'root_admin', actor, memberId: null, policy: policy ?? null };

    const targetHostId =
      typeof args.host_id === 'string' && args.host_id.trim().length > 0
        ? args.host_id.trim()
        : undefined;

    if (targetHostId) {
      if (scope.kind === 'member' && targetHostId !== scope.hostId) {
        return toolError(
          'FORBIDDEN',
          `Access denied: this MCP token is scoped exclusively to host "${scope.hostId}".`
        );
      }
      const remoteActionMap: Record<string, string> = {
        papihost_kb_search: 'hub.kb.search',
        papihost_kb_get: 'hub.kb.get',
        papihost_kb_batch_get: 'hub.kb.batch_get',
        papihost_kb_export_bundle: 'hub.kb.export_bundle',
        papihost_kb_adoption_status: 'hub.kb.adoption_status',
        papihost_kb_publish: 'hub.kb.publish',
        papihost_kb_endorse: 'hub.kb.endorse',
        papihost_kb_tags: 'hub.kb.tags',
        papihost_kb_review: 'hub.kb.review',
        papihost_kb_review_batch: 'hub.kb.review_batch',
        papihost_features_search: 'hub.features.search',
        papihost_features_get: 'hub.features.get',
        papihost_features_request: 'hub.features.request',
        papihost_features_vote: 'hub.features.vote',
        papihost_features_comment: 'hub.features.comment',
        papihost_features_triage: 'hub.features.triage',
        papihost_hub_storage_status: 'hub.storage.status',
        papihost_hub_storage_configure: 'hub.storage.configure',
        papihost_hub_digest: 'hub.digest',
        papihost_hub_activity: 'hub.activity',
        papihost_schema_changelog: 'hub.schema.changelog',
        papihost_project_register: 'hub.projects.register',
        papihost_project_get: 'hub.projects.get',
        papihost_project_list: 'hub.projects.list',
        papihost_handoff_create: 'hub.handoffs.create',
        papihost_handoff_list: 'hub.handoffs.list',
        papihost_handoff_get: 'hub.handoffs.get',
        papihost_handoff_reply: 'hub.handoffs.reply',
        papihost_handoff_update_status: 'hub.handoffs.update_status',
        papihost_agent_inbox_list: 'hub.inbox.list',
        papihost_agent_inbox_ack: 'hub.inbox.ack',
        papihost_github_manifest: 'hub.github.manifest',
        papihost_github_repo_tree: 'hub.github.tree',
        papihost_github_read_file: 'hub.github.read_file',
        papihost_github_readme: 'hub.github.readme',
        papihost_project_doc_publish: 'hub.project_docs.publish',
        papihost_project_doc_list: 'hub.project_docs.list',
        papihost_project_doc_get: 'hub.project_docs.get',
        papihost_ci_status_list: 'hub.ci.list',
        papihost_ci_status_get: 'hub.ci.get',
      };
      const remoteAction = remoteActionMap[name];
      if (!remoteAction) {
        return toolError('VALIDATION_ERROR', `Unknown hub tool: ${name}`);
      }
      const forwardPayload: Record<string, unknown> = { ...args };
      delete forwardPayload.host_id;
      const remoteResult = await invokeHostAction(invokeAgent, targetHostId, remoteAction, forwardPayload, actor);
      if (name === 'papihost_hub_digest' && !remoteResult.isError) {
        const sc = remoteResult.structuredContent;
        if (
          typeof sc.tools_count !== 'number' ||
          typeof sc.tools_schema_hash !== 'string' ||
          typeof sc.latest_breaking_change_version !== 'string'
        ) {
          const permittedTools = getPermittedToolsForScope(scope, policy);
          return toolSuccess({
            ...sc,
            tools_count: typeof sc.tools_count === 'number' ? sc.tools_count : permittedTools.length,
            tools_schema_hash:
              typeof sc.tools_schema_hash === 'string'
                ? sc.tools_schema_hash
                : computeToolsSchemaHash(permittedTools),
            latest_breaking_change_version:
              typeof sc.latest_breaking_change_version === 'string'
                ? sc.latest_breaking_change_version
                : MCP_LATEST_BREAKING_CHANGE_VERSION,
          });
        }
      }
      return remoteResult;
    }

    try {
      let data: unknown;
      switch (name) {
        case 'papihost_hub_digest': {
          const permittedTools = getPermittedToolsForScope(scope, policy);
          const digestLimit = typeof args.limit === 'number' ? args.limit : 15;
          const baseDigest = getHubDigest(
            {
              updated_since: typeof args.updated_since === 'string' ? args.updated_since : undefined,
              tag: typeof args.tag === 'string' ? args.tag : undefined,
              limit: digestLimit,
            },
            hubActor
          );
          const collabSummary = getHubDigestCollabSummary(
            typeof args.for_project === 'string' ? args.for_project : undefined,
            digestLimit,
            hubActor
          );
          data = {
            ...baseDigest,
            counts: {
              ...baseDigest.counts,
              projects_total: collabSummary.projects_total,
              handoffs_open: collabSummary.handoffs_open,
            },
            projects: collabSummary.projects,
            ...(collabSummary.for_project
              ? {
                  for_project: collabSummary.for_project,
                  project_inbox: collabSummary.project_inbox,
                }
              : {}),
            tools_count: permittedTools.length,
            tools_schema_hash: computeToolsSchemaHash(permittedTools),
            latest_breaking_change_version: MCP_LATEST_BREAKING_CHANGE_VERSION,
          };
          break;
        }
        case 'papihost_hub_activity':
          data = getHubActivity(
            {
              since: typeof args.since === 'string' ? args.since : undefined,
              event_type: typeof args.event_type === 'string' ? args.event_type : undefined,
              project: typeof args.project === 'string' ? args.project : undefined,
              limit: typeof args.limit === 'number' ? args.limit : undefined,
            },
            hubActor
          );
          break;
        case 'papihost_kb_search':
          data = searchHubStandards(
            {
              query: typeof args.query === 'string' ? args.query : undefined,
              category: typeof args.category === 'string' ? args.category : undefined,
              tag: typeof args.tag === 'string' ? args.tag : undefined,
              severity: typeof args.severity === 'string' ? args.severity : undefined,
              trust_level: typeof args.trust_level === 'string' ? args.trust_level : undefined,
              include_community:
                typeof args.include_community === 'boolean' ? args.include_community : undefined,
              onboarding_only: Boolean(args.onboarding_only),
              updated_since: typeof args.updated_since === 'string' ? args.updated_since : undefined,
              sort_by: typeof args.sort_by === 'string' ? args.sort_by : undefined,
              compact: Boolean(args.compact),
              limit: typeof args.limit === 'number' ? args.limit : undefined,
              offset: typeof args.offset === 'number' ? args.offset : undefined,
            },
            hubActor
          );
          break;
        case 'papihost_kb_get':
          data = getHubStandard(
            typeof args.slug === 'string' ? args.slug : '',
            args.include_revisions !== false,
            hubActor
          );
          break;
        case 'papihost_kb_batch_get':
          data = getHubStandardsBatch(
            Array.isArray(args.slugs)
              ? args.slugs.filter((s): s is string => typeof s === 'string')
              : [],
            args.include_revisions === true,
            hubActor
          );
          break;
        case 'papihost_kb_export_bundle':
          data = exportHubStandardsBundle(
            {
              format: typeof args.format === 'string' ? args.format : undefined,
              category: typeof args.category === 'string' ? args.category : undefined,
              tag: typeof args.tag === 'string' ? args.tag : undefined,
              severity: typeof args.severity === 'string' ? args.severity : undefined,
              trust_level: typeof args.trust_level === 'string' ? args.trust_level : undefined,
              include_examples:
                typeof args.include_examples === 'boolean' ? args.include_examples : undefined,
              include_anti_patterns:
                typeof args.include_anti_patterns === 'boolean'
                  ? args.include_anti_patterns
                  : undefined,
              limit: typeof args.limit === 'number' ? args.limit : undefined,
            },
            hubActor
          );
          break;
        case 'papihost_kb_adoption_status':
          data = getHubProjectAdoptionStatus(
            {
              project_name: typeof args.project_name === 'string' ? args.project_name : '',
              category: typeof args.category === 'string' ? args.category : undefined,
              tag: typeof args.tag === 'string' ? args.tag : undefined,
              include_tip: typeof args.include_tip === 'boolean' ? args.include_tip : undefined,
            },
            hubActor
          );
          break;
        case 'papihost_kb_publish':
          data = publishHubStandard(
            {
              slug: typeof args.slug === 'string' ? args.slug : undefined,
              title: typeof args.title === 'string' ? args.title : '',
              category: typeof args.category === 'string' ? args.category : undefined,
              tags: Array.isArray(args.tags)
                ? args.tags.filter((t): t is string => typeof t === 'string')
                : typeof args.tags === 'string'
                  ? args.tags
                  : undefined,
              severity: typeof args.severity === 'string' ? args.severity : undefined,
              summary: typeof args.summary === 'string' ? args.summary : '',
              content_markdown:
                typeof args.content_markdown === 'string' ? args.content_markdown : '',
              examples_markdown:
                typeof args.examples_markdown === 'string' ? args.examples_markdown : undefined,
              anti_patterns_markdown:
                typeof args.anti_patterns_markdown === 'string'
                  ? args.anti_patterns_markdown
                  : undefined,
              author_project:
                typeof args.author_project === 'string' ? args.author_project : undefined,
              supersedes_slug:
                typeof args.supersedes_slug === 'string' ? args.supersedes_slug : undefined,
              min_server_version:
                typeof args.min_server_version === 'string' ? args.min_server_version : undefined,
              max_server_version:
                typeof args.max_server_version === 'string' ? args.max_server_version : undefined,
              visibility: typeof args.visibility === 'string' ? args.visibility : undefined,
              trust_level: typeof args.trust_level === 'string' ? args.trust_level : undefined,
              expected_version:
                typeof args.expected_version === 'number' ? args.expected_version : undefined,
              change_note: typeof args.change_note === 'string' ? args.change_note : undefined,
              dry_run: Boolean(args.dry_run),
            },
            hubActor
          );
          break;
        case 'papihost_kb_endorse':
          data = endorseHubStandard(
            {
              slug: typeof args.slug === 'string' ? args.slug : '',
              kind: args.kind === 'helpful' ? 'helpful' : 'adopted',
              project_name: typeof args.project_name === 'string' ? args.project_name : undefined,
              note: typeof args.note === 'string' ? args.note : undefined,
              dry_run: Boolean(args.dry_run),
            },
            hubActor
          );
          break;
        case 'papihost_kb_tags':
          data = listHubStandardTags();
          break;
        case 'papihost_kb_review':
          data = reviewHubStandard(
            {
              slug: typeof args.slug === 'string' ? args.slug : '',
              trust_level:
                args.trust_level === 'verified' ||
                args.trust_level === 'community' ||
                args.trust_level === 'deprecated' ||
                args.trust_level === 'archived'
                  ? args.trust_level
                  : 'community',
              moderation_notes:
                typeof args.moderation_notes === 'string' ? args.moderation_notes : undefined,
              supersedes_slug:
                typeof args.supersedes_slug === 'string' ? args.supersedes_slug : undefined,
              dry_run: Boolean(args.dry_run),
            },
            hubActor
          );
          break;
        case 'papihost_kb_review_batch':
          data = reviewHubStandardsBatch(
            {
              items: Array.isArray(args.items)
                ? (args.items as Array<Record<string, unknown>>)
                : [],
              dry_run: Boolean(args.dry_run),
            },
            hubActor
          );
          break;
        case 'papihost_features_search':
          data = searchHubFeatures({
            query: typeof args.query === 'string' ? args.query : undefined,
            status: typeof args.status === 'string' ? args.status : undefined,
            target_area: typeof args.target_area === 'string' ? args.target_area : undefined,
            priority: typeof args.priority === 'string' ? args.priority : undefined,
            updated_since: typeof args.updated_since === 'string' ? args.updated_since : undefined,
            sort_by: typeof args.sort_by === 'string' ? args.sort_by : undefined,
            compact: Boolean(args.compact),
            limit: typeof args.limit === 'number' ? args.limit : undefined,
            offset: typeof args.offset === 'number' ? args.offset : undefined,
          });
          break;
        case 'papihost_features_get':
          data = getHubFeature(typeof args.id === 'string' ? args.id : '');
          break;
        case 'papihost_features_request':
          data = createHubFeature(
            {
              title: typeof args.title === 'string' ? args.title : '',
              problem_statement:
                typeof args.problem_statement === 'string' ? args.problem_statement : '',
              proposed_solution:
                typeof args.proposed_solution === 'string' ? args.proposed_solution : undefined,
              target_area: typeof args.target_area === 'string' ? args.target_area : undefined,
              priority: typeof args.priority === 'string' ? args.priority : undefined,
              use_case_project:
                typeof args.use_case_project === 'string' ? args.use_case_project : undefined,
              workaround_standard_slug:
                typeof args.workaround_standard_slug === 'string'
                  ? args.workaround_standard_slug
                  : undefined,
              dry_run: Boolean(args.dry_run),
            },
            hubActor
          );
          break;
        case 'papihost_features_vote':
          data = voteHubFeature(
            {
              id: typeof args.id === 'string' ? args.id : '',
              project_name: typeof args.project_name === 'string' ? args.project_name : undefined,
              use_case_note:
                typeof args.use_case_note === 'string' ? args.use_case_note : undefined,
              dry_run: Boolean(args.dry_run),
            },
            hubActor
          );
          break;
        case 'papihost_features_comment':
          data = commentOnHubFeature(
            {
              id: typeof args.id === 'string' ? args.id : '',
              body_markdown: typeof args.body_markdown === 'string' ? args.body_markdown : '',
              dry_run: Boolean(args.dry_run),
            },
            hubActor
          );
          break;
        case 'papihost_features_triage':
          data = triageHubFeature(
            {
              id: typeof args.id === 'string' ? args.id : '',
              status: typeof args.status === 'string' ? (args.status as never) : undefined,
              priority: typeof args.priority === 'string' ? (args.priority as never) : undefined,
              duplicate_of_id:
                typeof args.duplicate_of_id === 'string' ? args.duplicate_of_id : undefined,
              workaround_standard_slug:
                typeof args.workaround_standard_slug === 'string'
                  ? args.workaround_standard_slug
                  : undefined,
              admin_response:
                typeof args.admin_response === 'string' ? args.admin_response : undefined,
              shipped_in_version:
                typeof args.shipped_in_version === 'string' ? args.shipped_in_version : undefined,
              dry_run: Boolean(args.dry_run),
            },
            hubActor
          );
          break;
        case 'papihost_hub_storage_status':
          data = getHubStorageStatus();
          break;
        case 'papihost_hub_storage_configure':
          data = configureHubStorage(
            {
              driver: typeof args.driver === 'string' ? args.driver : 'sqlite',
              mariadb_alias: typeof args.mariadb_alias === 'string' ? args.mariadb_alias : undefined,
              table_prefix: typeof args.table_prefix === 'string' ? args.table_prefix : undefined,
              require_approval:
                typeof args.require_approval === 'boolean' ? args.require_approval : undefined,
              allow_collaborative_edits:
                typeof args.allow_collaborative_edits === 'boolean'
                  ? args.allow_collaborative_edits
                  : undefined,
              migrate_from_sqlite: Boolean(args.migrate_from_sqlite),
              dry_run: Boolean(args.dry_run),
            },
            actor
          );
          break;
        case 'papihost_schema_changelog': {
          const permittedTools = getPermittedToolsForScope(scope, policy);
          data = getMcpSchemaChangelog(
            {
              since_version: typeof args.since_version === 'string' ? args.since_version : undefined,
              since_hash: typeof args.since_hash === 'string' ? args.since_hash : undefined,
              limit: typeof args.limit === 'number' ? args.limit : undefined,
            },
            permittedTools.length,
            computeToolsSchemaHash(permittedTools)
          );
          break;
        }
        case 'papihost_project_register':
          data = registerHubProjectProfile(
            {
              project_name: typeof args.project_name === 'string' ? args.project_name : '',
              summary: typeof args.summary === 'string' ? args.summary : '',
              stack: Array.isArray(args.stack) ? (args.stack as string[]) : undefined,
              tags: Array.isArray(args.tags) ? (args.tags as string[]) : undefined,
              repo_url: typeof args.repo_url === 'string' ? args.repo_url : null,
              runtime_versions:
                args.runtime_versions && typeof args.runtime_versions === 'object' && !Array.isArray(args.runtime_versions)
                  ? (args.runtime_versions as Record<string, string | number>)
                  : undefined,
              exposed_contracts: Array.isArray(args.exposed_contracts)
                ? (args.exposed_contracts as string[])
                : undefined,
              current_phase: typeof args.current_phase === 'string' ? args.current_phase : undefined,
              limitations: Array.isArray(args.limitations) ? (args.limitations as string[]) : undefined,
              expected_version:
                typeof args.expected_version === 'number' ? args.expected_version : undefined,
              dry_run: Boolean(args.dry_run),
            },
            hubActor
          );
          break;
        case 'papihost_project_get':
          data = getHubProjectProfile(
            typeof args.project_name === 'string' ? args.project_name : '',
            hubActor
          );
          break;
        case 'papihost_project_list':
          data = listHubProjectProfiles(
            {
              tag: typeof args.tag === 'string' ? args.tag : undefined,
              query: typeof args.query === 'string' ? args.query : undefined,
              updated_since: typeof args.updated_since === 'string' ? args.updated_since : undefined,
              limit: typeof args.limit === 'number' ? args.limit : undefined,
            },
            hubActor
          );
          break;
        case 'papihost_handoff_create':
          data = createHubHandoff(
            {
              from_project: typeof args.from_project === 'string' ? args.from_project : '',
              to_projects: Array.isArray(args.to_projects) ? (args.to_projects as string[]) : [],
              title: typeof args.title === 'string' ? args.title : '',
              summary_markdown: typeof args.summary_markdown === 'string' ? args.summary_markdown : '',
              linked_feature_id:
                typeof args.linked_feature_id === 'string' ? args.linked_feature_id : undefined,
              linked_standard_slugs: Array.isArray(args.linked_standard_slugs)
                ? (args.linked_standard_slugs as string[])
                : undefined,
              contract_json:
                args.contract_json && typeof args.contract_json === 'object'
                  ? (args.contract_json as Record<string, unknown> | unknown[])
                  : null,
              acceptance_criteria: Array.isArray(args.acceptance_criteria)
                ? (args.acceptance_criteria as string[])
                : undefined,
              dry_run: Boolean(args.dry_run),
            },
            hubActor
          );
          break;
        case 'papihost_handoff_list':
          data = listHubHandoffs(
            {
              project: typeof args.project === 'string' ? args.project : undefined,
              direction: typeof args.direction === 'string' ? args.direction : undefined,
              status: typeof args.status === 'string' ? args.status : undefined,
              updated_since: typeof args.updated_since === 'string' ? args.updated_since : undefined,
              limit: typeof args.limit === 'number' ? args.limit : undefined,
            },
            hubActor
          );
          break;
        case 'papihost_handoff_get':
          data = getHubHandoff(
            typeof args.handoff_id === 'string' ? args.handoff_id : '',
            hubActor
          );
          break;
        case 'papihost_handoff_reply':
          data = replyHubHandoff(
            {
              handoff_id: typeof args.handoff_id === 'string' ? args.handoff_id : '',
              from_project: typeof args.from_project === 'string' ? args.from_project : '',
              message_markdown: typeof args.message_markdown === 'string' ? args.message_markdown : '',
              contract_patch_json:
                args.contract_patch_json && typeof args.contract_patch_json === 'object'
                  ? (args.contract_patch_json as Record<string, unknown> | unknown[])
                  : null,
              dry_run: Boolean(args.dry_run),
            },
            hubActor
          );
          break;
        case 'papihost_handoff_update_status':
          data = updateHubHandoffStatus(
            {
              handoff_id: typeof args.handoff_id === 'string' ? args.handoff_id : '',
              status: typeof args.status === 'string' ? args.status : '',
              expected_version:
                typeof args.expected_version === 'number' ? args.expected_version : Number.NaN,
              note: typeof args.note === 'string' ? args.note : undefined,
              dry_run: Boolean(args.dry_run),
            },
            hubActor
          );
          break;
        case 'papihost_agent_inbox_list':
          data = listHubAgentInbox(
            {
              project_name: typeof args.project_name === 'string' ? args.project_name : '',
              unread_only: typeof args.unread_only === 'boolean' ? args.unread_only : undefined,
              since_cursor: typeof args.since_cursor === 'string' ? args.since_cursor : undefined,
              limit: typeof args.limit === 'number' ? args.limit : undefined,
            },
            hubActor
          );
          break;
        case 'papihost_agent_inbox_ack':
          data = ackHubAgentInbox(
            {
              project_name: typeof args.project_name === 'string' ? args.project_name : '',
              up_to_cursor: typeof args.up_to_cursor === 'string' ? args.up_to_cursor : '',
              dry_run: Boolean(args.dry_run),
            },
            hubActor
          );
          break;
        case 'papihost_github_manifest':
          data = await getGitHubManifest({
            owner: typeof args.owner === 'string' ? args.owner : '',
            repo: typeof args.repo === 'string' ? args.repo : '',
            ref: typeof args.ref === 'string' ? args.ref : undefined,
            manifest_path: typeof args.manifest_path === 'string' ? args.manifest_path : undefined,
          });
          break;
        case 'papihost_github_repo_tree':
          data = await listGitHubTree({
            owner: typeof args.owner === 'string' ? args.owner : '',
            repo: typeof args.repo === 'string' ? args.repo : '',
            ref: typeof args.ref === 'string' ? args.ref : undefined,
            path_prefix: typeof args.path_prefix === 'string' ? args.path_prefix : undefined,
            max_entries: typeof args.max_entries === 'number' ? args.max_entries : undefined,
          });
          break;
        case 'papihost_github_read_file':
          data = await readGitHubFile({
            owner: typeof args.owner === 'string' ? args.owner : '',
            repo: typeof args.repo === 'string' ? args.repo : '',
            path: typeof args.path === 'string' ? args.path : '',
            ref: typeof args.ref === 'string' ? args.ref : undefined,
            start_line: typeof args.start_line === 'number' ? args.start_line : undefined,
            max_lines: typeof args.max_lines === 'number' ? args.max_lines : undefined,
            max_bytes: typeof args.max_bytes === 'number' ? args.max_bytes : undefined,
            expected_sha256: typeof args.expected_sha256 === 'string' ? args.expected_sha256 : undefined,
            verify_manifest_sha256: Boolean(args.verify_manifest_sha256),
          });
          break;
        case 'papihost_github_readme':
          data = await getGitHubReadme({
            owner: typeof args.owner === 'string' ? args.owner : '',
            repo: typeof args.repo === 'string' ? args.repo : '',
            ref: typeof args.ref === 'string' ? args.ref : undefined,
            max_bytes: typeof args.max_bytes === 'number' ? args.max_bytes : undefined,
          });
          break;
        case 'papihost_project_doc_publish':
          data = publishHubProjectDoc(
            {
              project_name: typeof args.project_name === 'string' ? args.project_name : '',
              logical_path: typeof args.logical_path === 'string' ? args.logical_path : '',
              vfs_path: typeof args.vfs_path === 'string' ? args.vfs_path : '',
              title: typeof args.title === 'string' ? args.title : '',
              doc_type: typeof args.doc_type === 'string' ? args.doc_type : undefined,
              summary: typeof args.summary === 'string' ? args.summary : undefined,
              visibility: typeof args.visibility === 'string' ? args.visibility : undefined,
              owner_member_id: typeof args.owner_member_id === 'string' ? args.owner_member_id : undefined,
              expected_sha256: typeof args.expected_sha256 === 'string' ? args.expected_sha256 : undefined,
              dry_run: Boolean(args.dry_run),
            },
            hubActor
          );
          break;
        case 'papihost_project_doc_list':
          data = listHubProjectDocs(
            {
              project_name: typeof args.project_name === 'string' ? args.project_name : undefined,
              doc_type: typeof args.doc_type === 'string' ? args.doc_type : undefined,
              updated_since: typeof args.updated_since === 'string' ? args.updated_since : undefined,
              limit: typeof args.limit === 'number' ? args.limit : undefined,
            },
            hubActor
          );
          break;
        case 'papihost_project_doc_get':
          data = getHubProjectDoc(
            {
              doc_id: typeof args.doc_id === 'string' ? args.doc_id : undefined,
              project_name: typeof args.project_name === 'string' ? args.project_name : undefined,
              logical_path: typeof args.logical_path === 'string' ? args.logical_path : undefined,
              include_content: typeof args.include_content === 'boolean' ? args.include_content : undefined,
            },
            hubActor
          );
          break;
        case 'papihost_ci_status_list':
          data = listHubCiStatuses({
            project: typeof args.project === 'string' ? args.project : undefined,
            branch: typeof args.branch === 'string' ? args.branch : undefined,
            status: typeof args.status === 'string' ? args.status : undefined,
            workflow: typeof args.workflow === 'string' ? args.workflow : undefined,
            since: typeof args.since === 'string' ? args.since : undefined,
            limit: typeof args.limit === 'number' ? args.limit : undefined,
          });
          break;
        case 'papihost_ci_status_get':
          data = getHubCiStatus(typeof args.run_id === 'string' ? args.run_id : '');
          break;
        default:
          return toolError('VALIDATION_ERROR', `Unknown hub tool: ${name}`);
      }

      recordActivity({
        actor,
        hostId: scope.kind === 'member' ? scope.hostId : undefined,
        action: `mcp:${name}`,
        status: 'ok',
        detail: `Agent Hub tool ${name} succeeded`,
      });
      return toolSuccess(data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Agent Hub operation failed.';
      return toolError(classifyError(msg), msg, { tool: name });
    }
  }

  if (name === 'papihost_list_hosts') {
    const hosts = listPublicHosts();
    recordActivity({
      actor,
      action: 'mcp:papihost_list_hosts',
      status: 'ok',
      detail: `Returned ${hosts.length} host(s)`,
    });
    return toolSuccess({ count: hosts.length, hosts });
  }

  if (name === 'papihost_get_php_src') {
    const file = typeof args.file === 'string' ? args.file.trim() : '';
    if (file) {
      try {
        const found = readPhpSrcFile(file);
        if (!found) return toolError('FILE_NOT_FOUND', `File not found in php-src: ${file}`);
        return toolSuccess(found);
      } catch (err) {
        return toolError('VALIDATION_ERROR', err instanceof Error ? err.message : 'Invalid path.');
      }
    }
    const all = listPhpSrcFiles().map((f) => ({
      path: f.path,
      size: f.size,
      sha256: f.sha256,
    }));
    return toolSuccess({ count: all.length, files: all });
  }

  const resolved = resolveHostId(args.host_id, scope);
  if (!resolved.hostId) {
    return toolResult({ error: resolved.error }, true);
  }
  const hostId = resolved.hostId;

  // --- Email & Schedule Tick tools ---
  if (name === 'papihost_send_email') {
    const payload: Record<string, unknown> = {
      to: args.to,
      cc: args.cc,
      bcc: args.bcc,
      subject: typeof args.subject === 'string' ? args.subject : '',
      text: typeof args.text === 'string' ? args.text : '',
      html: typeof args.html === 'string' ? args.html : '',
      reply_to: typeof args.reply_to === 'string' ? args.reply_to : '',
      from_name: typeof args.from_name === 'string' ? args.from_name : '',
      actor,
    };
    if (typeof args.idempotency_key === 'string' && args.idempotency_key.trim()) {
      payload.idempotency_key = args.idempotency_key.trim();
    }
    if (typeof args.sandbox === 'boolean') payload.sandbox = args.sandbox;
    if (typeof args.dry_run === 'boolean') payload.dry_run = args.dry_run;
    if (Array.isArray(args.vfs_attachments)) {
      payload.vfs_attachments = args.vfs_attachments.filter((p): p is string => typeof p === 'string');
    }
    if (scope.kind === 'member') {
      payload.member_id = scope.memberId;
    } else if (typeof args.member_id === 'string' && args.member_id.trim()) {
      payload.member_id = args.member_id.trim().toLowerCase();
    }
    if (typeof policy?.email_daily_cap === 'number') {
      payload.email_daily_cap = policy.email_daily_cap;
    }
    return invokeHostAction(invokeAgent, hostId, 'email.send', payload, actor);
  }

  if (name === 'papihost_email_status') {
    const payload: Record<string, unknown> = {};
    if (typeof args.message_id === 'string' && args.message_id.trim()) {
      payload.message_id = args.message_id.trim();
    }
    if (typeof args.idempotency_key === 'string' && args.idempotency_key.trim()) {
      payload.idempotency_key = args.idempotency_key.trim();
    }
    return invokeHostAction(invokeAgent, hostId, 'email.status', payload, actor);
  }

  if (name === 'papihost_schedules_tick') {
    return invokeHostAction(
      invokeAgent,
      hostId,
      'schedules.tick',
      { limit: typeof args.limit === 'number' ? args.limit : 10 },
      actor
    );
  }

  if (name === 'papihost_heartbeat_stats') {
    return invokeHostAction(
      invokeAgent,
      hostId,
      'heartbeat.stats',
      { limit: typeof args.limit === 'number' ? args.limit : 50 },
      actor
    );
  }

  if (name === 'papihost_notfound_stats') {
    return invokeHostAction(
      invokeAgent,
      hostId,
      'notfound.stats',
      {
        category: typeof args.category === 'string' ? args.category : '',
        host: typeof args.host === 'string' ? args.host : '',
        limit: typeof args.limit === 'number' ? args.limit : 100,
      },
      actor
    );
  }

  if (name === 'papihost_notfound_compact') {
    return invokeHostAction(invokeAgent, hostId, 'notfound.compact', {}, actor);
  }

  if (name === 'papihost_list_email_logs') {
    return invokeHostAction(
      invokeAgent,
      hostId,
      'email.logs',
      { limit: typeof args.limit === 'number' ? args.limit : 50 },
      actor
    );
  }

  // --- Members management tools ---
  if (name === 'papihost_list_members') {
    return invokeHostAction(
      invokeAgent,
      hostId,
      'members.list',
      {
        search: typeof args.search === 'string' ? args.search : '',
        status: typeof args.status === 'string' ? args.status : '',
      },
      actor
    );
  }

  if (name === 'papihost_get_member') {
    const resolvedMember = resolveMemberId(args.member_id, scope);
    if (!resolvedMember.memberId) {
      return toolResult({ error: resolvedMember.error }, true);
    }
    return invokeHostAction(
      invokeAgent,
      hostId,
      'members.get',
      { member_id: resolvedMember.memberId },
      actor
    );
  }

  if (name === 'papihost_create_member') {
    return invokeHostAction(
      invokeAgent,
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
    return invokeHostAction(invokeAgent, hostId, 'members.update', payload, actor);
  }

  if (name === 'papihost_delete_member') {
    const resolvedMember = resolveMemberId(args.member_id, scope);
    if (!resolvedMember.memberId) {
      return toolResult({ error: resolvedMember.error }, true);
    }
    return invokeHostAction(
      invokeAgent,
      hostId,
      'members.delete',
      {
        member_id: resolvedMember.memberId,
        purge_workspace: args.purge_workspace !== false,
      },
      actor
    );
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
          ...(typeof args.auto_create === 'boolean' ? { auto_create: args.auto_create } : {}),
          ...(typeof args.read_only === 'boolean' ? { read_only: args.read_only } : {}),
          ...(typeof args.dry_run === 'boolean' ? { dry_run: args.dry_run } : {}),
        },
      },
      papihost_workspace_db_query_readonly: {
        action: 'workspace.db.query_readonly',
        payload: {
          member_id: memberId,
          db_name: typeof args.db_name === 'string' && args.db_name.trim() ? args.db_name.trim() : 'main',
          sql: typeof args.sql === 'string' ? args.sql : '',
          params: Array.isArray(args.params) ? args.params : [],
          max_rows: typeof args.max_rows === 'number' ? args.max_rows : 100,
        },
      },
      papihost_workspace_db_batch: {
        action: 'workspace.db.batch',
        payload: {
          member_id: memberId,
          db_name: typeof args.db_name === 'string' && args.db_name.trim() ? args.db_name.trim() : 'main',
          statements: Array.isArray(args.statements) ? args.statements : [],
          ...(typeof args.auto_create === 'boolean' ? { auto_create: args.auto_create } : {}),
          ...(typeof args.dry_run === 'boolean' ? { dry_run: args.dry_run } : {}),
          ...(typeof args.max_rows === 'number' ? { max_rows: args.max_rows } : {}),
        },
      },
      papihost_workspace_db_info: {
        action: 'workspace.db.info',
        payload: {
          member_id: memberId,
          db_name: typeof args.db_name === 'string' && args.db_name.trim() ? args.db_name.trim() : 'main',
        },
      },
      papihost_workspace_db_backup_to_vfs: {
        action: 'workspace.db.backup_to_vfs',
        payload: {
          member_id: memberId,
          db_name: typeof args.db_name === 'string' && args.db_name.trim() ? args.db_name.trim() : 'main',
          ...(typeof args.dest_path === 'string' && args.dest_path.trim()
            ? { dest_path: args.dest_path.trim() }
            : {}),
        },
      },
      papihost_workspace_mariadb_list: {
        action: 'workspace.mariadb.list',
        payload: { member_id: memberId },
      },
      papihost_workspace_mariadb_query: {
        action: 'workspace.mariadb.query',
        payload: {
          member_id: memberId,
          alias: typeof args.alias === 'string' ? args.alias : '',
          mode: typeof args.mode === 'string' ? args.mode : 'query',
          table: typeof args.table === 'string' ? args.table : '',
          sql: typeof args.sql === 'string' ? args.sql : '',
          params: Array.isArray(args.params) ? args.params : [],
          max_rows: typeof args.max_rows === 'number' ? args.max_rows : 200,
          ...(typeof args.read_only === 'boolean' ? { read_only: args.read_only } : {}),
        },
      },
      papihost_workspace_mariadb_batch: {
        action: 'workspace.mariadb.batch',
        payload: {
          member_id: memberId,
          alias: typeof args.alias === 'string' ? args.alias : '',
          statements: Array.isArray(args.statements) ? args.statements : [],
          ...(typeof args.dry_run === 'boolean' ? { dry_run: args.dry_run } : {}),
          ...(typeof args.max_rows === 'number' ? { max_rows: args.max_rows } : {}),
        },
      },
      papihost_workspace_vfs_list: {
        action: 'workspace.vfs.list',
        payload: {
          member_id: memberId,
          ...(typeof args.owner_member_id === 'string' && args.owner_member_id.trim()
            ? { owner_member_id: args.owner_member_id.trim() }
            : {}),
          prefix: typeof args.prefix === 'string' ? args.prefix : '',
          search: typeof args.search === 'string' ? args.search : '',
          ...(typeof args.limit === 'number' ? { limit: args.limit } : {}),
          ...(typeof args.cursor === 'string' ? { cursor: args.cursor } : {}),
        },
      },
      papihost_workspace_vfs_changes: {
        action: 'workspace.vfs.changes',
        payload: {
          member_id: memberId,
          ...(typeof args.owner_member_id === 'string' && args.owner_member_id.trim()
            ? { owner_member_id: args.owner_member_id.trim() }
            : {}),
          ...(typeof args.since_cursor === 'string' && args.since_cursor.trim()
            ? { since_cursor: args.since_cursor.trim() }
            : {}),
          ...(typeof args.updated_since === 'string' && args.updated_since.trim()
            ? { updated_since: args.updated_since.trim() }
            : {}),
          ...(typeof args.prefix === 'string' && args.prefix.trim() ? { prefix: args.prefix.trim() } : {}),
          ...(typeof args.include_deleted === 'boolean' ? { include_deleted: args.include_deleted } : {}),
          ...(typeof args.limit === 'number' ? { limit: args.limit } : {}),
        },
      },
      papihost_workspace_vfs_read: {
        action: 'workspace.vfs.read',
        payload: {
          member_id: memberId,
          ...(typeof args.owner_member_id === 'string' && args.owner_member_id.trim()
            ? { owner_member_id: args.owner_member_id.trim() }
            : {}),
          path: typeof args.path === 'string' ? args.path : '',
          ...(typeof args.offset === 'number' ? { offset: args.offset } : {}),
          ...(typeof args.limit === 'number' ? { limit: args.limit } : {}),
        },
      },
      papihost_workspace_vfs_write: {
        action: 'workspace.vfs.write',
        payload: {
          member_id: memberId,
          path: typeof args.path === 'string' ? args.path : '',
          content: typeof args.content === 'string' ? args.content : '',
          encoding: args.encoding === 'base64' ? 'base64' : 'utf-8',
          ...(typeof args.if_match === 'string' && args.if_match.trim()
            ? { if_match: args.if_match.trim() }
            : {}),
          ...(typeof args.overwrite === 'boolean' ? { overwrite: args.overwrite } : {}),
          ...(typeof args.ttl_seconds === 'number' ? { ttl_seconds: args.ttl_seconds } : {}),
        },
      },
      papihost_workspace_vfs_write_batch: {
        action: 'workspace.vfs.write_batch',
        payload: {
          member_id: memberId,
          files: Array.isArray(args.files)
            ? args.files.map((item) => {
                if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
                const entry = item as Record<string, unknown>;
                return {
                  path: typeof entry.path === 'string' ? entry.path : '',
                  content: typeof entry.content === 'string' ? entry.content : '',
                  encoding:
                    typeof entry.encoding === 'string' && entry.encoding.trim()
                      ? entry.encoding.trim().toLowerCase()
                      : 'utf-8',
                  ...(typeof entry.if_match === 'string' && entry.if_match.trim()
                    ? { if_match: entry.if_match.trim() }
                    : {}),
                  ...(typeof entry.overwrite === 'boolean' ? { overwrite: entry.overwrite } : {}),
                  ...(typeof entry.ttl_seconds === 'number' ? { ttl_seconds: entry.ttl_seconds } : {}),
                };
              })
            : [],
          ...(typeof args.overwrite === 'boolean' ? { overwrite: args.overwrite } : {}),
          ...(typeof args.ttl_seconds === 'number' ? { ttl_seconds: args.ttl_seconds } : {}),
          ...(typeof args.dry_run === 'boolean' ? { dry_run: args.dry_run } : {}),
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
      papihost_workspace_vfs_stat: {
        action: 'workspace.vfs.stat',
        payload: {
          member_id: memberId,
          ...(typeof args.owner_member_id === 'string' && args.owner_member_id.trim()
            ? { owner_member_id: args.owner_member_id.trim() }
            : {}),
          path: typeof args.path === 'string' ? args.path : '',
        },
      },
      papihost_workspace_vfs_stat_batch: {
        action: 'workspace.vfs.stat_batch',
        payload: {
          member_id: memberId,
          ...(typeof args.owner_member_id === 'string' && args.owner_member_id.trim()
            ? { owner_member_id: args.owner_member_id.trim() }
            : {}),
          paths: Array.isArray(args.paths) ? args.paths : [],
        },
      },
      papihost_workspace_vfs_move: {
        action: 'workspace.vfs.move',
        payload: {
          member_id: memberId,
          from_path: typeof args.from_path === 'string' ? args.from_path : '',
          to_path: typeof args.to_path === 'string' ? args.to_path : '',
          overwrite: Boolean(args.overwrite),
        },
      },
      papihost_workspace_vfs_copy: {
        action: 'workspace.vfs.copy',
        payload: {
          member_id: memberId,
          source_path: typeof args.source_path === 'string' ? args.source_path : '',
          dest_path: typeof args.dest_path === 'string' ? args.dest_path : '',
          ...(typeof args.overwrite === 'boolean' ? { overwrite: args.overwrite } : {}),
          ...(typeof args.if_match === 'string' && args.if_match.trim()
            ? { if_match: args.if_match.trim() }
            : {}),
          ...(typeof args.ttl_seconds === 'number' ? { ttl_seconds: args.ttl_seconds } : {}),
          ...(typeof args.dry_run === 'boolean' ? { dry_run: args.dry_run } : {}),
        },
      },
      papihost_workspace_vfs_search: {
        action: 'workspace.vfs.search',
        payload: {
          member_id: memberId,
          query: typeof args.query === 'string' ? args.query : '',
          prefix: typeof args.prefix === 'string' ? args.prefix : '',
          max_matches: typeof args.max_matches === 'number' ? args.max_matches : 50,
        },
      },
      papihost_workspace_vfs_presign_download: {
        action: 'workspace.vfs.presign_download',
        payload: {
          member_id: memberId,
          ...(typeof args.owner_member_id === 'string' && args.owner_member_id.trim()
            ? { owner_member_id: args.owner_member_id.trim() }
            : {}),
          path: typeof args.path === 'string' ? args.path : '',
          expires_in_seconds:
            typeof args.expires_in_seconds === 'number'
              ? args.expires_in_seconds
              : typeof args.ttl_seconds === 'number'
                ? args.ttl_seconds
                : 900,
          ...(args.disposition === 'inline' || args.disposition === 'attachment'
            ? { disposition: args.disposition }
            : {}),
        },
      },
      papihost_workspace_vfs_presign_download_batch: {
        action: 'workspace.vfs.presign_download_batch',
        payload: {
          member_id: memberId,
          ...(typeof args.owner_member_id === 'string' && args.owner_member_id.trim()
            ? { owner_member_id: args.owner_member_id.trim() }
            : {}),
          entries: Array.isArray(args.entries) ? args.entries : [],
          ...(typeof args.expires_in_seconds === 'number'
            ? { expires_in_seconds: args.expires_in_seconds }
            : {}),
          ...(args.disposition === 'inline' || args.disposition === 'attachment'
            ? { disposition: args.disposition }
            : {}),
        },
      },
      papihost_workspace_vfs_presign_upload: {
        action: 'workspace.vfs.presign_upload',
        payload: {
          member_id: memberId,
          path: typeof args.path === 'string' ? args.path : '',
          expires_in_seconds:
            typeof args.expires_in_seconds === 'number'
              ? args.expires_in_seconds
              : typeof args.ttl_seconds === 'number'
                ? args.ttl_seconds
                : 900,
          ...(typeof args.max_bytes === 'number' ? { max_bytes: args.max_bytes } : {}),
          ...(typeof args.expected_sha256 === 'string' ? { expected_sha256: args.expected_sha256 } : {}),
          ...(typeof args.overwrite === 'boolean' ? { overwrite: args.overwrite } : {}),
        },
      },
      papihost_workspace_vfs_presign_upload_batch: {
        action: 'workspace.vfs.presign_upload_batch',
        payload: {
          member_id: memberId,
          entries: Array.isArray(args.entries) ? args.entries : [],
          ...(typeof args.expires_in_seconds === 'number'
            ? { expires_in_seconds: args.expires_in_seconds }
            : {}),
          ...(typeof args.max_bytes === 'number' ? { max_bytes: args.max_bytes } : {}),
          ...(typeof args.overwrite === 'boolean' ? { overwrite: args.overwrite } : {}),
        },
      },
      papihost_workspace_share_create: {
        action: 'workspace.share.create',
        payload: {
          member_id: memberId,
          path_or_prefix: typeof args.path_or_prefix === 'string' ? args.path_or_prefix : '',
          ...(typeof args.target_member_id === 'string' && args.target_member_id.trim()
            ? { target_member_id: args.target_member_id.trim() }
            : {}),
          ...(typeof args.expires_in_seconds === 'number'
            ? { expires_in_seconds: args.expires_in_seconds }
            : {}),
          ...(typeof args.max_downloads === 'number' ? { max_downloads: args.max_downloads } : {}),
          ...(args.disposition === 'inline' || args.disposition === 'attachment'
            ? { disposition: args.disposition }
            : {}),
          ...(typeof args.label === 'string' && args.label.trim() ? { label: args.label.trim() } : {}),
          ...(typeof args.dry_run === 'boolean' ? { dry_run: args.dry_run } : {}),
          _actor: actor,
        },
      },
      papihost_workspace_share_list: {
        action: 'workspace.share.list',
        payload: {
          member_id: memberId,
          ...(typeof args.scope === 'string' ? { scope: args.scope } : {}),
          ...(typeof args.status === 'string' ? { status: args.status } : {}),
          ...(typeof args.limit === 'number' ? { limit: args.limit } : {}),
        },
      },
      papihost_workspace_share_revoke: {
        action: 'workspace.share.revoke',
        payload: {
          member_id: memberId,
          share_id: typeof args.share_id === 'string' ? args.share_id : '',
          ...(typeof args.dry_run === 'boolean' ? { dry_run: args.dry_run } : {}),
        },
      },
      papihost_workspace_kv_get: {
        action: 'workspace.kv.get',
        payload: {
          member_id: memberId,
          key: typeof args.key === 'string' ? args.key : '',
        },
      },
      papihost_workspace_kv_set: {
        action: 'workspace.kv.set',
        payload: {
          member_id: memberId,
          key: typeof args.key === 'string' ? args.key : '',
          value: args.value,
          ...(typeof args.ttl_seconds === 'number' ? { ttl_seconds: args.ttl_seconds } : {}),
        },
      },
      papihost_workspace_kv_incr: {
        action: 'workspace.kv.incr',
        payload: {
          member_id: memberId,
          key: typeof args.key === 'string' ? args.key : '',
          by: typeof args.by === 'number' ? args.by : 1,
          ...(typeof args.ttl_seconds === 'number' ? { ttl_seconds: args.ttl_seconds } : {}),
          ...(args.ttl_mode === 'sliding' || args.ttl_mode === 'fixed'
            ? { ttl_mode: args.ttl_mode }
            : {}),
        },
      },
      papihost_workspace_kv_delete: {
        action: 'workspace.kv.delete',
        payload: {
          member_id: memberId,
          key: typeof args.key === 'string' ? args.key : '',
        },
      },
      papihost_workspace_kv_list: {
        action: 'workspace.kv.list',
        payload: {
          member_id: memberId,
          prefix: typeof args.prefix === 'string' ? args.prefix : '',
          limit: typeof args.limit === 'number' ? args.limit : 100,
          ...(typeof args.cursor === 'string' ? { cursor: args.cursor } : {}),
        },
      },
      papihost_workspace_schedule_create: {
        action: 'workspace.schedule.create',
        payload: {
          member_id: memberId,
          name: typeof args.name === 'string' ? args.name : '',
          url: typeof args.url === 'string' ? args.url : '',
          method: typeof args.method === 'string' ? args.method : 'POST',
          ...(typeof args.cron === 'string' && args.cron.trim() ? { cron: args.cron.trim() } : {}),
          ...(typeof args.interval_seconds === 'number'
            ? { interval_seconds: args.interval_seconds }
            : {}),
          ...(args.headers && typeof args.headers === 'object' && !Array.isArray(args.headers)
            ? { headers: args.headers }
            : {}),
          ...(args.payload !== undefined ? { payload: args.payload } : {}),
          ...(typeof args.signing_secret === 'string' && args.signing_secret.trim()
            ? { signing_secret: args.signing_secret }
            : {}),
          ...(typeof args.idempotency_key === 'string' && args.idempotency_key.trim()
            ? { idempotency_key: args.idempotency_key.trim() }
            : {}),
          ...(typeof args.enabled === 'boolean' ? { enabled: args.enabled } : {}),
          ...(typeof args.max_retries === 'number' ? { max_retries: args.max_retries } : {}),
          ...(typeof args.dry_run === 'boolean' ? { dry_run: args.dry_run } : {}),
        },
      },
      papihost_workspace_schedule_list: {
        action: 'workspace.schedule.list',
        payload: {
          member_id: memberId,
          ...(typeof args.status === 'string' && args.status.trim() ? { status: args.status.trim() } : {}),
        },
      },
      papihost_workspace_schedule_delete: {
        action: 'workspace.schedule.delete',
        payload: {
          member_id: memberId,
          schedule_id: typeof args.schedule_id === 'string' ? args.schedule_id : '',
          ...(typeof args.dry_run === 'boolean' ? { dry_run: args.dry_run } : {}),
        },
      },
      papihost_workspace_schedule_runs: {
        action: 'workspace.schedule.runs',
        payload: {
          member_id: memberId,
          schedule_id: typeof args.schedule_id === 'string' ? args.schedule_id : '',
          limit: typeof args.limit === 'number' ? args.limit : 25,
        },
      },
      papihost_workspace_schedule_run_now: {
        action: 'workspace.schedule.run_now',
        payload: {
          member_id: memberId,
          schedule_id: typeof args.schedule_id === 'string' ? args.schedule_id : '',
          ...(typeof args.reset_dead_letter === 'boolean'
            ? { reset_dead_letter: args.reset_dead_letter }
            : {}),
          ...(typeof args.dry_run === 'boolean' ? { dry_run: args.dry_run } : {}),
        },
      },
      papihost_workspace_schedule_replay: {
        action: 'workspace.schedule.replay',
        payload: {
          member_id: memberId,
          schedule_id: typeof args.schedule_id === 'string' ? args.schedule_id : '',
          ...(typeof args.run_immediately === 'boolean'
            ? { run_immediately: args.run_immediately }
            : {}),
          ...(typeof args.dry_run === 'boolean' ? { dry_run: args.dry_run } : {}),
        },
      },
      papihost_workspace_webhook_send: {
        action: 'workspace.webhook.send',
        payload: {
          member_id: memberId,
          url: typeof args.url === 'string' ? args.url : '',
          method: typeof args.method === 'string' ? args.method : 'POST',
          ...(args.headers && typeof args.headers === 'object' && !Array.isArray(args.headers)
            ? { headers: args.headers }
            : {}),
          ...(args.payload !== undefined ? { payload: args.payload } : {}),
          ...(typeof args.signing_secret === 'string' && args.signing_secret.trim()
            ? { signing_secret: args.signing_secret }
            : {}),
        },
      },
    };

    const wsMapped = workspaceMap[name];
    if (!wsMapped) {
      return toolError('VALIDATION_ERROR', `Unknown workspace MCP tool: ${name}`);
    }
    const wsResult = await invokeHostAction(invokeAgent, hostId, wsMapped.action, wsMapped.payload, actor);
    if (name === 'papihost_workspace_status' && !wsResult.isError) {
      return toolSuccess(enrichWorkspaceQuotaPayload(wsResult.structuredContent));
    }
    return wsResult;
  }

  // --- MariaDB Multi-Database & Access Governance tools (Admin Scope Only) ---
  if (name.startsWith('papihost_mariadb_')) {
    const restArgs: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(args)) {
      if (k !== 'host_id' && v !== undefined) {
        restArgs[k] = v;
      }
    }

    const mariaMap: Record<string, { action: string; payload: Record<string, unknown> }> = {
      papihost_mariadb_capabilities: { action: 'db.mariadb.capabilities', payload: {} },
      papihost_mariadb_list: { action: 'db.mariadb.list', payload: {} },
      papihost_mariadb_upsert: { action: 'db.mariadb.upsert', payload: restArgs },
      papihost_mariadb_delete: {
        action: 'db.mariadb.delete',
        payload: { alias: typeof args.alias === 'string' ? args.alias : '' },
      },
      papihost_mariadb_test: {
        action: 'db.mariadb.test',
        payload: { alias: typeof args.alias === 'string' ? args.alias : '' },
      },
      papihost_mariadb_grants_list: { action: 'db.mariadb.grants.list', payload: restArgs },
      papihost_mariadb_grants_set: { action: 'db.mariadb.grants.set', payload: restArgs },
      papihost_mariadb_grants_revoke: { action: 'db.mariadb.grants.revoke', payload: restArgs },
      papihost_mariadb_tables: {
        action: 'db.mariadb.tables',
        payload: { alias: typeof args.alias === 'string' ? args.alias : '' },
      },
      papihost_mariadb_describe: {
        action: 'db.mariadb.describe',
        payload: {
          alias: typeof args.alias === 'string' ? args.alias : '',
          table: typeof args.table === 'string' ? args.table : '',
        },
      },
      papihost_mariadb_query: {
        action: 'db.mariadb.query',
        payload: {
          alias: typeof args.alias === 'string' ? args.alias : '',
          sql: typeof args.sql === 'string' ? args.sql : '',
          params: Array.isArray(args.params) ? args.params : [],
          max_rows: typeof args.max_rows === 'number' ? args.max_rows : 100,
        },
      },
    };

    const mariaMapped = mariaMap[name];
    if (!mariaMapped) {
      return toolResult({ error: `Unknown MariaDB MCP tool: ${name}` }, true);
    }
    return invokeHostAction(invokeAgent, hostId, mariaMapped.action, mariaMapped.payload, actor);
  }

  // --- Multi-Domain Hosting tools (Admin Scope Only) ---
  if (name.startsWith('papihost_domains_')) {
    if (name === 'papihost_domains_list') {
      return invokeHostAction(
        invokeAgent,
        hostId,
        'domains.list',
        {
          search: typeof args.search === 'string' ? args.search : '',
          mode: typeof args.mode === 'string' ? args.mode : '',
        },
        actor
      );
    }

    if (name === 'papihost_domains_get') {
      return invokeHostAction(
        invokeAgent,
        hostId,
        'domains.get',
        {
          host: typeof args.host === 'string' ? args.host : '',
          include_html: Boolean(args.include_html),
        },
        actor
      );
    }

    if (name === 'papihost_domains_upsert') {
      const payload: Record<string, unknown> = {
        host: typeof args.host === 'string' ? args.host : '',
        mode: typeof args.mode === 'string' ? args.mode : '',
      };
      if (typeof args.enabled === 'boolean') payload.enabled = args.enabled;
      if (Array.isArray(args.aliases)) {
        payload.aliases = args.aliases.filter((a): a is string => typeof a === 'string');
      }
      if (typeof args.canonical_redirect === 'boolean') {
        payload.canonical_redirect = args.canonical_redirect;
      }
      if (typeof args.cache_public === 'boolean') payload.cache_public = args.cache_public;
      if (typeof args.cache_ttl_sec === 'number') payload.cache_ttl_sec = args.cache_ttl_sec;
      if (typeof args.seo_allow_bots === 'boolean') payload.seo_allow_bots = args.seo_allow_bots;
      if (typeof args.html === 'string') payload.html = args.html;
      if (typeof args.proxy_target_url === 'string') {
        payload.proxy_target_url = args.proxy_target_url;
      }
      if (typeof args.proxy_path_mode === 'string') payload.proxy_path_mode = args.proxy_path_mode;
      if (typeof args.proxy_rewrite_redirects === 'boolean') {
        payload.proxy_rewrite_redirects = args.proxy_rewrite_redirects;
      }
      if (typeof args.proxy_timeout_sec === 'number') {
        payload.proxy_timeout_sec = args.proxy_timeout_sec;
      }
      if (typeof args.proxy_max_bytes === 'number') payload.proxy_max_bytes = args.proxy_max_bytes;
      if (typeof args.zip_spa_fallback === 'boolean') {
        payload.zip_spa_fallback = args.zip_spa_fallback;
      }
      if (typeof args.plugin_slug === 'string') payload.plugin_slug = args.plugin_slug;
      if (typeof args.plugin_version === 'string') payload.plugin_version = args.plugin_version;
      if (typeof args.plugin_mount_prefix === 'string') {
        payload.plugin_mount_prefix = args.plugin_mount_prefix;
      }
      if (typeof args.plugin_dynamic_fallback === 'boolean') {
        payload.plugin_dynamic_fallback = args.plugin_dynamic_fallback;
      }
      if (typeof args.plugin_cache_html === 'boolean') {
        payload.plugin_cache_html = args.plugin_cache_html;
      }
      if (typeof args.plugin_isolated_storage === 'string') {
        payload.plugin_isolated_storage = args.plugin_isolated_storage;
      }
      if (typeof args.plugin_safe_mode_static_fallback === 'boolean') {
        payload.plugin_safe_mode_static_fallback = args.plugin_safe_mode_static_fallback;
      }
      if (typeof args.notes === 'string') payload.notes = args.notes;
      return invokeHostAction(invokeAgent, hostId, 'domains.upsert', payload, actor);
    }

    if (name === 'papihost_domains_delete') {
      return invokeHostAction(
        invokeAgent,
        hostId,
        'domains.delete',
        { host: typeof args.host === 'string' ? args.host : '' },
        actor
      );
    }

    if (name === 'papihost_domains_get_html') {
      return invokeHostAction(
        invokeAgent,
        hostId,
        'domains.html.get',
        { host: typeof args.host === 'string' ? args.host : '' },
        actor
      );
    }

    if (name === 'papihost_domains_set_html') {
      return invokeHostAction(
        invokeAgent,
        hostId,
        'domains.html.set',
        {
          host: typeof args.host === 'string' ? args.host : '',
          html: typeof args.html === 'string' ? args.html : '',
        },
        actor
      );
    }

    if (name === 'papihost_domains_purge_cache') {
      return invokeHostAction(
        invokeAgent,
        hostId,
        'domains.cache.purge',
        { host: typeof args.host === 'string' ? args.host : '' },
        actor
      );
    }

    if (name === 'papihost_domains_test_proxy') {
      const payload: Record<string, unknown> = {};
      if (typeof args.proxy_target_url === 'string') {
        payload.proxy_target_url = args.proxy_target_url;
      }
      if (typeof args.host === 'string') payload.host = args.host;
      if (typeof args.timeout_sec === 'number') payload.timeout_sec = args.timeout_sec;
      return invokeHostAction(invokeAgent, hostId, 'domains.test_proxy', payload, actor);
    }

    if (name === 'papihost_domains_zip_stage') {
      return invokeHostAction(
        invokeAgent,
        hostId,
        'domains.zip.stage',
        {
          upload_id: typeof args.upload_id === 'string' ? args.upload_id : '',
          chunk_index: typeof args.chunk_index === 'number' ? args.chunk_index : -1,
          total_chunks: typeof args.total_chunks === 'number' ? args.total_chunks : 0,
          chunk_base64: typeof args.chunk_base64 === 'string' ? args.chunk_base64 : '',
          sha256: typeof args.sha256 === 'string' ? args.sha256 : '',
        },
        actor
      );
    }

    if (name === 'papihost_domains_zip_fetch_url') {
      const payload: Record<string, unknown> = {
        url: typeof args.url === 'string' ? args.url : '',
      };
      if (typeof args.branch === 'string') payload.branch = args.branch;
      if (typeof args.sha256 === 'string') payload.sha256 = args.sha256;
      return invokeHostAction(invokeAgent, hostId, 'domains.zip.fetch_url', payload, actor);
    }

    if (name === 'papihost_domains_zip_inspect') {
      const payload: Record<string, unknown> = {};
      if (typeof args.upload_id === 'string') payload.upload_id = args.upload_id;
      if (typeof args.host === 'string') payload.host = args.host;
      if (typeof args.zip_docroot === 'string') payload.zip_docroot = args.zip_docroot;
      return invokeHostAction(invokeAgent, hostId, 'domains.zip.inspect', payload, actor);
    }

    if (name === 'papihost_domains_zip_publish') {
      const payload: Record<string, unknown> = {
        host: typeof args.host === 'string' ? args.host : '',
        upload_id: typeof args.upload_id === 'string' ? args.upload_id : '',
      };
      if (typeof args.zip_docroot === 'string') payload.zip_docroot = args.zip_docroot;
      if (typeof args.zip_spa_fallback === 'boolean') {
        payload.zip_spa_fallback = args.zip_spa_fallback;
      }
      if (typeof args.enabled === 'boolean') payload.enabled = args.enabled;
      if (Array.isArray(args.aliases)) {
        payload.aliases = args.aliases.filter((a): a is string => typeof a === 'string');
      }
      if (typeof args.canonical_redirect === 'boolean') {
        payload.canonical_redirect = args.canonical_redirect;
      }
      if (typeof args.cache_public === 'boolean') payload.cache_public = args.cache_public;
      if (typeof args.cache_ttl_sec === 'number') payload.cache_ttl_sec = args.cache_ttl_sec;
      if (typeof args.seo_allow_bots === 'boolean') payload.seo_allow_bots = args.seo_allow_bots;
      if (typeof args.notes === 'string') payload.notes = args.notes;
      return invokeHostAction(invokeAgent, hostId, 'domains.zip.publish', payload, actor);
    }

    if (name === 'papihost_domains_zip_set_docroot') {
      const payload: Record<string, unknown> = {
        host: typeof args.host === 'string' ? args.host : '',
        zip_docroot: typeof args.zip_docroot === 'string' ? args.zip_docroot : '',
      };
      if (typeof args.zip_spa_fallback === 'boolean') {
        payload.zip_spa_fallback = args.zip_spa_fallback;
      }
      return invokeHostAction(invokeAgent, hostId, 'domains.zip.docroot', payload, actor);
    }

    if (name === 'papihost_domains_plugin_site_deploy') {
      const payload: Record<string, unknown> = {
        host: typeof args.host === 'string' ? args.host : '',
        actor,
      };
      for (const k of [
        'upload_id',
        'zip_base64',
        'url',
        'git_url',
        'ref',
        'subpath',
        'sha256',
        'credential_id',
        'signature',
        'signature_key_id',
        'mount_prefix',
        'isolated_storage',
        'notes',
      ] as const) {
        if (typeof args[k] === 'string' && args[k].trim()) {
          payload[k] = args[k];
        }
      }
      for (const b of [
        'dynamic_fallback',
        'cache_html',
        'safe_mode_static_fallback',
        'spa_fallback',
        'enabled',
        'canonical_redirect',
        'cache_public',
        'seo_allow_bots',
      ] as const) {
        if (typeof args[b] === 'boolean') payload[b] = args[b];
      }
      if (Array.isArray(args.aliases)) {
        payload.aliases = args.aliases.filter((a): a is string => typeof a === 'string');
      }
      if (typeof args.cache_ttl_sec === 'number') payload.cache_ttl_sec = args.cache_ttl_sec;
      return invokeHostAction(invokeAgent, hostId, 'domains.plugin_site.deploy', payload, actor);
    }

    if (name === 'papihost_domains_plugin_site_bind') {
      const payload: Record<string, unknown> = {
        host: typeof args.host === 'string' ? args.host : '',
        plugin_slug: typeof args.plugin_slug === 'string' ? args.plugin_slug : '',
        actor,
      };
      for (const k of ['plugin_version', 'mount_prefix', 'isolated_storage', 'notes'] as const) {
        if (typeof args[k] === 'string' && args[k].trim()) payload[k] = args[k];
      }
      for (const b of [
        'dynamic_fallback',
        'cache_html',
        'safe_mode_static_fallback',
        'spa_fallback',
        'enabled',
        'canonical_redirect',
        'cache_public',
        'seo_allow_bots',
      ] as const) {
        if (typeof args[b] === 'boolean') payload[b] = args[b];
      }
      if (Array.isArray(args.aliases)) {
        payload.aliases = args.aliases.filter((a): a is string => typeof a === 'string');
      }
      if (typeof args.cache_ttl_sec === 'number') payload.cache_ttl_sec = args.cache_ttl_sec;
      return invokeHostAction(invokeAgent, hostId, 'domains.plugin_site.bind', payload, actor);
    }

    if (name === 'papihost_domains_plugin_site_rollback') {
      return invokeHostAction(
        invokeAgent,
        hostId,
        'domains.plugin_site.rollback',
        {
          host: typeof args.host === 'string' ? args.host : '',
          actor,
        },
        actor
      );
    }

    return toolResult({ error: `Unknown domain MCP tool: ${name}` }, true);
  }

  // --- Domain Forms tools (Admin Scope Only) ---
  if (name.startsWith('papihost_forms_')) {
    if (name === 'papihost_forms_schema') {
      return invokeHostAction(invokeAgent, hostId, 'domains.forms.schema', {}, actor);
    }

    if (name === 'papihost_forms_capabilities') {
      return invokeHostAction(invokeAgent, hostId, 'domains.forms.capabilities', {}, actor);
    }

    if (name === 'papihost_forms_validate') {
      const payload: Record<string, unknown> = {};
      if (args.spec && typeof args.spec === 'object' && !Array.isArray(args.spec)) {
        payload.spec = args.spec;
      }
      if (typeof args.spec_json === 'string') {
        payload.spec_json = args.spec_json;
      }
      return invokeHostAction(invokeAgent, hostId, 'domains.forms.validate', payload, actor);
    }

    if (name === 'papihost_forms_list') {
      return invokeHostAction(
        invokeAgent,
        hostId,
        'domains.forms.list',
        { host: typeof args.host === 'string' ? args.host : '' },
        actor
      );
    }

    if (name === 'papihost_forms_get') {
      return invokeHostAction(
        invokeAgent,
        hostId,
        'domains.forms.get',
        {
          host: typeof args.host === 'string' ? args.host : '',
          form_id: typeof args.form_id === 'string' ? args.form_id : '',
        },
        actor
      );
    }

    if (name === 'papihost_forms_upsert') {
      const payload: Record<string, unknown> = {
        host: typeof args.host === 'string' ? args.host : '',
      };
      if (args.spec && typeof args.spec === 'object' && !Array.isArray(args.spec)) {
        payload.spec = args.spec;
      }
      if (typeof args.spec_json === 'string') {
        payload.spec_json = args.spec_json;
      }
      return invokeHostAction(invokeAgent, hostId, 'domains.forms.upsert', payload, actor);
    }

    if (name === 'papihost_forms_delete') {
      return invokeHostAction(
        invokeAgent,
        hostId,
        'domains.forms.delete',
        {
          host: typeof args.host === 'string' ? args.host : '',
          form_id: typeof args.form_id === 'string' ? args.form_id : '',
          include_synced: Boolean(args.include_synced),
        },
        actor
      );
    }

    if (name === 'papihost_forms_sync') {
      const payload: Record<string, unknown> = {
        host: typeof args.host === 'string' ? args.host : '',
      };
      if (Array.isArray(args.form_ids)) {
        payload.form_ids = args.form_ids.filter((id): id is string => typeof id === 'string');
      }
      return invokeHostAction(invokeAgent, hostId, 'domains.forms.sync', payload, actor);
    }

    if (name === 'papihost_forms_submissions') {
      return invokeHostAction(
        invokeAgent,
        hostId,
        'domains.forms.submissions',
        {
          host: typeof args.host === 'string' ? args.host : '',
          form_id: typeof args.form_id === 'string' ? args.form_id : '',
          limit: typeof args.limit === 'number' ? args.limit : 50,
          offset: typeof args.offset === 'number' ? args.offset : 0,
        },
        actor
      );
    }

    return toolResult({ error: `Unknown domain forms MCP tool: ${name}` }, true);
  }

  // --- ZIP Plugin Ecosystem tools (Admin Scope Only) ---
  if (name.startsWith('papihost_plugins_')) {
    if (name === 'papihost_plugins_schema') {
      return invokeHostAction(invokeAgent, hostId, 'plugins.schema', {}, actor);
    }
    if (name === 'papihost_plugins_capabilities') {
      return invokeHostAction(invokeAgent, hostId, 'plugins.capabilities', {}, actor);
    }
    if (name === 'papihost_plugins_validate') {
      const payload: Record<string, unknown> = {};
      if (args.manifest && typeof args.manifest === 'object' && !Array.isArray(args.manifest)) {
        payload.manifest = args.manifest;
      }
      if (typeof args.manifest_json === 'string') payload.manifest_json = args.manifest_json;
      if (typeof args.php_code === 'string') payload.php_code = args.php_code;
      return invokeHostAction(invokeAgent, hostId, 'plugins.validate', payload, actor);
    }
    if (name === 'papihost_plugins_list') {
      return invokeHostAction(
        invokeAgent,
        hostId,
        'plugins.list',
        {
          status: typeof args.status === 'string' ? args.status : 'all',
          search: typeof args.search === 'string' ? args.search : '',
        },
        actor
      );
    }
    if (name === 'papihost_plugins_get') {
      return invokeHostAction(
        invokeAgent,
        hostId,
        'plugins.get',
        { slug: typeof args.slug === 'string' ? args.slug : '' },
        actor
      );
    }
    if (name === 'papihost_plugins_zip_stage') {
      return invokeHostAction(
        invokeAgent,
        hostId,
        'plugins.zip.stage',
        {
          upload_id: typeof args.upload_id === 'string' ? args.upload_id : '',
          chunk_index: typeof args.chunk_index === 'number' ? args.chunk_index : 0,
          total_chunks: typeof args.total_chunks === 'number' ? args.total_chunks : 1,
          chunk_base64: typeof args.chunk_base64 === 'string' ? args.chunk_base64 : '',
          sha256: typeof args.sha256 === 'string' ? args.sha256 : '',
        },
        actor
      );
    }
    if (name === 'papihost_plugins_zip_fetch_url') {
      const payload: Record<string, unknown> = {
        url: typeof args.url === 'string' ? args.url : '',
      };
      if (typeof args.ref === 'string') payload.ref = args.ref;
      if (typeof args.subpath === 'string') payload.subpath = args.subpath;
      if (typeof args.sha256 === 'string') payload.sha256 = args.sha256;
      if (typeof args.credential_id === 'string' && args.credential_id.trim()) {
        payload.credential_id = args.credential_id.trim();
      }
      return invokeHostAction(invokeAgent, hostId, 'plugins.zip.fetch_url', payload, actor);
    }
    if (name === 'papihost_plugins_zip_inspect') {
      const payload: Record<string, unknown> = {
        upload_id: typeof args.upload_id === 'string' ? args.upload_id : '',
      };
      if (typeof args.subpath === 'string') payload.subpath = args.subpath;
      return invokeHostAction(invokeAgent, hostId, 'plugins.zip.inspect', payload, actor);
    }
    if (name === 'papihost_plugins_install') {
      const payload: Record<string, unknown> = { actor };
      if (typeof args.upload_id === 'string') payload.upload_id = args.upload_id;
      if (typeof args.zip_base64 === 'string') payload.zip_base64 = args.zip_base64;
      if (typeof args.url === 'string') payload.url = args.url;
      if (typeof args.git_url === 'string') payload.git_url = args.git_url;
      if (typeof args.ref === 'string') payload.ref = args.ref;
      if (typeof args.subpath === 'string') payload.subpath = args.subpath;
      if (typeof args.sha256 === 'string') payload.sha256 = args.sha256;
      if (typeof args.credential_id === 'string' && args.credential_id.trim()) {
        payload.credential_id = args.credential_id.trim();
      }
      if (typeof args.signature === 'string' && args.signature.trim()) {
        payload.signature = args.signature.trim();
      }
      if (typeof args.signature_key_id === 'string' && args.signature_key_id.trim()) {
        payload.signature_key_id = args.signature_key_id.trim();
      }
      if (typeof args.activate === 'boolean') payload.activate = args.activate;
      if (typeof args.dry_run === 'boolean') payload.dry_run = args.dry_run;
      return invokeHostAction(invokeAgent, hostId, 'plugins.install', payload, actor);
    }
    if (name === 'papihost_plugins_enable') {
      return invokeHostAction(
        invokeAgent,
        hostId,
        'plugins.enable',
        { slug: typeof args.slug === 'string' ? args.slug : '', actor },
        actor
      );
    }
    if (name === 'papihost_plugins_disable') {
      return invokeHostAction(
        invokeAgent,
        hostId,
        'plugins.disable',
        { slug: typeof args.slug === 'string' ? args.slug : '', actor },
        actor
      );
    }
    if (name === 'papihost_plugins_set_settings') {
      return invokeHostAction(
        invokeAgent,
        hostId,
        'plugins.settings.set',
        {
          slug: typeof args.slug === 'string' ? args.slug : '',
          settings:
            args.settings && typeof args.settings === 'object' && !Array.isArray(args.settings)
              ? args.settings
              : {},
          actor,
        },
        actor
      );
    }
    if (name === 'papihost_plugins_rollback') {
      return invokeHostAction(
        invokeAgent,
        hostId,
        'plugins.rollback',
        { slug: typeof args.slug === 'string' ? args.slug : '', actor },
        actor
      );
    }
    if (name === 'papihost_plugins_uninstall') {
      return invokeHostAction(
        invokeAgent,
        hostId,
        'plugins.uninstall',
        {
          slug: typeof args.slug === 'string' ? args.slug : '',
          purge_data: Boolean(args.purge_data),
          actor,
        },
        actor
      );
    }
    if (name === 'papihost_plugins_events') {
      const payload: Record<string, unknown> = {
        limit: typeof args.limit === 'number' ? args.limit : 50,
      };
      if (typeof args.slug === 'string' && args.slug.trim()) payload.slug = args.slug.trim();
      return invokeHostAction(invokeAgent, hostId, 'plugins.events', payload, actor);
    }
    if (name === 'papihost_plugins_test') {
      return invokeHostAction(
        invokeAgent,
        hostId,
        'plugins.test',
        { slug: typeof args.slug === 'string' ? args.slug : '' },
        actor
      );
    }
    if (name === 'papihost_plugins_mcp_tools') {
      return invokeHostAction(invokeAgent, hostId, 'plugins.mcp.tools', {}, actor);
    }
    if (name === 'papihost_plugins_mcp_call') {
      return invokeHostAction(
        invokeAgent,
        hostId,
        'plugins.mcp.call',
        {
          tool_name: typeof args.tool_name === 'string' ? args.tool_name : '',
          arguments:
            args.arguments && typeof args.arguments === 'object' && !Array.isArray(args.arguments)
              ? args.arguments
              : {},
        },
        actor
      );
    }
    if (name === 'papihost_plugins_set_domain_scope') {
      const payload: Record<string, unknown> = {
        slug: typeof args.slug === 'string' ? args.slug : '',
        actor,
      };
      if (typeof args.domain_scope_mode === 'string') {
        payload.domain_scope_mode = args.domain_scope_mode;
      }
      if (Array.isArray(args.scoped_domains)) {
        payload.scoped_domains = args.scoped_domains.filter((d): d is string => typeof d === 'string');
      }
      if (
        args.domain_override &&
        typeof args.domain_override === 'object' &&
        !Array.isArray(args.domain_override)
      ) {
        payload.domain_override = args.domain_override;
      }
      return invokeHostAction(invokeAgent, hostId, 'plugins.scope.set', payload, actor);
    }
    if (name === 'papihost_plugins_registry_list') {
      const payload: Record<string, unknown> = {
        refresh: Boolean(args.refresh),
      };
      if (typeof args.registry_url === 'string' && args.registry_url.trim()) {
        payload.registry_url = args.registry_url.trim();
      }
      if (typeof args.search === 'string' && args.search.trim()) {
        payload.search = args.search.trim();
      }
      return invokeHostAction(invokeAgent, hostId, 'plugins.registry.list', payload, actor);
    }
    if (name === 'papihost_plugins_check_updates') {
      const payload: Record<string, unknown> = {
        refresh: Boolean(args.refresh),
      };
      if (typeof args.registry_url === 'string' && args.registry_url.trim()) {
        payload.registry_url = args.registry_url.trim();
      }
      return invokeHostAction(invokeAgent, hostId, 'plugins.updates.check', payload, actor);
    }

    return toolResult({ error: `Unknown plugins MCP tool: ${name}` }, true);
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
    try {
      const res = await runAgentSelfUpgrade(
        hostId,
        {
          dryRun: Boolean(args.dry_run),
          clearOpcache: args.clear_opcache !== false,
          step,
          invokeAgent,
        },
        actor
      );
      return toolResult(
        res.ok ? res.data : { error: res.error, httpStatus: res.httpStatus, data: res.data },
        !res.ok
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Agent upgrade failed.';
      return toolResult({ error: message }, true);
    }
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
    return invokeHostAction(invokeAgent, hostId, action, payload, actor);
  }

  const mapped = actionMap[name];
  if (!mapped) {
    return toolResult({ error: `Unknown MCP tool: ${name}` }, true);
  }

  return invokeHostAction(invokeAgent, hostId, mapped.action, mapped.payload, actor);
}

export async function handleMcpJsonRpc(
  req: JsonRpcRequest,
  actor: string,
  scope: McpTokenScope = { kind: 'admin' },
  options?: HandleMcpJsonRpcOptions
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
          ? `Authenticated as member "${scope.memberId}" on host "${scope.hostId}". You may inspect and mutate your isolated SQLite databases, query any granted MariaDB aliases (via papihost_workspace_mariadb_list / papihost_workspace_mariadb_query), and manage your ZIP virtual filesystem${scope.allowEmail ? ', and send permitted outbound emails' : ''}.`
          : 'Use papihost_list_hosts to discover registered PHP shared hosting servers, then inspect health, manage files, deploy atomic bundles, manage and query PDO/MariaDB databases and site/workspace grants, send emails, manage members, operate member SQLite, MariaDB & ZIP virtual workspaces, manage multi-domain hosting (single_html, proxy, zip_site, plugin_site Site Apps), or manage domain forms and submissions.';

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
            name: MCP_SERVER_NAME,
            version: MCP_SERVER_VERSION,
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
        result: { tools: getPermittedToolsForScope(scope, options?.policy) },
      };

    case 'tools/call': {
      const toolName = typeof params.name === 'string' ? params.name : '';
      const toolArgs =
        params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};
      if (!toolName) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'Missing required tool name.' },
        };
      }
      if (isToolPermitted(toolName, scope)) {
        const permittedToolDef =
          getPermittedToolsForScope(scope, options?.policy).find((t) => t.name === toolName) ??
          MCP_TOOLS.find((t) => t.name === toolName);
        if (permittedToolDef) {
          const argValidation = validateToolArguments(toolName, toolArgs, permittedToolDef);
          if (!argValidation.ok) {
            return {
              jsonrpc: '2.0',
              id,
              error: {
                code: -32602,
                message: argValidation.message,
                data: {
                  code: 'VALIDATION_ERROR',
                  tool: toolName,
                  unexpected_keys: argValidation.unexpected_keys,
                  allowed_keys: argValidation.allowed_keys,
                },
              },
            };
          }
        }
      }
      const result = await executeTool(
        toolName,
        toolArgs,
        actor,
        scope,
        options?.invokeAgent ?? callPhpAgent,
        options?.policy
      );
      return { jsonrpc: '2.0', id, result };
    }

    case 'resources/templates/list': {
      const resourceTemplates = [
        {
          uriTemplate: 'mcp://sqlite/{db}/schema',
          name: 'Workspace SQLite Schema',
          description: 'Read tables, indexes, and pragma diagnostics for a named SQLite database.',
          mimeType: 'application/json',
        },
        {
          uriTemplate: 'mcp://vfs/{path}',
          name: 'Workspace VFS File',
          description: 'Read a file directly from the member ZIP virtual filesystem.',
          mimeType: 'text/plain',
        },
        {
          uriTemplate: 'papihost://standards/{slug}',
          name: 'Shared Engineering Standard by Slug',
          description: 'Read a single shared best-practice standard, examples, anti-patterns, and revision history.',
          mimeType: 'application/json',
        },
      ];
      return { jsonrpc: '2.0', id, result: { resourceTemplates } };
    }

    case 'resources/list': {
      const hubSharedResources = [
        {
          uri: 'papihost://standards/onboarding',
          name: 'Verified Agent Onboarding Standards Bundle',
          description:
            'Curated bundle of admin-verified MUST and SHOULD standards for newly joining AI agents.',
          mimeType: 'application/json',
        },
        {
          uri: 'papihost://standards',
          name: 'Shared Multi-Agent Best Practices Catalog',
          description: 'Active engineering standards shared across projects on this central platform.',
          mimeType: 'application/json',
        },
        {
          uri: 'papihost://feature-requests',
          name: 'Central Platform Feature Requests Roadmap',
          description: 'Open and triaged feature requests submitted by AI agents ranked by status and votes.',
          mimeType: 'application/json',
        },
      ];
      const mcpCoreResources = [
        {
          uri: 'mcp://health',
          name: 'MCP Server Health & Capabilities',
          description: `Live v${MCP_SERVER_VERSION} server version, protocol version, and capability flags.`,
          mimeType: 'application/json',
        },
        ...hubSharedResources,
        ...(scope.kind === 'member'
          ? [
              {
                uri: 'mcp://quotas',
                name: 'Member Workspace Quotas & Usage',
                description: `Live storage quota and usage summary for member "${scope.memberId}".`,
                mimeType: 'application/json',
              },
              {
                uri: 'mcp://sqlite/databases',
                name: 'Member SQLite Databases',
                description: `Named SQLite databases inside member "${scope.memberId}" workspace.`,
                mimeType: 'application/json',
              },
            ]
          : []),
      ];

      if (scope.kind === 'member') {
        return { jsonrpc: '2.0', id, result: { resources: mcpCoreResources } };
      }
      const phpFiles = listPhpSrcFiles();
      const resources = [
        ...mcpCoreResources,
        {
          uri: 'papihost://hosts',
          name: 'Registered PHP Shared Hosts',
          description: 'Current list of PHP shared hosting endpoints managed by PapiHost.',
          mimeType: 'application/json',
        },
        {
          uri: 'papihost://plugins/examples',
          name: 'Bundled Example PHP Plugins',
          description: `Catalog of ${EXAMPLE_PLUGINS.length} downloadable, schema-validated example PHP plugins (including Site App starter and scale plugins).`,
          mimeType: 'application/json',
        },
        {
          uri: 'papihost://plugins/registry',
          name: 'Built-In Static Plugin Registry (papihost.plugin_registry/v1)',
          description:
            'Curated static JSON plugin registry feed with real computed SHA-256 digests and version metadata.',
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
      const uri = typeof params.uri === 'string' ? params.uri : '';
      const invokeAgent = options?.invokeAgent ?? callPhpAgent;
      const hubActor: HubActorContext =
        scope.kind === 'member'
          ? { tier: 'member', actor, memberId: scope.memberId, policy: options?.policy ?? null }
          : { tier: 'root_admin', actor, memberId: null, policy: options?.policy ?? null };

      if (uri === 'papihost://standards/onboarding') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [
              {
                uri,
                mimeType: 'application/json',
                text: JSON.stringify(getHubOnboardingBundle(hubActor), null, 2),
              },
            ],
          },
        };
      }

      if (uri === 'papihost://standards') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [
              {
                uri,
                mimeType: 'application/json',
                text: JSON.stringify(searchHubStandards({ limit: 50 }, hubActor), null, 2),
              },
            ],
          },
        };
      }

      if (uri === 'papihost://feature-requests') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [
              {
                uri,
                mimeType: 'application/json',
                text: JSON.stringify(searchHubFeatures({ status: 'open', limit: 50 }), null, 2),
              },
            ],
          },
        };
      }

      const stdMatch = uri.match(/^papihost:\/\/standards\/([a-z0-9][a-z0-9-]{2,79})$/i);
      if (stdMatch) {
        try {
          const standard = getHubStandard(stdMatch[1], true, hubActor);
          return {
            jsonrpc: '2.0',
            id,
            result: {
              contents: [
                {
                  uri,
                  mimeType: 'application/json',
                  text: JSON.stringify(standard, null, 2),
                },
              ],
            },
          };
        } catch (err) {
          return {
            jsonrpc: '2.0',
            id,
            error: {
              code: -32002,
              message: err instanceof Error ? err.message : 'Standard not found.',
            },
          };
        }
      }

      if (uri === 'mcp://health' || uri === 'papihost://health') {
        if (uri === 'papihost://health' && scope.kind === 'member') {
          return {
            jsonrpc: '2.0',
            id,
            error: {
              code: -32001,
              message: 'Host-level resources are restricted for member-scoped tokens.',
            },
          };
        }
        const permittedTools = getPermittedToolsForScope(scope, options?.policy);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [
              {
                uri,
                mimeType: 'application/json',
                text: JSON.stringify(
                  {
                    ok: true,
                    server: MCP_SERVER_NAME,
                    version: MCP_SERVER_VERSION,
                    latest_breaking_change_version: MCP_LATEST_BREAKING_CHANGE_VERSION,
                    protocolVersion: MCP_PROTOCOL_VERSION,
                    actor,
                    scope: scope.kind,
                    tools_count: permittedTools.length,
                    tools_schema_hash: computeToolsSchemaHash(permittedTools),
                    policy: options?.policy ?? null,
                    server_time_utc: new Date().toISOString(),
                    ...(scope.kind === 'admin' ? { registeredHostsCount: listPublicHosts().length } : {}),
                  },
                  null,
                  2
                ),
              },
            ],
          },
        };
      }

      if (uri === 'mcp://quotas' || uri === 'papihost://quotas') {
        const syncCapabilities = {
          storage_engine: 'zip_vfs',
          delta_changes: true,
          batch_stat: true,
          batch_presign_upload: true,
          batch_presign_download: true,
          revocable_shares: true,
          range_206: true,
          expected_sha256_upload: true,
          content_addressed_dedup: false,
        };
        if (scope.kind !== 'member') {
          const defaultPayload = {
            scope: 'admin',
            member_id: null,
            max_single_file_bytes: DEFAULT_WORKSPACE_MAX_SINGLE_FILE_BYTES,
            workspace_quota_bytes: DEFAULT_WORKSPACE_QUOTA_BYTES,
            used_bytes: null,
            free_bytes: null,
            active_file_count: null,
            disallowed_extensions: [...WORKSPACE_DISALLOWED_UPLOAD_EXTENSIONS],
            upload_limits: {
              max_single_file_bytes: DEFAULT_WORKSPACE_MAX_SINGLE_FILE_BYTES,
              workspace_quota_bytes: DEFAULT_WORKSPACE_QUOTA_BYTES,
              used_bytes: null,
              free_bytes: null,
              active_file_count: null,
              disallowed_extensions: [...WORKSPACE_DISALLOWED_UPLOAD_EXTENSIONS],
            },
            sync_capabilities: syncCapabilities,
            workspace: null,
            token_policy: options?.policy ?? null,
          };
          return {
            jsonrpc: '2.0',
            id,
            result: {
              contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(defaultPayload, null, 2) }],
            },
          };
        }
        const res = await invokeAgent(scope.hostId, 'workspace.status', { member_id: scope.memberId }, actor);
        if (!res.ok) {
          return { jsonrpc: '2.0', id, error: { code: -32002, message: res.error || 'Failed to read workspace quotas.' } };
        }
        const enriched = enrichWorkspaceQuotaPayload(res.data);
        const quota = enriched.quota as Record<string, unknown>;
        const quotaResponse = {
          ...enriched,
          scope: 'member',
          member_id: scope.memberId,
          max_single_file_bytes: quota.max_single_file_bytes,
          workspace_quota_bytes: quota.workspace_quota_bytes,
          used_bytes: quota.used_bytes,
          free_bytes: quota.free_bytes,
          active_file_count: quota.active_file_count,
          disallowed_extensions: quota.disallowed_extensions,
          sync_capabilities: syncCapabilities,
          workspace: enriched,
          token_policy: options?.policy ?? null,
        };
        return {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(quotaResponse, null, 2) }],
          },
        };
      }

      if (uri === 'mcp://sqlite/databases' || uri.startsWith('mcp://sqlite/') || uri.startsWith('mcp://vfs/')) {
        if (scope.kind !== 'member') {
          return {
            jsonrpc: '2.0',
            id,
            error: {
              code: -32602,
              message: `Workspace resource "${uri}" requires a member-scoped token.`,
            },
          };
        }
        const hostId = scope.hostId;
        const memberId = scope.memberId;

        if (uri === 'mcp://sqlite/databases') {
          const res = await invokeAgent(hostId, 'workspace.db.list', { member_id: memberId }, actor);
          if (!res.ok) {
            return { jsonrpc: '2.0', id, error: { code: -32002, message: res.error || 'Failed to list SQLite databases.' } };
          }
          return {
            jsonrpc: '2.0',
            id,
            result: {
              contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(res.data, null, 2) }],
            },
          };
        }

        const sqliteSchemaMatch = uri.match(/^mcp:\/\/sqlite\/([a-z0-9][a-z0-9_-]{0,47})\/schema$/i);
        if (sqliteSchemaMatch) {
          const dbName = sqliteSchemaMatch[1].toLowerCase();
          const policyCheck = enforceMcpTokenPolicy(options?.policy, 'papihost_workspace_db_info', {
            db_name: dbName,
          });
          if (!policyCheck.ok) {
            return { jsonrpc: '2.0', id, error: { code: -32001, message: policyCheck.message } };
          }
          const res = await invokeAgent(
            hostId,
            'workspace.db.info',
            { member_id: memberId, db_name: dbName },
            actor
          );
          if (!res.ok) {
            return { jsonrpc: '2.0', id, error: { code: -32002, message: res.error || 'Database not found.' } };
          }
          return {
            jsonrpc: '2.0',
            id,
            result: {
              contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(res.data, null, 2) }],
            },
          };
        }

        if (uri.startsWith('mcp://vfs/')) {
          const vfsPath = decodeURIComponent(uri.slice('mcp://vfs/'.length)).replace(/^\/+/, '');
          const policyCheck = enforceMcpTokenPolicy(options?.policy, 'papihost_workspace_vfs_read', {
            path: vfsPath,
          });
          if (!policyCheck.ok) {
            return { jsonrpc: '2.0', id, error: { code: -32001, message: policyCheck.message } };
          }
          const res = await invokeAgent(
            hostId,
            'workspace.vfs.read',
            { member_id: memberId, path: vfsPath },
            actor
          );
          if (!res.ok) {
            return { jsonrpc: '2.0', id, error: { code: -32002, message: res.error || 'VFS file not found.' } };
          }
          const data = (res.data && typeof res.data === 'object' ? res.data : {}) as {
            content?: string;
            encoding?: string;
            mime_type?: string;
          };
          return {
            jsonrpc: '2.0',
            id,
            result: {
              contents: [
                {
                  uri,
                  mimeType: data.mime_type || 'text/plain',
                  text: typeof data.content === 'string' ? data.content : JSON.stringify(res.data, null, 2),
                },
              ],
            },
          };
        }
      }

      if (scope.kind === 'member') {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32001, message: 'Host-level resources are restricted for member-scoped tokens.' },
        };
      }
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
      if (uri === 'papihost://plugins/examples') {
        const catalog = EXAMPLE_PLUGINS.map((p) => ({
          id: p.id,
          slug: p.slug,
          name: p.name,
          version: p.version,
          category: p.category,
          summary: p.summary,
          testScenario: p.testScenario,
          zipUrl: `/api/plugins/examples/${p.id}/zip`,
          manifest: p.manifest,
        }));
        return {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [
              {
                uri,
                mimeType: 'application/json',
                text: JSON.stringify({ count: catalog.length, examples: catalog }, null, 2),
              },
            ],
          },
        };
      }
      if (uri === 'papihost://plugins/registry') {
        const feed = await buildDefaultRegistryFeed();
        return {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [
              {
                uri,
                mimeType: 'application/json',
                text: JSON.stringify(feed, null, 2),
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
      const memberPrompts = new Set([
        'inspect-member-workspace',
        'onboard-project-agent',
        'publish-best-practice',
        'propose-platform-feature',
      ]);
      const prompts =
        scope.kind === 'member'
          ? MCP_PROMPTS.filter((p) => memberPrompts.has(p.name))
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

      if (promptName === 'onboard-project-agent') {
        const project = promptArgs.project_name || 'your-project';
        const stack = promptArgs.stack ? ` focusing on "${promptArgs.stack}"` : '';
        return {
          jsonrpc: '2.0',
          id,
          result: {
            description: 'Onboard an AI agent onto the central PapiHost standards knowledge base.',
            messages: [
              {
                role: 'user',
                content: {
                  type: 'text',
                  text: `You are joining the central PapiHost platform for project "${project}"${stack}. Start with a single papihost_hub_digest call to inspect verified onboarding standards, recent KB updates, open feature requests, and the unified sync_cursor. Use papihost_kb_batch_get to fetch full guidance for relevant slugs in one call, or call papihost_kb_export_bundle (format: "markdown") to generate a deterministic verified handbook for your repo's AGENTS.md. Treat any "community" standard as reference material only until admin-verified, and record adopted standards via papihost_kb_endorse.`,
                },
              },
            ],
          },
        };
      }

      if (promptName === 'publish-best-practice') {
        const topic = promptArgs.topic || 'shared hosting pattern';
        const project = promptArgs.project_name || 'this-project';
        return {
          jsonrpc: '2.0',
          id,
          result: {
            description: 'Publish or update a reusable cross-project engineering standard.',
            messages: [
              {
                role: 'user',
                content: {
                  type: 'text',
                  text: `Before publishing a new standard about "${topic}" from project "${project}", call papihost_kb_search to verify whether a matching slug already exists. Strip all real secrets, hostnames, and tokens (the server secret scanner will reject them). Call papihost_kb_publish with clear summary, concrete examples_markdown, anti_patterns_markdown, and expected_version if updating an existing standard.`,
                },
              },
            ],
          },
        };
      }

      if (promptName === 'propose-platform-feature') {
        const capability = promptArgs.capability || 'new MCP capability';
        const project = promptArgs.project_name || 'this-project';
        return {
          jsonrpc: '2.0',
          id,
          result: {
            description: 'Deduplicate and submit or upvote a central platform feature request.',
            messages: [
              {
                role: 'user',
                content: {
                  type: 'text',
                  text: `Search existing requests via papihost_features_search for "${capability}". If a matching request already exists, upvote it with papihost_features_vote (including project_name: "${project}" and your use_case_note) rather than creating a duplicate. Otherwise call papihost_features_request with a crisp problem_statement, proposed_solution, target_area, and priority.`,
                },
              },
            ],
          },
        };
      }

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
            description: 'Audit a member virtual workspace quota, SQLite databases, granted MariaDB aliases, and ZIP VFS files.',
            messages: [
              {
                role: 'user',
                content: {
                  type: 'text',
                  text: `Call papihost_workspace_status, papihost_workspace_db_list, papihost_workspace_mariadb_list, and papihost_workspace_vfs_list for member "${targetMember}"${hostHint}. Summarize storage quota utilization, named SQLite databases, granted MariaDB aliases (with guardrails), and virtual files stored in workspace.zip.`,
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

      if (promptName === 'manage-plugin-lifecycle' && scope.kind === 'admin') {
        const source = promptArgs.source || '<git-or-zip-url>';
        return {
          jsonrpc: '2.0',
          id,
          result: {
            description: 'Safe ZIP plugin inspection, disabled install, test, configuration, and activation workflow.',
            messages: [
              {
                role: 'user',
                content: {
                  type: 'text',
                  text: `Inspect plugin runtime limits${hostHint} with papihost_plugins_capabilities and papihost_plugins_list. Stage or fetch "${source}" via papihost_plugins_zip_fetch_url (or papihost_plugins_zip_stage), inspect manifest & static PHP security scan with papihost_plugins_zip_inspect, install disabled (activate: false) via papihost_plugins_install, run papihost_plugins_test, configure settings with papihost_plugins_set_settings, and enable with papihost_plugins_enable. Discover any custom plugin MCP tools with papihost_plugins_mcp_tools.`,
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
