export type MariaDbCharset = 'utf8mb4' | 'utf8mb3' | 'latin1';
export type MariaDbTlsMode = 'disabled' | 'preferred' | 'required';
export type MariaDbTargetType = 'site' | 'workspace';
export type MariaDbPermissionMode = 'read_only' | 'read_write';

/** Default per-query JSON row cap for API/MCP responses (does not limit table size or native PHP PDO plugins). */
export const MARIADB_DEFAULT_MAX_ROWS = 1000;
/** Maximum configurable per-query JSON row cap to protect shared-hosting PHP memory limits. */
export const MARIADB_MAX_ROWS_LIMIT = 50000;

export type HostingProviderPresetId =
  | 'ionos'
  | 'cpanel'
  | 'ovh'
  | 'hostinger'
  | 'plesk'
  | 'o2switch'
  | 'custom';

export interface HostingProviderPreset {
  id: HostingProviderPresetId;
  label: string;
  defaultHost: string;
  defaultPort: number;
  hostHint: string;
  dbNameHint: string;
  userHint: string;
  maxConnectionsNote: string;
  tlsRecommendation: MariaDbTlsMode;
}

export interface MariaDbProfileInput {
  alias: string;
  label: string;
  hostId?: string;
  provider?: string;
  host: string;
  port: number;
  socket?: string;
  database: string;
  username: string;
  password?: string;
  charset: MariaDbCharset;
  tlsMode: MariaDbTlsMode;
  allowWrites: boolean;
  maxConnections?: number;
  notes?: string;
}

export interface MariaDbPublicProfile {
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
  passwordPreview: string;
  hasPassword: boolean;
  charset: MariaDbCharset;
  tlsMode: MariaDbTlsMode;
  allowWrites: boolean;
  maxConnections: number;
  notes: string;
  source: 'control_plane' | 'php_host' | 'config';
  lastTestedAt?: string;
  lastTestStatus: 'untested' | 'ok' | 'error';
  lastTestMessage?: string;
  lastServerVersion?: string;
  createdAt: string;
  updatedAt: string;
}

export interface MariaDbGrantInput {
  databaseId: string;
  databaseAlias?: string;
  targetType: MariaDbTargetType;
  targetId: string;
  permission: MariaDbPermissionMode;
  allowDdl: boolean;
  tablePrefix?: string;
  maxRows?: number;
  enabled: boolean;
  notes?: string;
}

export interface MariaDbAccessGrant {
  id: string;
  databaseId: string;
  databaseAlias: string;
  targetType: MariaDbTargetType;
  targetId: string;
  permission: MariaDbPermissionMode;
  allowDdl: boolean;
  tablePrefix: string;
  maxRows: number;
  enabled: boolean;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface MariaDbSecurityCheck {
  id: string;
  label: string;
  status: 'pass' | 'warn';
  detail: string;
}

export interface MariaDbBestPractice {
  id: string;
  category: 'Security' | 'Performance' | 'Architecture' | 'Operations';
  title: string;
  summary: string;
  recommendation: string;
  antiPattern: string;
}

export type MariaDbUseCaseCategory =
  | 'ecommerce'
  | 'saas'
  | 'education'
  | 'content'
  | 'operations';

export interface MariaDbUseCaseProject {
  id: string;
  category: MariaDbUseCaseCategory;
  title: string;
  projectExamples: string[];
  whyMariaDb: string;
  sqliteLimitReached: string;
  recommendedGrantPattern: string;
  coreTables: string[];
  sizingEstimate: string;
  templateProfile: {
    alias: string;
    label: string;
    database: string;
    allowWrites: boolean;
    notes: string;
  };
  templateGrant: {
    targetType: MariaDbTargetType;
    targetId: string;
    permission: MariaDbPermissionMode;
    allowDdl: boolean;
    tablePrefix: string;
  };
}

export interface SqliteVsMariaDbRow {
  dimension: string;
  sqlite: string;
  mariadb: string;
  guidance: string;
}

export const MARIADB_ALIAS_REGEX = /^[a-z0-9][a-z0-9_-]{1,47}$/;
export const MARIADB_DB_NAME_REGEX = /^[a-zA-Z0-9_$-]{1,64}$/;
export const MARIADB_USERNAME_REGEX = /^[a-zA-Z0-9_.@-]{1,64}$/;
export const MARIADB_TABLE_PREFIX_REGEX = /^[a-zA-Z0-9_]{0,32}$/;
export const MARIADB_HOST_REGEX = /^[a-zA-Z0-9._:-]{1,253}$/;
export const SITE_TARGET_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
export const WORKSPACE_TARGET_REGEX = /^[a-z0-9][a-z0-9_-]{1,63}$/i;

export const HOSTING_PROVIDER_PRESETS: HostingProviderPreset[] = [
  {
    id: 'ionos',
    label: 'IONOS Shared Hosting',
    defaultHost: 'db5000000000.hosting-data.io',
    defaultPort: 3306,
    hostHint: 'Dedicated DB hostname from IONOS Databases panel (*.hosting-data.io)',
    dbNameHint: 'dbs12345678',
    userHint: 'dbu1234567',
    maxConnectionsNote: 'IONOS shared plans typically allow ~30–60 concurrent user connections and 2 GB per DB.',
    tlsRecommendation: 'preferred',
  },
  {
    id: 'cpanel',
    label: 'cPanel (Namecheap / A2 / SiteGround)',
    defaultHost: 'localhost',
    defaultPort: 3306,
    hostHint: 'Use localhost (Unix socket) on the same shared server for lowest latency',
    dbNameHint: 'cpuser_appdb',
    userHint: 'cpuser_appusr',
    maxConnectionsNote: 'cPanel accounts usually cap max_user_connections between 25 and 50.',
    tlsRecommendation: 'disabled',
  },
  {
    id: 'ovh',
    label: 'OVHcloud Web Hosting',
    defaultHost: 'account.mysql.db',
    defaultPort: 3306,
    hostHint: 'Private SQL server address shown in OVHcloud Manager (*.mysql.db)',
    dbNameHint: 'account_prod',
    userHint: 'account_prod',
    maxConnectionsNote: 'OVH shared DBs often cap at 30 concurrent connections and 400 MB–1 GB on Pro plans.',
    tlsRecommendation: 'preferred',
  },
  {
    id: 'hostinger',
    label: 'Hostinger hPanel',
    defaultHost: 'localhost',
    defaultPort: 3306,
    hostHint: 'localhost (or 127.0.0.1) for internal hPanel MariaDB instances',
    dbNameHint: 'u123456789_main',
    userHint: 'u123456789_admin',
    maxConnectionsNote: 'Hostinger caps max_connections per user (~25–50) and 3 GB per database.',
    tlsRecommendation: 'disabled',
  },
  {
    id: 'o2switch',
    label: 'o2switch (cPanel Unlimited)',
    defaultHost: 'localhost',
    defaultPort: 3306,
    hostHint: 'localhost via local socket on o2switch MariaDB 10.x/11.x',
    dbNameHint: 'sc1user_portal',
    userHint: 'sc1user_portal',
    maxConnectionsNote: 'Generous storage; keep queries indexed to stay within per-account CPU threads.',
    tlsRecommendation: 'disabled',
  },
  {
    id: 'plesk',
    label: 'Plesk Shared Hosting',
    defaultHost: 'localhost',
    defaultPort: 3306,
    hostHint: 'localhost:3306 or Plesk external MariaDB endpoint',
    dbNameHint: 'plesk_app_db',
    userHint: 'plesk_app_user',
    maxConnectionsNote: 'Create one Plesk DB user per site with privileges limited to its own schema.',
    tlsRecommendation: 'preferred',
  },
  {
    id: 'custom',
    label: 'Custom / Managed MariaDB',
    defaultHost: 'db.example.internal',
    defaultPort: 3306,
    hostHint: 'Hostname or IP reachable from your PHP shared host',
    dbNameHint: 'app_production',
    userHint: 'app_service',
    maxConnectionsNote: 'Enable TLS required when connecting over non-loopback networks.',
    tlsRecommendation: 'required',
  },
];

export const MARIADB_USE_CASE_CATEGORY_LABELS: Record<MariaDbUseCaseCategory, string> = {
  ecommerce: 'E-Commerce & Booking',
  saas: 'SaaS & Customer Portals',
  education: 'Education & LMS',
  content: 'Content, CMS & Catalogs',
  operations: 'Operations, CRM & BI',
};

export const SQLITE_VS_MARIADB_MATRIX: SqliteVsMariaDbRow[] = [
  {
    dimension: 'Concurrent Writers',
    sqlite: 'Single writer lock at a time (NFS-safe DELETE journal mode on IONOS)',
    mariadb: 'Row-level InnoDB locking supporting dozens of concurrent writers',
    guidance: 'Use SQLite for read-heavy sites & personal workspaces; switch to MariaDB once multiple users write simultaneously.',
  },
  {
    dimension: 'Dataset Scale',
    sqlite: 'Ideal for < 100 MB per site or member workspace',
    mariadb: 'Handles 500 MB – 10 GB+ with InnoDB buffer pool, partitioning, and composite indexes',
    guidance: 'Choose MariaDB for catalogs > 5,000 rows, transactional ledgers, or multi-year analytics.',
  },
  {
    dimension: 'Cross-Site Sharing',
    sqlite: 'Isolated single file per domain or member workspace',
    mariadb: 'One database safely shared across multiple sites & workspaces via PapiHost access grants',
    guidance: 'Ideal for a central product catalog written by an admin site and read by N regional storefronts.',
  },
  {
    dimension: 'Transactions & Integrity',
    sqlite: 'ACID per file; limited locking concurrency under web spikes',
    mariadb: 'Full ACID with SELECT ... FOR UPDATE row locks, foreign keys, and strict SQL modes',
    guidance: 'Mandatory for inventory reservations, ticket bookings, and payment webhook ledgers.',
  },
  {
    dimension: 'Shared Hosting Overhead',
    sqlite: 'Zero setup, 1 inode per DB, instant ZIP backup',
    mariadb: 'Requires hosting panel provisioning & credential management, zero filesystem inode cost',
    guidance: 'Use PapiHost MariaDB Registry to centralize credentials once and grant per site/workspace cleanly.',
  },
];

export const MARIADB_BEST_PRACTICES: MariaDbBestPractice[] = [
  {
    id: 'one-db-per-app',
    category: 'Architecture',
    title: 'Isolate Databases by Blast Radius, Use Prefixes Only When Quota-Constrained',
    summary: 'Most shared hosting plans include 10–100 MariaDB databases. Prefer one dedicated database + user per production site or high-value app.',
    recommendation:
      'Create separate MariaDB users with privileges restricted strictly to one schema. If your plan caps total database count (e.g. 1–5 DBs), assign a mandatory table_prefix per site grant in PapiHost so tables never collide.',
    antiPattern:
      'Sharing one root-like database account across unrelated client sites without prefix isolation or read-only restrictions.',
  },
  {
    id: 'least-privilege-grants',
    category: 'Security',
    title: 'Default Site & Workspace Grants to Read-Only and Keep DDL Disabled',
    summary: 'Not every consumer needs write or schema-migration rights.',
    recommendation:
      'Grant read_only to BI workspaces, search indexes, and public storefront sites; reserve read_write for the primary transactional app and enable allow_ddl only during deliberate schema migrations.',
    antiPattern:
      'Granting read_write + allow_ddl to AI agent workspaces or public frontend plugins that only run SELECT queries.',
  },
  {
    id: 'prepared-statements-utf8mb4',
    category: 'Security',
    title: 'Enforce utf8mb4, Native Prepared Statements & Strict SQL Mode',
    summary: 'Prevents SQL injection, emoji/Unicode truncation, and silent invalid date/number coercions.',
    recommendation:
      'Always configure charset=utf8mb4 (utf8mb4_unicode_ci collation), PDO::ATTR_EMULATE_PREPARES => false, and InnoDB tables. PapiHost MariaDbManager enforces these automatically on every PDO connection.',
    antiPattern:
      'Using legacy utf8 (3-byte utf8mb3), interpolating variables into SQL strings, or leaving MyISAM tables without transactions.',
  },
  {
    id: 'connection-hygiene',
    category: 'Performance',
    title: 'Respect Shared Hosting Connection Limits (No Persistent Connections)',
    summary: 'Shared hosts enforce tight max_user_connections (typically 25–60 per DB user).',
    recommendation:
      'Never enable PDO::ATTR_PERSISTENT on Apache/PHP-FPM shared hosting—idle worker pools quickly exhaust connections. Pair MariaDB reads with PapiHost Tier-1 PublicPageCache for anonymous traffic so 95%+ of page views never open a DB connection.',
    antiPattern:
      'Opening a fresh MariaDB query on every anonymous page render or using persistent PDO connections across hundreds of Apache workers.',
  },
  {
    id: 'secret-separation',
    category: 'Security',
    title: 'Store Credentials Outside public/ and Never Commit Passwords to Site ZIPs',
    summary: 'Database passwords must stay in encrypted agent storage or server environment variables.',
    recommendation:
      'Manage credentials centrally in PapiHost (AES-256-GCM encrypted in storage/data/mariadb.sqlite or via getenv() in config/config.php). Sites and plugins call $ctx->getMariaDb("alias") and never see raw credentials.',
    antiPattern:
      'Hardcoding DB_PASS inside wp-config.php, site ZIP bundles, or Git repositories.',
  },
  {
    id: 'backups-and-indexes',
    category: 'Operations',
    title: 'Automate Logical Backups & Index Every Foreign Key and Filter Column',
    summary: 'Shared hosting providers keep short rolling backups and throttle slow full-table scans.',
    recommendation:
      'Add composite indexes matching your WHERE + ORDER BY clauses, use EXPLAIN in the SQL Explorer before launch, and run scheduled nightly compressed SQL dumps via bin/cron.php outside public/.',
    antiPattern:
      'Running unindexed LIKE "%term%" queries over 50k rows or relying solely on the hosting provider for point-in-time recovery.',
  },
];

export const MARIADB_USE_CASE_PROJECTS: MariaDbUseCaseProject[] = [
  {
    id: 'ecommerce-order-ledger',
    category: 'ecommerce',
    title: 'Headless E-Commerce Storefront & Order Ledger',
    projectExamples: [
      'Direct-to-consumer product store with cart & Stripe webhooks',
      'Digital downloads & license-key store',
      'Multi-region catalog with regional storefronts',
    ],
    whyMariaDb:
      'Requires atomic InnoDB transactions (SELECT ... FOR UPDATE) to decrement inventory safely during flash sales and handle concurrent Stripe webhook writes without SQLite write-lock timeouts.',
    sqliteLimitReached: 'Concurrent checkouts + webhook callbacks collide on single-writer SQLite file locks.',
    recommendedGrantPattern:
      'Primary checkout domain gets read_write (allow_ddl: false); regional catalog sites and finance BI workspace get read_only.',
    coreTables: ['products', 'skus', 'inventory_locks', 'orders', 'order_items', 'webhook_events'],
    sizingEstimate: '10k–250k orders · 150–800 MB InnoDB · < 15 ms indexed lookup',
    templateProfile: {
      alias: 'shop_prod',
      label: 'Production Storefront & Orders',
      database: 'dbs_shop_prod',
      allowWrites: true,
      notes: 'Primary InnoDB ledger for catalog, stock reservations, and Stripe order webhooks.',
    },
    templateGrant: {
      targetType: 'site',
      targetId: 'shop.applh.com',
      permission: 'read_write',
      allowDdl: false,
      tablePrefix: 'shop_',
    },
  },
  {
    id: 'booking-appointments-engine',
    category: 'ecommerce',
    title: 'Appointment Booking, Events & Seat Ticketing',
    projectExamples: [
      'Clinic, studio, or consultant slot booking WebApp',
      'Workshop & conference seat reservation portal',
      'Equipment or room rental calendar',
    ],
    whyMariaDb:
      'Prevents double-booking with unique composite constraints (resource_id, slot_start) and row-level transactions while allowing instant cancellation and waitlist promotion.',
    sqliteLimitReached: 'Simultaneous ticket drops cause SQLITE_BUSY errors under NFS file locking.',
    recommendedGrantPattern:
      'Booking site receives read_write; operations member workspace receives read_only for attendance exports.',
    coreTables: ['resources', 'availability_slots', 'bookings', 'waitlist_entries', 'notifications'],
    sizingEstimate: '5k–100k bookings · 50–300 MB · strict unique slot constraints',
    templateProfile: {
      alias: 'booking_core',
      label: 'Booking & Ticketing MariaDB',
      database: 'dbs_booking_core',
      allowWrites: true,
      notes: 'Row-locked slot reservations and attendee records.',
    },
    templateGrant: {
      targetType: 'site',
      targetId: 'events.applh.com',
      permission: 'read_write',
      allowDdl: false,
      tablePrefix: 'bk_',
    },
  },
  {
    id: 'lms-cohort-platform',
    category: 'education',
    title: 'LMS, AI Training Cohorts & Certification Portal',
    projectExamples: [
      'formations.ai.studio course catalog & student progress tracker',
      'Interactive quiz grading, badges & certificate verification',
      'Cohort submission reviews with instructor workspaces',
    ],
    whyMariaDb:
      'Tracks thousands of concurrent student lesson completions, quiz attempts, and cohort enrollments while giving instructor workspaces clean SQL reporting across cohorts.',
    sqliteLimitReached: 'Live workshop cohorts submitting quizzes simultaneously saturate single-file SQLite.',
    recommendedGrantPattern:
      'Course portal site gets read_write; instructor workspace gets read_write on cohort tables; public certificate verifier site gets read_only.',
    coreTables: ['courses', 'modules', 'enrollments', 'lesson_progress', 'quiz_attempts', 'certificates'],
    sizingEstimate: '1k–50k learners · 100–600 MB · indexed by (user_id, course_id)',
    templateProfile: {
      alias: 'formations_lms',
      label: 'Formations LMS & Certificates',
      database: 'dbs_formations_lms',
      allowWrites: true,
      notes: 'Enrollments, module completion tracking, and verified certificate registry.',
    },
    templateGrant: {
      targetType: 'site',
      targetId: 'formations.ai.studio',
      permission: 'read_write',
      allowDdl: false,
      tablePrefix: 'lms_',
    },
  },
  {
    id: 'multi-tenant-saas-portal',
    category: 'saas',
    title: 'Multi-Tenant B2B SaaS & Client Portal',
    projectExamples: [
      'fraise.ai.studio applied AI workspace & usage billing ledger',
      'Agency client portal with project milestones & deliverables',
      'Team approval workflows & audit logs',
    ],
    whyMariaDb:
      'Supports normalized tenant_id foreign keys, concurrent API mutations, usage metering, and fast aggregate dashboards across accounts.',
    sqliteLimitReached: 'Cross-tenant reporting and high-frequency API metering outgrow isolated per-member SQLite files.',
    recommendedGrantPattern:
      'App domain gets read_write; support/ops workspaces get read_only with max_rows capped at 1,000/query.',
    coreTables: ['tenants', 'users', 'memberships', 'projects', 'usage_events', 'audit_trail'],
    sizingEstimate: '500–20k tenants · 250 MB–2 GB · tenant_id composite indexes',
    templateProfile: {
      alias: 'saas_core',
      label: 'Multi-Tenant SaaS Core',
      database: 'dbs_saas_core',
      allowWrites: true,
      notes: 'Tenants, RBAC memberships, usage metering, and audit trail.',
    },
    templateGrant: {
      targetType: 'site',
      targetId: 'fraise.ai.studio',
      permission: 'read_write',
      allowDdl: false,
      tablePrefix: 'app_',
    },
  },
  {
    id: 'programmatic-seo-directory',
    category: 'content',
    title: 'Programmatic SEO Directory, Job Board & Large Catalog (1,000+ Pages)',
    projectExamples: [
      '10,000+ listing directory (SaaS tools, real estate, local services)',
      'Multi-brand editorial newsroom & headless CMS',
      'Faceted job board or marketplace with FULLTEXT search',
    ],
    whyMariaDb:
      'Eliminates 50 MB / 5,000-file ZIP archive ceilings and inode exhaustion. Dynamic PHP routes render from indexed MariaDB tables + InnoDB FULLTEXT search while Apache PublicPageCache caches hot URLs at 0 ms.',
    sqliteLimitReached: 'Exceeds ZIP entry caps and needs multi-column faceted filtering + FULLTEXT scoring at scale.',
    recommendedGrantPattern:
      'Editorial CMS workspace gets read_write to publish listings; public directory sites get read_only.',
    coreTables: ['listings', 'categories', 'locations', 'listing_tags', 'editorial_revisions'],
    sizingEstimate: '10k–500k pages · 200 MB–1.5 GB · 0 inodes per listing',
    templateProfile: {
      alias: 'directory_cms',
      label: 'Programmatic Directory & CMS',
      database: 'dbs_directory_cms',
      allowWrites: true,
      notes: 'Dynamic listings, taxonomy tables, and InnoDB FULLTEXT search index.',
    },
    templateGrant: {
      targetType: 'site',
      targetId: 'directory.applh.com',
      permission: 'read_only',
      allowDdl: false,
      tablePrefix: 'dir_',
    },
  },
  {
    id: 'shared-headless-catalog',
    category: 'content',
    title: 'Central Product / Content Hub Shared Across Multiple Brand Sites',
    projectExamples: [
      '1 central catalog powering 5 localized country domains',
      'Shared pricing & release-notes feed across studio ventures',
      'Syndicated announcements & documentation snippets',
    ],
    whyMariaDb:
      'Solves multi-domain synchronization cleanly: one admin site or AI agent updates the single source of truth while every satellite brand site reads live data with read_only grants.',
    sqliteLimitReached: 'Per-domain isolated SQLite files cannot be queried cleanly across separate domain sandboxes.',
    recommendedGrantPattern:
      'Admin/studio domain gets read_write; satellite brand domains each get read_only on the same MariaDB alias.',
    coreTables: ['catalog_items', 'translations', 'price_tiers', 'site_visibility', 'releases'],
    sizingEstimate: '500–50k items · 30–250 MB · 1 writer + N read-only sites',
    templateProfile: {
      alias: 'shared_catalog',
      label: 'Shared Multi-Site Catalog',
      database: 'dbs_shared_catalog',
      allowWrites: true,
      notes: 'Single source of truth written by studio admin and read by satellite brand domains.',
    },
    templateGrant: {
      targetType: 'site',
      targetId: 'applh.com',
      permission: 'read_only',
      allowDdl: false,
      tablePrefix: 'cat_',
    },
  },
  {
    id: 'crm-forms-warehouse',
    category: 'operations',
    title: 'Cross-Domain Lead Capture Warehouse & Analytics Workspace',
    projectExamples: [
      'Unified CRM ingesting form leads from 10+ landing pages',
      'Support ticket triage & SLA tracking console',
      'AI-agent read-only SQL reporting workspace',
    ],
    whyMariaDb:
      'Aggregates submissions, customer interactions, and attribution tags from multiple domains into one queryable relational schema accessible to analyst workspaces and MCP agents.',
    sqliteLimitReached: 'Per-domain forms.sqlite databases fragment reporting across separate files.',
    recommendedGrantPattern:
      'Ingestion pipeline gets read_write; analyst & AI-agent member workspaces get read_only with max_rows=5,000/query (up to 50,000).',
    coreTables: ['leads', 'lead_sources', 'accounts', 'support_tickets', 'ticket_events'],
    sizingEstimate: '25k–1M events · 100–900 MB · indexed by (domain, created_at)',
    templateProfile: {
      alias: 'crm_warehouse',
      label: 'Unified Leads & CRM Warehouse',
      database: 'dbs_crm_warehouse',
      allowWrites: true,
      notes: 'Cross-domain lead pipeline and read-only analytics workspace source.',
    },
    templateGrant: {
      targetType: 'workspace',
      targetId: 'analytics-team',
      permission: 'read_only',
      allowDdl: false,
      tablePrefix: 'crm_',
    },
  },
  {
    id: 'community-forum-marketplace',
    category: 'saas',
    title: 'Community Forum, Q&A & Moderated Reviews',
    projectExamples: [
      'Product feedback board with upvotes & roadmap statuses',
      'Niche community forum or alumni network',
      'Verified customer reviews & Q&A widget across sites',
    ],
    whyMariaDb:
      'Handles high-concurrency comments, upvotes, full-text search, and moderation queues without blocking concurrent visitors.',
    sqliteLimitReached: 'Frequent writes from upvotes, replies, and moderation actions cause lock contention.',
    recommendedGrantPattern:
      'Community site gets read_write; moderator workspace gets read_write; marketing site gets read_only for testimonials.',
    coreTables: ['threads', 'posts', 'votes', 'moderation_queue', 'member_profiles'],
    sizingEstimate: '10k–500k posts · 100–800 MB · InnoDB FULLTEXT on posts',
    templateProfile: {
      alias: 'community_hub',
      label: 'Community Forum & Feedback Hub',
      database: 'dbs_community_hub',
      allowWrites: true,
      notes: 'Threaded discussions, upvotes, and moderation queue.',
    },
    templateGrant: {
      targetType: 'workspace',
      targetId: 'moderators',
      permission: 'read_write',
      allowDdl: false,
      tablePrefix: 'comm_',
    },
  },
];

export function normalizeMariaDbAlias(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '')
    .slice(0, 48);
}

export function normalizeTargetId(targetType: MariaDbTargetType, raw: string): string {
  const cleaned = raw.trim().toLowerCase();
  if (targetType === 'site') {
    return cleaned.replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/:\d+$/, '');
  }
  return cleaned;
}

export function validateMariaDbProfileInput(
  input: Partial<MariaDbProfileInput>,
  options: { requirePassword: boolean }
): { ok: true; value: MariaDbProfileInput } | { ok: false; errors: string[] } {
  const errors: string[] = [];

  const alias = (input.alias || '').trim().toLowerCase();
  if (!MARIADB_ALIAS_REGEX.test(alias)) {
    errors.push('Alias must be 2–48 lowercase letters, numbers, underscores, or hyphens (e.g. shop_prod).');
  }

  const label = (input.label || '').trim();
  if (label.length < 2 || label.length > 80) {
    errors.push('Display label must be between 2 and 80 characters.');
  }

  const host = (input.host || '').trim();
  const socket = (input.socket || '').trim();
  if (!host && !socket) {
    errors.push('Provide either a MariaDB hostname (e.g. localhost or *.hosting-data.io) or a Unix socket path.');
  } else if (host && !MARIADB_HOST_REGEX.test(host)) {
    errors.push('Hostname contains unsupported characters.');
  }

  if (socket && (!socket.startsWith('/') || socket.includes('..') || /[\s;'"\\]/.test(socket))) {
    errors.push('Unix socket must be an absolute path without spaces or traversal segments.');
  }

  const port = Number(input.port ?? 3306);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    errors.push('Port must be an integer between 1 and 65535.');
  }

  const database = (input.database || '').trim();
  if (!MARIADB_DB_NAME_REGEX.test(database)) {
    errors.push('Database name must be 1–64 characters (letters, numbers, _, -, $).');
  }

  const username = (input.username || '').trim();
  if (!MARIADB_USERNAME_REGEX.test(username)) {
    errors.push('Username must be 1–64 characters (letters, numbers, _, ., @, -).');
  }

  const password = typeof input.password === 'string' ? input.password : '';
  if (options.requirePassword && password.length === 0) {
    errors.push('Database password is required when creating a new MariaDB profile.');
  }
  if (password.length > 512) {
    errors.push('Password exceeds maximum length of 512 characters.');
  }

  const charset: MariaDbCharset =
    input.charset === 'utf8mb3' || input.charset === 'latin1' ? input.charset : 'utf8mb4';
  const tlsMode: MariaDbTlsMode =
    input.tlsMode === 'disabled' || input.tlsMode === 'required' ? input.tlsMode : 'preferred';

  const maxConnections = Number(input.maxConnections ?? 15);
  if (!Number.isInteger(maxConnections) || maxConnections < 1 || maxConnections > 500) {
    errors.push('Max connections hint must be an integer between 1 and 500.');
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      alias,
      label,
      hostId: input.hostId?.trim() || undefined,
      provider: (input.provider || 'Shared Hosting').trim().slice(0, 64) || 'Shared Hosting',
      host: host || 'localhost',
      port,
      socket,
      database,
      username,
      password: password.length > 0 ? password : undefined,
      charset,
      tlsMode,
      allowWrites: Boolean(input.allowWrites),
      maxConnections,
      notes: (input.notes || '').trim().slice(0, 400),
    },
  };
}

export function validateMariaDbGrantInput(
  input: Partial<MariaDbGrantInput>
): { ok: true; value: MariaDbGrantInput } | { ok: false; errors: string[] } {
  const errors: string[] = [];

  const databaseId = (input.databaseId || '').trim();
  if (!databaseId) {
    errors.push('Select a MariaDB database profile.');
  }

  const targetType: MariaDbTargetType =
    input.targetType === 'workspace' ? 'workspace' : 'site';
  const targetId = normalizeTargetId(targetType, input.targetId || '');

  if (targetType === 'site') {
    if (!SITE_TARGET_REGEX.test(targetId)) {
      errors.push('Site target must be a valid domain hostname (e.g. shop.applh.com).');
    }
  } else if (!WORKSPACE_TARGET_REGEX.test(targetId)) {
    errors.push('Workspace target must be a valid member ID (2–64 alphanumeric, _ or - characters).');
  }

  const permission: MariaDbPermissionMode =
    input.permission === 'read_write' ? 'read_write' : 'read_only';
  const allowDdl = permission === 'read_write' ? Boolean(input.allowDdl) : false;

  const tablePrefix = (input.tablePrefix || '').trim();
  if (!MARIADB_TABLE_PREFIX_REGEX.test(tablePrefix)) {
    errors.push('Table prefix may only contain letters, numbers, and underscores (max 32 chars).');
  }

  const maxRows = Number(input.maxRows ?? MARIADB_DEFAULT_MAX_ROWS);
  if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > MARIADB_MAX_ROWS_LIMIT) {
    errors.push(
      `Max rows per query must be between 1 and ${MARIADB_MAX_ROWS_LIMIT.toLocaleString('en-US')}.`
    );
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      databaseId,
      databaseAlias: input.databaseAlias?.trim().toLowerCase(),
      targetType,
      targetId,
      permission,
      allowDdl,
      tablePrefix,
      maxRows,
      enabled: input.enabled !== false,
      notes: (input.notes || '').trim().slice(0, 300),
    },
  };
}

export function buildMariaDbDsnPreview(profile: {
  host: string;
  port: number;
  socket?: string;
  database: string;
  charset: MariaDbCharset;
}): string {
  if (profile.socket && profile.socket.trim().length > 0) {
    return `mysql:unix_socket=${profile.socket.trim()};dbname=${profile.database};charset=${profile.charset}`;
  }
  return `mysql:host=${profile.host};port=${profile.port};dbname=${profile.database};charset=${profile.charset}`;
}

export function evaluateMariaDbSecurityPosture(profile: {
  host: string;
  username: string;
  charset: MariaDbCharset;
  tlsMode: MariaDbTlsMode;
  allowWrites: boolean;
  maxConnections: number;
}): MariaDbSecurityCheck[] {
  const checks: MariaDbSecurityCheck[] = [];
  const lowerHost = profile.host.trim().toLowerCase();
  const isLoopback = lowerHost === 'localhost' || lowerHost === '127.0.0.1';
  const lowerUser = profile.username.trim().toLowerCase();

  checks.push({
    id: 'charset',
    label: 'Unicode utf8mb4',
    status: profile.charset === 'utf8mb4' ? 'pass' : 'warn',
    detail:
      profile.charset === 'utf8mb4'
        ? 'Full 4-byte UTF-8 enabled (emoji & multilingual safe).'
        : `Charset "${profile.charset}" may truncate 4-byte Unicode characters; switch to utf8mb4.`,
  });

  checks.push({
    id: 'non-root-user',
    label: 'Scoped DB User',
    status: lowerUser === 'root' || lowerUser === 'admin' ? 'warn' : 'pass',
    detail:
      lowerUser === 'root' || lowerUser === 'admin'
        ? 'Avoid privileged root/admin users; create a dedicated per-database user in your hosting panel.'
        : 'Dedicated non-root username configured.',
  });

  checks.push({
    id: 'tls',
    label: 'Transport Security',
    status: isLoopback || profile.tlsMode !== 'disabled' ? 'pass' : 'warn',
    detail: isLoopback
      ? 'Loopback/local socket connection on shared host.'
      : profile.tlsMode === 'required'
        ? 'TLS certificate encryption required for remote DB host.'
        : profile.tlsMode === 'preferred'
          ? 'TLS preferred when remote MariaDB server supports it.'
          : 'Remote DB host without TLS; enable preferred or required TLS if supported by your provider.',
  });

  checks.push({
    id: 'connections',
    label: 'Connection Ceiling',
    status: profile.maxConnections <= 40 ? 'pass' : 'warn',
    detail:
      profile.maxConnections <= 40
        ? `Target concurrency (${profile.maxConnections}) fits typical shared-hosting limits.`
        : `Target (${profile.maxConnections}) may exceed typical 30–50 shared-host max_user_connections.`,
  });

  return checks;
}

export type SqlStatementKind = 'read' | 'write' | 'ddl' | 'stacked' | 'empty';

export function classifySqlStatement(sql: string): SqlStatementKind {
  const trimmed = sql.trim();
  if (!trimmed) return 'empty';
  const withoutTrailing = trimmed.replace(/[;\s]+$/, '');
  if (withoutTrailing.includes(';')) {
    return 'stacked';
  }
  if (/^(SELECT|SHOW|DESCRIBE|DESC|EXPLAIN|WITH)\b/i.test(withoutTrailing)) {
    return 'read';
  }
  if (/^(CREATE|ALTER|DROP|TRUNCATE|RENAME)\b/i.test(withoutTrailing)) {
    return 'ddl';
  }
  return 'write';
}

export function checkGrantSqlAccess(
  grant: Pick<MariaDbAccessGrant, 'enabled' | 'permission' | 'allowDdl'>,
  profileAllowWrites: boolean,
  sql: string
): { allowed: boolean; reason?: string; kind: SqlStatementKind } {
  const kind = classifySqlStatement(sql);
  if (!grant.enabled) {
    return { allowed: false, kind, reason: 'Access grant is currently disabled.' };
  }
  if (kind === 'empty') {
    return { allowed: false, kind, reason: 'SQL query cannot be empty.' };
  }
  if (kind === 'stacked') {
    return { allowed: false, kind, reason: 'Stacked multi-statement SQL queries are blocked.' };
  }
  if (kind === 'read') {
    return { allowed: true, kind };
  }
  if (!profileAllowWrites) {
    return {
      allowed: false,
      kind,
      reason: 'This MariaDB database profile is configured as read-only.',
    };
  }
  if (grant.permission !== 'read_write') {
    return {
      allowed: false,
      kind,
      reason: 'This site/workspace grant only permits read-only SELECT queries.',
    };
  }
  if (kind === 'ddl' && !grant.allowDdl) {
    return {
      allowed: false,
      kind,
      reason: 'Schema DDL statements (CREATE/ALTER/DROP/TRUNCATE) are disabled on this grant.',
    };
  }
  return { allowed: true, kind };
}

function escapePhpSingleQuote(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export function generateMariaDbConfigPhpSnippet(
  profiles: MariaDbPublicProfile[],
  grants: MariaDbAccessGrant[]
): string {
  const dbLines = profiles.map((p) => {
    const envVar = `MARIADB_PASS_${p.alias.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;
    return `        '${escapePhpSingleQuote(p.alias)}' => [
            'label' => '${escapePhpSingleQuote(p.label)}',
            'host' => '${escapePhpSingleQuote(p.host)}',
            'port' => ${p.port},
            'socket' => '${escapePhpSingleQuote(p.socket || '')}',
            'database' => '${escapePhpSingleQuote(p.database)}',
            'username' => '${escapePhpSingleQuote(p.username)}',
            'password' => getenv('${envVar}') ?: '',
            'charset' => '${escapePhpSingleQuote(p.charset)}',
            'tls_mode' => '${escapePhpSingleQuote(p.tlsMode)}',
            'allow_writes' => ${p.allowWrites ? 'true' : 'false'},
        ],`;
  });

  const grantLines = grants.map(
    (g) => `        [
            'database_alias' => '${escapePhpSingleQuote(g.databaseAlias)}',
            'target_type' => '${escapePhpSingleQuote(g.targetType)}',
            'target_id' => '${escapePhpSingleQuote(g.targetId)}',
            'permission' => '${escapePhpSingleQuote(g.permission)}',
            'allow_ddl' => ${g.allowDdl ? 'true' : 'false'},
            'table_prefix' => '${escapePhpSingleQuote(g.tablePrefix)}',
            'max_rows' => ${g.maxRows},
            'enabled' => ${g.enabled ? 'true' : 'false'},
        ],`
  );

  return `// Paste inside php-src/config/config.php (kept strictly outside public/)
'mariadb' => [
    'enabled' => true,
    'sqlite_path' => $baseDir . '/storage/data/mariadb.sqlite',
    'default_connect_timeout_sec' => 5,
    'databases' => [
${dbLines.length > 0 ? dbLines.join('\n') : "        // Add profiles via Console -> Databases & Logs -> MariaDB Databases"}
    ],
    'grants' => [
${grantLines.length > 0 ? grantLines.join('\n') : "        // Bind sites or member workspaces to MariaDB aliases"}
    ],
],`;
}

export interface ParsedMariaDbCredentials {
  host?: string;
  port?: number;
  socket?: string;
  database?: string;
  username?: string;
  password?: string;
  charset?: MariaDbCharset;
  presetId?: HostingProviderPresetId;
  detectedFormat: 'wp_define' | 'php_vars' | 'dsn_url' | 'env_kv' | 'unknown';
  matchedFields: string[];
  passwordPlaceholderDetected: boolean;
}

const PASSWORD_PLACEHOLDER_PATTERNS: RegExp[] = [
  /^<[^>]{3,}>$/,
  /^\[[^\]]{3,}\]$/,
  /^(?:veuillez\s+saisir|enter\s+your\s+password|bitte\s+geben|introduzca\s+su)/i,
  /^(?:your[_ -]?password(?:[_ -]?here)?|password[_ -]?here|mot[_ -]?de[_ -]?passe|votre[_ -]?mot[_ -]?de[_ -]?passe|changeme|replace[_ -]?me|\.{3,}|\*{3,})$/i,
];

function isPasswordPlaceholder(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return PASSWORD_PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function unescapeQuotedValue(value: string, quote: string): string {
  if (quote === "'") {
    return value.replace(/\\'/g, "'").replace(/\\\\/g, '\\');
  }
  if (quote === '"') {
    return value
      .replace(/\\"/g, '"')
      .replace(/\\\$/g, '$')
      .replace(/\\\\/g, '\\');
  }
  return value;
}

function parseHostPortOrSocket(rawHost: string): {
  host?: string;
  port?: number;
  socket?: string;
} {
  const cleaned = rawHost.trim();
  if (!cleaned) return {};

  // Handle "localhost:/path/to/mysql.sock" or ":/path/to/mysql.sock"
  const socketColonIdx = cleaned.indexOf(':/');
  if (socketColonIdx !== -1) {
    const hostPart = cleaned.slice(0, socketColonIdx).trim() || 'localhost';
    const socketPart = cleaned.slice(socketColonIdx + 1).trim();
    return { host: hostPart, socket: socketPart };
  }

  // Bare Unix socket path
  if (cleaned.startsWith('/')) {
    return { host: 'localhost', socket: cleaned };
  }

  // Handle "host:3306" (non-IPv6)
  const lastColon = cleaned.lastIndexOf(':');
  if (lastColon > 0 && cleaned.indexOf(':') === lastColon) {
    const maybePort = Number(cleaned.slice(lastColon + 1).trim());
    if (Number.isInteger(maybePort) && maybePort >= 1 && maybePort <= 65535) {
      return {
        host: cleaned.slice(0, lastColon).trim(),
        port: maybePort,
      };
    }
  }

  return { host: cleaned };
}

function detectPresetFromHost(host?: string): HostingProviderPresetId | undefined {
  if (!host) return undefined;
  const lower = host.toLowerCase();
  if (lower.includes('hosting-data.io') || lower.includes('1and1.')) {
    return 'ionos';
  }
  if (lower.endsWith('.mysql.db') || lower.includes('.ovh.')) {
    return 'ovh';
  }
  return undefined;
}

function normalizeParsedCharset(raw?: string): MariaDbCharset | undefined {
  if (!raw) return undefined;
  const lower = raw.trim().toLowerCase();
  if (lower === 'utf8mb4') return 'utf8mb4';
  if (lower === 'utf8' || lower === 'utf8mb3') return 'utf8mb3';
  if (lower === 'latin1') return 'latin1';
  return undefined;
}

/**
 * Parses copied MariaDB/MySQL credential snippets from IONOS WordPress `define(...)` blocks,
 * PHP variable blocks (`$host_name`, `$database`, ...), `.env` files, `mysql://` URLs,
 * PDO DSNs, or hosting panel key-value summaries.
 */
export function parseMariaDbCredentialsSnippet(raw: string): ParsedMariaDbCredentials {
  const input = (raw || '').trim();
  const result: ParsedMariaDbCredentials = {
    detectedFormat: 'unknown',
    matchedFields: [],
    passwordPlaceholderDetected: false,
  };

  if (!input) return result;

  const setField = (
    key: 'host' | 'port' | 'socket' | 'database' | 'username' | 'password' | 'charset',
    rawValue: string
  ) => {
    const val = rawValue.trim();
    if (!val) return;
    if (key === 'host') {
      const parsed = parseHostPortOrSocket(val);
      if (parsed.host) result.host = parsed.host;
      if (parsed.port !== undefined) result.port = parsed.port;
      if (parsed.socket) result.socket = parsed.socket;
      return;
    }
    if (key === 'port') {
      const p = Number(val);
      if (Number.isInteger(p) && p >= 1 && p <= 65535) {
        result.port = p;
      }
      return;
    }
    if (key === 'socket') {
      result.socket = val;
      return;
    }
    if (key === 'database') {
      result.database = val;
      return;
    }
    if (key === 'username') {
      result.username = val;
      return;
    }
    if (key === 'password') {
      if (isPasswordPlaceholder(val)) {
        result.passwordPlaceholderDetected = true;
      } else {
        result.password = rawValue;
      }
      return;
    }
    if (key === 'charset') {
      const cs = normalizeParsedCharset(val);
      if (cs) result.charset = cs;
    }
  };

  // 1. WordPress / IONOS PHP define('DB_NAME', '...') blocks
  const defineRegex =
    /define\s*\(\s*(['"])([A-Za-z0-9_]+)\1\s*,\s*(['"])((?:\\.|(?!\3).)*)\3\s*\)/gi;
  let defineMatches = 0;
  for (const match of input.matchAll(defineRegex)) {
    const name = match[2].toUpperCase();
    const val = unescapeQuotedValue(match[4], match[3]);
    if (name === 'DB_HOST' || name === 'MYSQL_HOST') {
      setField('host', val);
      defineMatches++;
    } else if (name === 'DB_PORT' || name === 'MYSQL_PORT') {
      setField('port', val);
      defineMatches++;
    } else if (name === 'DB_NAME' || name === 'DB_DATABASE' || name === 'MYSQL_DATABASE') {
      setField('database', val);
      defineMatches++;
    } else if (name === 'DB_USER' || name === 'DB_USERNAME' || name === 'MYSQL_USER') {
      setField('username', val);
      defineMatches++;
    } else if (name === 'DB_PASSWORD' || name === 'DB_PASS' || name === 'MYSQL_PASSWORD') {
      setField('password', val);
      defineMatches++;
    } else if (name === 'DB_CHARSET') {
      setField('charset', val);
      defineMatches++;
    }
  }
  if (defineMatches > 0) {
    result.detectedFormat = 'wp_define';
  }

  // 2. IONOS / PHP variable assignments ($host_name = '...'; $database = '...';)
  if (result.detectedFormat === 'unknown') {
    const phpVarRegex =
      /\$([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*(?:(['"])((?:\\.|(?!\2).)*)\2|(\d{1,5}))\s*;/g;
    let varMatches = 0;
    for (const match of input.matchAll(phpVarRegex)) {
      const name = match[1].toLowerCase();
      const val = match[2] ? unescapeQuotedValue(match[3], match[2]) : (match[4] || '');
      if (['host_name', 'hostname', 'host', 'db_host', 'servername', 'server'].includes(name)) {
        setField('host', val);
        varMatches++;
      } else if (['port', 'db_port', 'mysql_port'].includes(name)) {
        setField('port', val);
        varMatches++;
      } else if (['database', 'db_name', 'dbname', 'database_name'].includes(name)) {
        setField('database', val);
        varMatches++;
      } else if (['user_name', 'username', 'user', 'db_user', 'db_username'].includes(name)) {
        setField('username', val);
        varMatches++;
      } else if (['password', 'pass', 'db_password', 'db_pass'].includes(name)) {
        setField('password', val);
        varMatches++;
      } else if (['charset', 'db_charset'].includes(name)) {
        setField('charset', val);
        varMatches++;
      }
    }
    if (varMatches > 0) {
      result.detectedFormat = 'php_vars';
    }
  }

  // 3. mysql:// or mariadb:// URI or PDO DSN (mysql:host=...;port=...;dbname=...)
  if (result.detectedFormat === 'unknown') {
    const uriMatch = input.match(/\b(?:mysql|mariadb):\/\/[^\s'"`]+/i);
    if (uriMatch) {
      try {
        const normalizedUri = uriMatch[0].replace(/^mariadb:\/\//i, 'mysql://');
        const url = new URL(normalizedUri);
        if (url.hostname) setField('host', decodeURIComponent(url.hostname));
        if (url.port) setField('port', url.port);
        if (url.username) setField('username', decodeURIComponent(url.username));
        if (url.password) setField('password', decodeURIComponent(url.password));
        const dbPath = url.pathname.replace(/^\/+/, '');
        if (dbPath) setField('database', decodeURIComponent(dbPath));
        const cs = url.searchParams.get('charset');
        if (cs) setField('charset', cs);
        result.detectedFormat = 'dsn_url';
      } catch {
        // Ignore malformed URL and fall through to generic key-value parsing
      }
    } else {
      const dsnMatch = input.match(/\bmysql:([^\s'"`]+)/i);
      if (dsnMatch) {
        const parts = dsnMatch[1].split(';');
        let dsnMatched = 0;
        for (const part of parts) {
          const eq = part.indexOf('=');
          if (eq === -1) continue;
          const k = part.slice(0, eq).trim().toLowerCase();
          const v = part.slice(eq + 1).trim();
          if (k === 'host') {
            setField('host', v);
            dsnMatched++;
          } else if (k === 'port') {
            setField('port', v);
            dsnMatched++;
          } else if (k === 'unix_socket') {
            setField('socket', v);
            dsnMatched++;
          } else if (k === 'dbname') {
            setField('database', v);
            dsnMatched++;
          } else if (k === 'charset') {
            setField('charset', v);
            dsnMatched++;
          }
        }
        if (dsnMatched > 0) {
          result.detectedFormat = 'dsn_url';
        }
      }
    }
  }

  // 4. .env lines (DB_HOST=...) or French/English hosting panel summary lines (Host: ..., Nom d'hôte : ...)
  if (result.detectedFormat === 'unknown') {
    const lines = input.split(/\r?\n/);
    let kvMatches = 0;
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || line.startsWith('//') || line.startsWith('/*')) continue;

      const sepMatch = line.match(/^([^:=]+?)\s*[:=]\s*(.+)$/);
      if (!sepMatch) continue;

      const rawKey = sepMatch[1]
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9_]+/g, '_')
        .replace(/^_+|_+$/g, '');

      let rawVal = sepMatch[2].trim();
      if (
        (rawVal.startsWith("'") && rawVal.endsWith("'")) ||
        (rawVal.startsWith('"') && rawVal.endsWith('"'))
      ) {
        rawVal = unescapeQuotedValue(rawVal.slice(1, -1), rawVal[0]);
      }

      if (
        [
          'db_host',
          'mysql_host',
          'mariadb_host',
          'host',
          'hostname',
          'host_name',
          'server',
          'serveur',
          'nom_d_hote',
          'nom_hote',
          'adresse_du_serveur',
          'adresse_hebergement',
        ].includes(rawKey)
      ) {
        setField('host', rawVal);
        kvMatches++;
      } else if (['db_port', 'mysql_port', 'mariadb_port', 'port'].includes(rawKey)) {
        setField('port', rawVal);
        kvMatches++;
      } else if (
        [
          'db_name',
          'db_database',
          'mysql_database',
          'mariadb_database',
          'database',
          'database_name',
          'dbname',
          'base_de_donnees',
          'nom_de_la_base_de_donnees',
        ].includes(rawKey)
      ) {
        setField('database', rawVal);
        kvMatches++;
      } else if (
        [
          'db_user',
          'db_username',
          'mysql_user',
          'mariadb_user',
          'user',
          'username',
          'user_name',
          'utilisateur',
          'nom_d_utilisateur',
          'nom_utilisateur',
        ].includes(rawKey)
      ) {
        setField('username', rawVal);
        kvMatches++;
      } else if (
        [
          'db_password',
          'db_pass',
          'mysql_password',
          'mariadb_password',
          'password',
          'pass',
          'mot_de_passe',
        ].includes(rawKey)
      ) {
        setField('password', rawVal);
        kvMatches++;
      } else if (['db_charset', 'charset'].includes(rawKey)) {
        setField('charset', rawVal);
        kvMatches++;
      } else if (['db_socket', 'unix_socket', 'socket'].includes(rawKey)) {
        setField('socket', rawVal);
        kvMatches++;
      }
    }
    if (kvMatches > 0) {
      result.detectedFormat = 'env_kv';
    }
  }

  result.presetId = detectPresetFromHost(result.host);

  const matched: string[] = [];
  if (result.host) matched.push('Host');
  if (result.port !== undefined) matched.push('Port');
  if (result.socket) matched.push('Socket');
  if (result.database) matched.push('Database');
  if (result.username) matched.push('Username');
  if (result.password) matched.push('Password');
  if (result.charset) matched.push('Charset');
  result.matchedFields = matched;

  return result;
}

export interface RemoteMariaDbHostRecord {
  alias: string;
  label: string;
  provider: string;
  host: string;
  port: number;
  socket: string;
  database: string;
  username: string;
  password_preview: string;
  has_password: boolean;
  charset: MariaDbCharset;
  tls_mode: MariaDbTlsMode;
  allow_writes: boolean;
  max_connections: number;
  notes: string;
  source: 'php_host' | 'config';
  created_at: string;
  updated_at: string;
}

export interface MergedExplorerTarget {
  alias: string;
  label: string;
  database: string;
  host: string;
  username: string;
  inControlPlane: boolean;
  onPhpHost: boolean;
  remoteSource?: 'php_host' | 'config';
}

export function mergeSqlExplorerTargets(
  localProfiles: ReadonlyArray<
    Pick<MariaDbPublicProfile, 'alias' | 'label' | 'database' | 'host' | 'username'>
  >,
  remoteProfiles: ReadonlyArray<
    Pick<RemoteMariaDbHostRecord, 'alias' | 'label' | 'database' | 'host' | 'username' | 'source'>
  >
): MergedExplorerTarget[] {
  const byAlias = new Map<string, MergedExplorerTarget>();

  for (const remote of remoteProfiles) {
    const alias = (remote.alias || '').trim().toLowerCase();
    if (!alias) continue;
    byAlias.set(alias, {
      alias,
      label: remote.label || alias,
      database: remote.database || '',
      host: remote.host || 'localhost',
      username: remote.username || '',
      inControlPlane: false,
      onPhpHost: true,
      remoteSource: remote.source,
    });
  }

  for (const local of localProfiles) {
    const alias = (local.alias || '').trim().toLowerCase();
    if (!alias) continue;
    const existing = byAlias.get(alias);
    if (existing) {
      byAlias.set(alias, {
        ...existing,
        label: local.label || existing.label,
        database: local.database || existing.database,
        host: local.host || existing.host,
        username: local.username || existing.username,
        inControlPlane: true,
      });
    } else {
      byAlias.set(alias, {
        alias,
        label: local.label || alias,
        database: local.database || '',
        host: local.host || 'localhost',
        username: local.username || '',
        inControlPlane: true,
        onPhpHost: false,
      });
    }
  }

  return Array.from(byAlias.values()).sort((a, b) => a.alias.localeCompare(b.alias));
}

export interface RemoteMariaDbGrantRecord {
  id: string;
  database_alias: string;
  target_type: MariaDbTargetType;
  target_id: string;
  permission: MariaDbPermissionMode;
  allow_ddl: boolean;
  table_prefix: string;
  max_rows: number;
  enabled: boolean;
  notes: string;
  source?: 'php_host' | 'config';
  created_at?: string;
  updated_at?: string;
}

export interface MergedAccessDatabase {
  alias: string;
  localId: string | null;
  label: string;
  database: string;
  host: string;
  inControlPlane: boolean;
  onPhpHost: boolean;
  remoteSource?: 'php_host' | 'config';
}

export function mergeAccessDatabases(
  localProfiles: ReadonlyArray<
    Pick<MariaDbPublicProfile, 'id' | 'alias' | 'label' | 'database' | 'host'>
  >,
  remoteProfiles: ReadonlyArray<
    Pick<RemoteMariaDbHostRecord, 'alias' | 'label' | 'database' | 'host' | 'source'>
  >
): MergedAccessDatabase[] {
  const byAlias = new Map<string, MergedAccessDatabase>();

  for (const remote of remoteProfiles) {
    const alias = (remote.alias || '').trim().toLowerCase();
    if (!alias) continue;
    byAlias.set(alias, {
      alias,
      localId: null,
      label: remote.label || alias,
      database: remote.database || '',
      host: remote.host || 'localhost',
      inControlPlane: false,
      onPhpHost: true,
      remoteSource: remote.source,
    });
  }

  for (const local of localProfiles) {
    const alias = (local.alias || '').trim().toLowerCase();
    if (!alias) continue;
    const existing = byAlias.get(alias);
    if (existing) {
      byAlias.set(alias, {
        ...existing,
        localId: local.id,
        label: local.label || existing.label,
        database: local.database || existing.database,
        host: local.host || existing.host,
        inControlPlane: true,
      });
    } else {
      byAlias.set(alias, {
        alias,
        localId: local.id,
        label: local.label || alias,
        database: local.database || '',
        host: local.host || 'localhost',
        inControlPlane: true,
        onPhpHost: false,
      });
    }
  }

  return Array.from(byAlias.values()).sort((a, b) => a.alias.localeCompare(b.alias));
}

export interface MergedAccessGrant {
  key: string;
  id: string;
  localGrantId: string | null;
  localDatabaseId: string | null;
  remoteGrantId: string | null;
  databaseAlias: string;
  targetType: MariaDbTargetType;
  targetId: string;
  permission: MariaDbPermissionMode;
  allowDdl: boolean;
  tablePrefix: string;
  maxRows: number;
  enabled: boolean;
  notes: string;
  syncedOnHost: boolean;
  inControlPlane: boolean;
  remoteSource?: 'php_host' | 'config';
  updatedAt?: string;
}

export function mergeMariaDbAccessGrants(
  localGrants: ReadonlyArray<MariaDbAccessGrant>,
  remoteGrants: ReadonlyArray<RemoteMariaDbGrantRecord>
): MergedAccessGrant[] {
  const byKey = new Map<string, MergedAccessGrant>();

  for (const local of localGrants) {
    const alias = (local.databaseAlias || '').trim().toLowerCase();
    const targetId = normalizeTargetId(local.targetType, local.targetId);
    if (!alias || !targetId) continue;
    const key = `${alias}|${local.targetType}|${targetId}`;
    byKey.set(key, {
      key,
      id: local.id,
      localGrantId: local.id,
      localDatabaseId: local.databaseId,
      remoteGrantId: null,
      databaseAlias: alias,
      targetType: local.targetType,
      targetId,
      permission: local.permission,
      allowDdl: Boolean(local.allowDdl),
      tablePrefix: local.tablePrefix || '',
      maxRows: local.maxRows || MARIADB_DEFAULT_MAX_ROWS,
      enabled: Boolean(local.enabled),
      notes: local.notes || '',
      syncedOnHost: false,
      inControlPlane: true,
      updatedAt: local.updatedAt,
    });
  }

  for (const remote of remoteGrants) {
    const alias = (remote.database_alias || '').trim().toLowerCase();
    const targetType: MariaDbTargetType =
      remote.target_type === 'workspace' ? 'workspace' : 'site';
    const targetId = normalizeTargetId(targetType, remote.target_id || '');
    if (!alias || !targetId) continue;
    const key = `${alias}|${targetType}|${targetId}`;
    const existing = byKey.get(key);
    const permission: MariaDbPermissionMode =
      remote.permission === 'read_write' ? 'read_write' : 'read_only';
    byKey.set(key, {
      key,
      id: existing?.localGrantId || remote.id || key,
      localGrantId: existing?.localGrantId ?? null,
      localDatabaseId: existing?.localDatabaseId ?? null,
      remoteGrantId: remote.id || null,
      databaseAlias: alias,
      targetType,
      targetId,
      permission,
      allowDdl: permission === 'read_write' ? Boolean(remote.allow_ddl) : false,
      tablePrefix: remote.table_prefix || '',
      maxRows:
        typeof remote.max_rows === 'number' && remote.max_rows > 0
          ? remote.max_rows
          : MARIADB_DEFAULT_MAX_ROWS,
      enabled: Boolean(remote.enabled),
      notes: remote.notes || existing?.notes || '',
      syncedOnHost: true,
      inControlPlane: Boolean(existing?.inControlPlane),
      remoteSource: remote.source || 'php_host',
      updatedAt: remote.updated_at || existing?.updatedAt,
    });
  }

  return Array.from(byKey.values()).sort((a, b) => {
    const aliasCmp = a.databaseAlias.localeCompare(b.databaseAlias);
    if (aliasCmp !== 0) return aliasCmp;
    return a.targetId.localeCompare(b.targetId);
  });
}

export interface SqlErrorDiagnosis {
  code: 'access_denied_1045' | 'db_access_denied_1044' | 'host_unreachable' | 'missing_dsn' | 'generic';
  title: string;
  hint: string;
  deniedUser?: string;
}

export function diagnoseSqlConnectionError(
  errorMessage: string,
  target: { kind: 'default' } | { kind: 'alias'; alias: string }
): SqlErrorDiagnosis {
  const raw = (errorMessage || '').trim();
  const targetLabel =
    target.kind === 'default'
      ? 'Default Host PDO (config/config.php db.dsn)'
      : `MariaDB alias "${target.alias}"`;

  const accessDeniedMatch = raw.match(/\[1045\]\s*Access denied for user\s*'([^']+)'/i);
  if (accessDeniedMatch || /\b1045\b/.test(raw)) {
    const deniedUser = accessDeniedMatch?.[1];
    const userNote = deniedUser ? ` for user "${deniedUser}"` : '';
    const locationHint =
      target.kind === 'default'
        ? `SQL Explorer is currently querying ${targetLabel}, not a MariaDB Vault alias. Either select a synced MariaDB alias above, or verify the db.dsn / db.username / db.password values in php-src/config/config.php.`
        : `MariaDB rejected the password or username/hostname pairing${userNote} stored on the PHP host for ${targetLabel}. On IONOS/shared hosting, each dbu* user only authenticates against its exact db50*.hosting-data.io host — open MariaDB Databases to re-enter the password (check for leading/trailing spaces) and Sync & Test.`;
    return {
      code: 'access_denied_1045',
      title: `Authentication rejected by MariaDB on ${targetLabel}`,
      hint: locationHint,
      deniedUser,
    };
  }

  if (/\b1044\b/.test(raw) || /Access denied for user .* to database/i.test(raw)) {
    return {
      code: 'db_access_denied_1044',
      title: `Database permission denied on ${targetLabel}`,
      hint: 'The username/password authenticated, but this DB user does not have privileges on the configured database name (e.g. mismatched dbs* name for this dbu* user).',
    };
  }

  if (/\b(2002|2005)\b/.test(raw) || /Name or service not known|No such file or directory|Connection refused/i.test(raw)) {
    return {
      code: 'host_unreachable',
      title: `Cannot reach MariaDB server for ${targetLabel}`,
      hint: 'Verify the MariaDB hostname (e.g. db50*.hosting-data.io on IONOS instead of localhost), port (3306), or Unix socket path.',
    };
  }

  if (/Database DSN is not configured/i.test(raw)) {
    return {
      code: 'missing_dsn',
      title: `No default PDO DSN configured in config/config.php`,
      hint: 'Switch Query Target above to one of your synced MariaDB aliases, or configure db.dsn in php-src/config/config.php.',
    };
  }

  return {
    code: 'generic',
    title: `Query error on ${targetLabel}`,
    hint: '',
  };
}


